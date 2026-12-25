"""Offline tests: synthetic data only, no bundled game data or Lua execution."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import build_reference as reference
import pob_adapter
from tools import install_build_gems

REAL_GEM_ENGINE = pob_adapter.ENGINE / 'src/Data/Gems.lua'


def synthetic_source(count=900):
    entries = ['-- synthetic test fixture; no game data', 'return {']
    for index in range(count):
        game_id = f'Metadata/Items/Gems/SkillGemFixture{index}'
        support = index % 10 == 0
        entries.extend([
            f'\t["{game_id}"] = {{',
            f'\t\tname = "Fixture Gem {index}' + (' 火' if index == 1 else '') + '",',
            f'\t\tgameId = "{game_id}",',
            f'\t\tgrantedEffectId = "FixturePlayer{index}",',
            '\t\tvariantId = "Fixture",',
            '\t\ttags = { strength = true, spell = true },',
            f'\t\tgemType = "{"Support" if support else "Spell"}",',
            '\t},',
        ])
    entries.append('}')
    return '\n'.join(entries) + '\n'


class GemInstallTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.cache = self.root / 'cache/ninja-gems-api.lua'
        self.engine = self.root / 'engine/src/Data/Gems.lua'
        self.text = synthetic_source()
        encoded = self.text.encode('utf8')
        patches = [
            mock.patch.object(reference, 'ROOT', self.root),
            mock.patch.object(reference, 'OUT', self.root / 'output'),
            mock.patch.object(reference, 'GEM_CACHE', self.cache),
            mock.patch.object(reference, 'GEM_ENGINE', self.engine),
            mock.patch.object(reference, 'GEM_MIN_GAME_IDS', 900),
            mock.patch.object(reference, 'GEM_GAME_ID_COUNT', 900),
            mock.patch.object(reference, 'GEM_SOURCE_BYTES', len(encoded)),
            mock.patch.object(reference, 'GEM_SOURCE_SHA256', hashlib.sha256(encoded).hexdigest()),
            mock.patch.dict(os.environ, {'P2F_GEMS_FILE': ''}),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        reference.reference.cache_clear()
        self.addCleanup(reference.reference.cache_clear)

    def install(self, data=None):
        return install_build_gems.install_gems_bytes(self.text.encode('utf8') if data is None else data)

    def test_clean_environment_degrades_without_guessed_ids(self):
        self.assertEqual(reference.gem_status(),
                         {'source': 'none', 'gameIds': 0, 'mapped': 0, 'available': False})
        self.assertEqual(list(reference.gem_ids()), [])

    def test_install_success_utf8_crlf_and_status(self):
        skills = self.root / 'output/skills/poe2_skills.jsonl'
        skills.parent.mkdir(parents=True)
        skills.write_text(json.dumps({'english_name': 'Fixture Gem 1', 'name': '测试宝石',
                                      'slug': 'fixture-1'}) + '\n', encoding='utf8')
        data = ('\ufeff' + self.text).replace('\n', '\r\n').encode('utf8')
        status = self.install(data)
        self.assertEqual(status, {'source': 'cache', 'gameIds': 900, 'mapped': 1, 'available': True})
        self.assertEqual(self.cache.read_bytes(), self.text.encode('utf8'))
        rows = list(reference.gem_ids())
        self.assertEqual(len(rows), 900)
        self.assertEqual(rows[1][1], 'Fixture Gem 1 火')
        self.assertTrue(rows[0][4])
        self.assertFalse(rows[1][4])

    def test_bad_source_never_overwrites_existing_cache(self):
        self.install()
        before = self.cache.read_bytes()
        for bad in (b'not lua', b'\xff\xfe', self.text.encode('utf8')[:-80],
                    self.text.replace('Fixture Gem 2', 'Tampered Gem 2', 1).encode('utf8')):
            with self.subTest(length=len(bad)):
                with self.assertRaises(reference.GemSourceError):
                    self.install(bad)
                self.assertEqual(self.cache.read_bytes(), before)
        with self.assertRaises(TypeError):
            install_build_gems.install_gems_bytes(str(self.cache))

    def test_parser_rejects_executable_lua(self):
        with self.assertRaises(reference.GemSourceError):
            reference.parse_gem_source('return { value = os.execute("bad") }')

    def test_explicit_env_overrides_cache_and_bad_env_is_unavailable(self):
        self.install()
        env_file = self.root / 'provided/Gems.lua'
        env_file.parent.mkdir()
        env_file.write_text(self.text, encoding='utf8')
        os.environ['P2F_GEMS_FILE'] = str(env_file)
        self.assertEqual(reference.gem_status()['source'], 'env')
        env_file.write_text('broken', encoding='utf8')
        self.assertFalse(reference.gem_status()['available'])
        with self.assertRaises(reference.GemSourceError):
            list(reference.gem_ids())

    def test_legacy_index_remains_a_compatibility_fallback(self):
        legacy = self.root / 'assets/ninja-index.json'
        legacy.parent.mkdir()
        legacy.write_text(json.dumps({'gems': {
            'Metadata/Items/Gems/Legacy': ['Legacy Gem', '', 'legacy', '', True]}}), encoding='utf8')
        self.assertEqual(reference.gem_status(),
                         {'source': 'legacy', 'gameIds': 1, 'mapped': 1, 'available': True})
        self.assertEqual(list(reference.gem_ids()),
                         [('Metadata/Items/Gems/Legacy', 'Legacy Gem', '', '', True)])

    def test_cli_install_and_failure_preserve_cache(self):
        source = self.root / 'provided/Gems.lua'
        source.parent.mkdir()
        source.write_text(self.text, encoding='utf8')
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(install_build_gems.main([str(source)]), 0)
        self.assertTrue(json.loads(output.getvalue())['installed'])
        before = self.cache.read_bytes()
        source.write_text('broken', encoding='utf8')
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(install_build_gems.main([str(source)]), 2)
        self.assertEqual(self.cache.read_bytes(), before)

    @unittest.skipUnless(REAL_GEM_ENGINE.is_file(),
                         'local PoB2 0.26.0 engine is not installed')
    def test_real_local_engine_source_is_verified_read_only(self):
        source = REAL_GEM_ENGINE
        before = source.read_bytes()
        with mock.patch.multiple(reference, GEM_MIN_GAME_IDS=900, GEM_GAME_ID_COUNT=1245,
                                 GEM_SOURCE_BYTES=685089,
                                 GEM_SOURCE_SHA256='d9c7d090de75bb19af9b77a2aaf2ad89e5de6c36653a6e8fac894710013b702b'):
            verified = reference.validate_gem_source(before.decode('utf8'))
            self.assertEqual(len(reference.parse_gem_source(before.decode('utf8'))), 1245)
        self.assertEqual(verified['version'], '0.26.0')
        self.assertEqual(verified['gameIds'], 1245)
        self.assertEqual(source.read_bytes(), before)

    def test_optional_engine_path_matches_adapter(self):
        self.assertEqual(REAL_GEM_ENGINE, pob_adapter.ENGINE / 'src/Data/Gems.lua')
        self.assertEqual(REAL_GEM_ENGINE, reference.POB_ENGINE / 'src/Data/Gems.lua')


if __name__ == '__main__':
    unittest.main()

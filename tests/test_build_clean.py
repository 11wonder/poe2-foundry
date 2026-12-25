"""Clean-install regressions using temporary files and bundled game data only.

These tests never read player builds, execute Lua, contact the network, or
install anything into the repository. The optional real-engine test reads only
its public Gems.lua data file and writes solely beneath TemporaryDirectory.
"""
from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import build_agent  # noqa: E402
import build_catalog  # noqa: E402
import build_reference as reference  # noqa: E402
import pob_adapter  # noqa: E402
from tools import install_build_gems  # noqa: E402

REAL_GEM_ENGINE = reference.GEM_ENGINE


class CleanInstallTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='p2f-clean-install-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.cache = self.root / 'cache/ninja-gems-api.lua'
        self.engine = self.root / 'engine/src/Data/Gems.lua'
        patches = [
            mock.patch.object(reference, 'ROOT', self.root),
            mock.patch.object(reference, 'OUT', self.root / 'output'),
            mock.patch.object(reference, 'GEM_CACHE', self.cache),
            mock.patch.object(reference, 'GEM_ENGINE', self.engine),
            mock.patch.dict(os.environ, {'P2F_GEMS_FILE': ''}),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        reference.reference.cache_clear()
        build_agent.catalog.cache_clear()
        build_catalog.gear_catalog.cache_clear()
        self.addCleanup(reference.reference.cache_clear)
        self.addCleanup(build_agent.catalog.cache_clear)
        self.addCleanup(build_catalog.gear_catalog.cache_clear)

    def test_missing_cache_and_engine_degrade_without_guessed_ids(self):
        self.assertEqual(reference.gem_status(),
                         {'source': 'none', 'gameIds': 0, 'mapped': 0, 'available': False})
        self.assertEqual(list(reference.gem_ids()), [])
        self.assertFalse(self.cache.exists())
        self.assertFalse(self.engine.exists())

    def test_corrupt_optional_files_are_ignored_and_not_modified(self):
        for path in (self.cache, self.engine):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'corrupt optional data\n')
        self.assertEqual(reference.gem_status(),
                         {'source': 'none', 'gameIds': 0, 'mapped': 0, 'available': False})
        self.assertEqual(list(reference.gem_ids()), [])
        for path in (self.cache, self.engine):
            self.assertEqual(path.read_bytes(), b'corrupt optional data\n')

    def test_real_offline_catalog_keeps_chinese_skills_without_gem_sources(self):
        # Keep the tracked output library, while ROOT has no legacy gem index and
        # both optional gem paths above remain absent.
        with mock.patch.object(reference, 'OUT', ROOT / 'output'):
            result = build_agent.query({'kind': 'skill', 'text': '冰霜新星'})
        self.assertGreater(result['count'], 0)
        self.assertTrue(any('冰霜新星' in str(row) for row in result['rows']))
        self.assertFalse(self.cache.exists())
        self.assertFalse(self.engine.exists())

    def test_local_gems_install_only_to_temp_and_refresh_snapshot(self):
        source = REAL_GEM_ENGINE
        if not source.is_file():
            self.skipTest('local PoB2 Gems.lua is not installed')
        original = source.read_bytes()
        try:
            verified = reference.validate_gem_source(original.decode('utf8'))
        except (UnicodeDecodeError, reference.GemSourceError) as exc:
            self.skipTest(f'local Gems.lua is not a verified 0.26.0 source: {exc}')

        local = self.root / 'provided/Data/Gems.lua'
        local.parent.mkdir(parents=True)
        local.write_bytes(original)
        with mock.patch.object(reference, 'GEM_ENGINE', local), \
                mock.patch.object(reference, 'OUT', ROOT / 'output'), \
                mock.patch.object(reference.reference, 'cache_clear',
                                  wraps=reference.reference.cache_clear) as clear:
            before = reference.gem_status()
            self.assertEqual(before['source'], 'engine')
            self.assertFalse(self.cache.exists())
            installed = install_build_gems.install_gems_bytes(original)
            clear.assert_called_once_with()

            self.assertEqual(installed['source'], 'cache')
            self.assertEqual(installed['gameIds'], verified['gameIds'])
            self.assertTrue(installed['available'])
            self.assertEqual(self.cache.read_bytes(),
                             reference._canonical_gem_text(original.decode('utf8')).encode('utf8'))
            self.assertEqual(local.read_bytes(), original)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(list(reference.gem_ids()), list(reference.parse_gem_source(original.decode('utf8'))))
            self.assertEqual(reference.gem_status()['source'], 'cache')

    def test_no_engine_status_and_compare_fail_closed_without_subprocess(self):
        worker = self.root / 'bridge/compare.py'
        engine = self.root / 'missing-engine'
        with mock.patch.multiple(pob_adapter, WORKER=worker, ENGINE=engine), \
                mock.patch.object(pob_adapter.subprocess, 'run') as run:
            state = pob_adapter.status()
            self.assertFalse(state['available'])
            self.assertIn('compare.py', state['missing'])
            self.assertIn('HeadlessWrapper.lua', state['missing'])
            with self.assertRaisesRegex(ValueError, '桥接器'):
                pob_adapter.compare({'buildXml': '<build/>', 'candidateXml': '<build/>'})

            # Even a present worker must not launch without a complete engine.
            worker.parent.mkdir(parents=True)
            worker.write_text('raise AssertionError("must not execute")\n', encoding='utf8')
            with self.assertRaisesRegex(ValueError, '引擎'):
                pob_adapter.compare({'buildXml': '<build/>', 'candidateXml': '<build/>'})
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()

"""The installer must verify files before launching the worker or publishing the target."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

from tools import install_pob2 as setup


class InstallerTests(unittest.TestCase):
    files = {'src/HeadlessWrapper.lua': b'known source', 'runtime/lua51.dll': b'known binary'}

    def run_install(self, malformed=None, fail_smoke=False):
        entries = {name: (len(data), hashlib.sha256(data).hexdigest()) for name, data in self.files.items()}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / 'local.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                for name, data in self.files.items():
                    z.writestr('upstream/' + name, (b'x' * len(data)) if name == malformed else data)
                z.writestr('upstream/../../ignored', 'do not extract')
            dest = root / 'installed'
            effect = ValueError('synthetic smoke failure') if fail_smoke else None
            with patch.object(setup, 'manifest', return_value=entries), patch.object(setup, 'platform_check'), \
                 patch.object(setup, 'download', side_effect=AssertionError('offline')), \
                 patch.object(setup, 'smoke', return_value=179, side_effect=effect) as smoke:
                if malformed or fail_smoke:
                    with self.assertRaises(ValueError):
                        setup.install(dest, archive)
                    self.assertFalse(dest.exists())
                    self.assertFalse(list(root.glob('.pob2-setup-*')))
                    self.assertEqual(smoke.call_count, int(fail_smoke))
                    return
                self.assertEqual(setup.install(dest, archive), 179)
                self.assertTrue(all((dest / n).read_bytes() == b for n, b in self.files.items()))
                self.assertFalse((root / 'ignored').exists())
                with self.assertRaisesRegex(ValueError, '未覆盖'):
                    setup.install(dest, archive)
                self.assertEqual(setup.install(dest, check=True), 179)

    def test_local_zip_install_and_no_overwrite(self):
        self.run_install()

    def test_bad_hash_does_not_publish_or_execute(self):
        self.run_install(malformed='runtime/lua51.dll')

    def test_failed_smoke_leaves_no_installation(self):
        self.run_install(fail_smoke=True)

    def test_bad_mirror_archive_does_not_leave_partial_extraction_in_official_install(self):
        entries={name:(len(data),hashlib.sha256(data).hexdigest()) for name,data in self.files.items()}
        with TemporaryDirectory() as directory:
            root=Path(directory)
            cfg=root/'sources.json'
            cfg.write_text(json.dumps({'version':'0.26.0','commit':setup.PIN,'mirrors':[{
                'name':'Synthetic mirror','url':'https://example.invalid/pob2.zip','size':10,'sha256':'a'*64
            }]}),encoding='utf8')
            def mock_fetch(source,cache):
                path=cache/'sample.zip'
                with zipfile.ZipFile(path,'x') as z:
                    for name,data in self.files.items():
                        if source.url!=setup.URL and name.startswith('runtime/'):
                            data=b'x'*len(data)
                        z.writestr('source/'+name,data)
                return path,cache/'missing.json'
            with patch.object(setup,'manifest',return_value=entries),patch.object(setup,'platform_check'), \
                 patch.object(setup,'SOURCES_CONFIG',cfg),patch.object(setup,'smoke',return_value=179) as smoke, \
                 patch.object(setup.network,'fetch',side_effect=mock_fetch) as fetch:
                self.assertEqual(setup.install(root/'installed'),179)
            self.assertEqual([c.args[0].url for c in fetch.call_args_list],['https://example.invalid/pob2.zip',setup.URL])
            self.assertTrue(all((root/'installed'/k).read_bytes()==v for k,v in self.files.items()))
            smoke.assert_called_once()

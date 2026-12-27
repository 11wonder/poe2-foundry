import json
import tempfile
import unittest
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import build_diagnosis as bd
import card_store
import p2f_runtime as runtime
import updater


class StorageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.path = self.root / "userdata/p2f.db"
        self.old = self.root / "output/local_builds.json"
        self.old.parent.mkdir()
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.enterContext = stack.enter_context
        self.enterContext(patch.object(bd, "SAVED_BUILDS_PATH", self.path))

    def test_many_cards(self):
        with ThreadPoolExecutor(6) as pool:
            rows = list(pool.map(lambda i: bd.save_build_record(
                {"snapshot": {"source_key": str(i)}}), range(60)))
        self.assertEqual(len(bd.list_saved_builds()), 60)
        first = rows[0]["id"]
        bd.update_build_note(first, "保留")
        self.assertEqual(bd.get_saved_build(first)["note"], "保留")
        self.assertTrue(bd.delete_saved_build(first))
        self.assertEqual(len(bd.list_saved_builds()), 59)

    def test_interrupted_retry_move(self):
        rows = [dict(id=str(i), note="备注", updated_at=i, extra={"future": True},
                     _pob=dict(original="a", current="b", past=["a"], future=[], revision="r"))
                for i in range(3)]
        self.old.write_text(json.dumps(rows))
        with patch.object(card_store, "values", side_effect=[card_store.values(rows[0]), OSError()]):
            with self.assertWarns(UserWarning):
                self.assertEqual(card_store.load(self.path), rows)
        self.assertEqual(card_store.load(self.path), rows[::-1])
        self.assertEqual(next((self.path.parent/"backups").glob("*.json")).read_bytes(), self.old.read_bytes())
        self.assertNotIn("_pob", card_store.load(self.path, summary=True)[0])
        bd.delete_saved_build("0")
        moved = self.root / "new/userdata"
        moved.parent.mkdir()
        self.path.parent.rename(moved)
        self.assertEqual(card_store.load(moved/"p2f.db"), rows[:0:-1])

    def test_duplicate_ids(self):
        self.old.write_text('[{"id":"1"},{"id":"1"}]')
        with self.assertRaises(ValueError):
            card_store.save(self.path, [{"id":"2"}])
        with self.assertWarns(UserWarning):
            self.assertEqual(len(card_store.load(self.path)), 2)

    def test_legacy_updater_preflight_does_not_seed_userdata(self):
        import subprocess
        import sys
        source = self.old.with_name("custom_logic.md")
        source.write_text("template")
        subprocess.run([sys.executable, "-I", "-B", "-c",
            "import sys; sys.path.insert(0,sys.argv[1]); import p2f_runtime as r; "
            "p=r.user_file('custom_logic.md',root=r.Path(sys.argv[2])); "
            "assert p.read_text()=='template'", str(runtime.ROOT), str(self.root)], check=True)
        self.assertFalse(self.path.parent.exists())

    def test_upgrade_and_rollback(self):
        old = self.old.with_name("runtime_settings.json")
        old.write_text("old")
        target = runtime.user_file(old.name, root=self.root)
        self.assertEqual(target.read_text(), "old")
        target.write_text("new")
        self.assertEqual(runtime.user_file(old.name, root=self.root).read_text(), "new")
        self.old.write_text('[{"id":"old"}]')
        bd.update_build_note("old", "new")
        state = self.root/".p2f"
        self.enterContext(patch.multiple(runtime, ROOT=self.root, STATE=state,
            BACKUP=state/"backup", JOURNAL=state/"pending.json"))
        self.enterContext(patch.object(updater, "ROOT", self.root))
        src = self.root / "stage"
        (src/"userdata").mkdir(parents=True)
        (src/"userdata/p2f.db").write_text("bad")
        (src/"userdata/runtime_settings.json").write_text("bad")
        (src/"VERSION").write_text("2")
        (self.root/"VERSION").write_text("1")
        updater._install(src, "test", 8766, "2", lambda _: None)
        self.assertEqual((self.root/"VERSION").read_text(), "2")
        runtime.rollback()
        self.assertEqual((self.root/"VERSION").read_text(), "1")
        self.assertEqual(bd.get_saved_build("old")["note"], "new")
        self.assertEqual(target.read_text(), "new")

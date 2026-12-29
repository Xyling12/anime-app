"""Регрессии обслуживания общего VPS. Запускать через python -B."""

from datetime import datetime, timedelta, timezone
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"


def module(name):
    spec = spec_from_file_location(name, DEPLOY / (name + ".py"))
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


gc = module("anipulse-build-gc")
tt = module("takertap-daily-backup")
now = datetime(2026, 12, 29, tzinfo=timezone.utc)
today = now.date()


class Retention(unittest.TestCase):
    def test_age_owner_and_references(self):
        image = {"Id": "id", "Created": (now - timedelta(hours=7)).isoformat(),
                 "Config": {"Labels": {gc.LABEL: gc.VALUE}}}
        self.assertTrue(gc.eligible(image, set(), now))
        self.assertFalse(gc.eligible(image, {"id"}, now))
        for delta in [{"RepoTags": ["release"]}, {"RepoDigests": ["digest"]},
                      {"Config": {}}, {"Config": {"Labels": {gc.LABEL: "another"}}},
                      {"Created": (now - timedelta(hours=5)).isoformat()}]:
            self.assertFalse(gc.eligible(image | delta, set(), now))

    def test_no_cascade_or_forced_deletion(self):
        ident = "sha256:" + "a" * 64
        image = {"Id": ident, "Created": "2020-12-01T00:00:00Z",
                 "Config": {"Labels": {gc.LABEL: gc.VALUE}}}
        import json
        with patch.object(gc, "safe_to_run", return_value=True), \
             patch.object(gc, "leaves", return_value={ident}), \
             patch.object(gc, "docker", side_effect=[json.dumps([image]), "container", "other", "ok"]) as cmd:
            gc.collect(True)
            cmd.assert_called_with("image", "rm", "--no-prune", ident)

    def test_busy_or_race_or_dry_run(self):
        import json
        ident = "sha256:" + "b" * 64
        image = {"Id": ident, "Created": "2020-12-01T00:00:00Z",
                 "Config": {"Labels": {gc.LABEL: gc.VALUE}}}
        for busy, apply in [(True, True), (False, True), (False, False)]:
            with patch.object(gc, "safe_to_run", return_value=not busy), \
                 patch.object(gc, "leaves", side_effect=[{ident}, set(), set()]), \
                 patch.object(gc, "docker", side_effect=[json.dumps([image]), "c", "other"]) as cmd:
                gc.collect(apply)
                self.assertTrue(all(call.args[:2] != ("image", "rm") for call in cmd.call_args_list))

    def test_rotation_and_gaps(self):
        days = {today - timedelta(days=i) for i in range(90)}
        kept = tt.retain(days)
        self.assertEqual({(today - d).days for d in kept}, {0, 1, 2, 3, 4, 5, 6, 7, 14, 21, 28})
        sparse = {today - timedelta(days=30*i) for i in range(7)}
        self.assertEqual(tt.retain(sparse), sparse)

    def database(self, root):
        backups = root / "backups"
        backups.mkdir()
        src = root / "takertap.db"
        db = sqlite3.connect(src)
        try:
            db.execute("create table daily (value integer)")
            db.execute("insert into daily values (42)")
            db.commit()
        finally:
            db.close()
        for n in range(1, 43):
            day = today - timedelta(days=n)
            (backups / f"takertap_{day:%Y%m%d}.db").write_bytes(src.read_bytes())
        return backups, src

    @unittest.skipUnless(hasattr(__import__("os"), "O_DIRECTORY"), "Проверка fsync каталога на Linux")
    def test_automatic_only(self):
        with tempfile.TemporaryDirectory() as name:
            folder, src = self.database(Path(name))
            other = folder / "takertap_manual.db"
            other.write_bytes(b"manual")
            tt.backup(src.parent, today, False)
            self.assertEqual(len(list(folder.glob("*.db"))), 43)
            tt.backup(src.parent, today, True)
            self.assertEqual(len(list(folder.glob("*.db"))), 12)
            self.assertEqual(other.read_bytes(), b"manual")
            self.assertGreater(tt.inspect_copy(folder / "takertap_20261229.db")[2], 0)

    @unittest.skipUnless(hasattr(__import__("os"), "O_DIRECTORY"), "Проверка fsync каталога на Linux")
    def test_failure_does_not_prune(self):
        for bad in ["source", "archived", "symlink"]:
            with tempfile.TemporaryDirectory() as name:
                folder, src = self.database(Path(name))
                target = sorted(folder.iterdir())[0]
                if bad == "source":
                    src.write_bytes(b"broken")
                elif bad == "symlink":
                    target.unlink()
                    target.symlink_to(src)
                else:
                    target.write_bytes(b"broken")
                before = {p.name: p.read_bytes() for p in folder.iterdir()}
                with self.assertRaises((ValueError, sqlite3.Error)):
                    tt.backup(src.parent, today, True)
                self.assertTrue(all((folder / k).read_bytes() == v for k, v in before.items()))


if __name__ == "__main__":
    unittest.main()

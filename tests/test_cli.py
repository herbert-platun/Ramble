import os
import tempfile
import unittest
from pathlib import Path

from auslosung import cli
from auslosung.routing import Router, compile_pattern


class CliTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = str(Path(self.tmp.name) / "t.db")

    def build(self, *argv):
        args = cli.parse_args(["--db", self.db, "--port", "8123", *argv])
        app = cli.build_app(args)
        self.addCleanup(app.draws.db.close)
        return args, app

    def test_defaults_have_no_admin(self):
        args, app = self.build()
        self.assertFalse(args.admin)
        self.assertIsNone(app.admin)
        self.assertNotIn("Verwaltung", cli.banner(app, args))

    def test_admin_key_or_lan_switch_admin_on(self):
        for extra in (["--admin"], ["--admin-key", "abc"], ["--admin-lan"]):
            args, app = self.build(*extra)
            self.assertIsNotNone(app.admin, extra)
        args, app = self.build("--admin-key", "abc")
        self.assertEqual(app.admin_key, "abc")
        self.assertIn("/admin#abc", cli.banner(app, args))
        self.assertIn("nur von diesem Rechner", cli.banner(app, args))
        args, app = self.build("--admin-lan")
        self.assertTrue(app.admin_lan)
        self.assertEqual(len(app.admin_key), 22)                      # zufällig erzeugt
        self.assertIn("auch von anderen Geräten", cli.banner(app, args))

    def test_proxy_url_and_backups(self):
        folder = Path(self.tmp.name) / "b"
        args, app = self.build("--proxy", "--url", "https://los.example.org", "--backup-dir", str(folder))
        self.assertTrue(app.proxy)
        self.assertIn("https://los.example.org/", cli.banner(app, args))
        for _ in range(50):                                         # die Sicherung läuft im Hintergrund
            if list(folder.glob("auslosung-*.db")):
                break
            import time
            time.sleep(0.05)
        self.assertEqual(len(list(folder.glob("auslosung-*.db"))), 1)

    def test_old_unsaved_tables_are_purged_on_start(self):
        args, app = self.build()
        app.draws.create("Weg damit")
        app.draws.db.execute("UPDATE draws SET created_at = 0")
        _, app2 = self.build()
        self.assertEqual(app2.draws.db.value("SELECT COUNT(*) FROM draws"), 0)

    def test_migrates_fresh_database(self):
        _, app = self.build()
        self.assertGreaterEqual(app.draws.db.value("PRAGMA user_version"), 5)
        self.assertTrue(os.path.exists(self.db))


class RouterTest(unittest.TestCase):
    def test_patterns(self):
        self.assertTrue(compile_pattern("/api/d/{code}/state").fullmatch("/api/d/AB12/state"))
        self.assertFalse(compile_pattern("/api/d/{code}/state").fullmatch("/api/d/AB12/x/state"))
        self.assertEqual(compile_pattern("/s/{rest:path}").fullmatch("/s/a/b/c.js").group("rest"), "a/b/c.js")
        self.assertIsNone(compile_pattern("/{kind:host|t}/{code}").fullmatch("/x/AB12"))

    def test_first_match_wins_and_method_matters(self):
        r = Router()
        r.get("/a/{x}")(lambda h: "spezial")
        r.get("/a/{x:.+}")(lambda h: "allgemein")
        r.post("/a/{x}", limiter=None, limit=5)(lambda h: "post")
        route, params = r.match("GET", "/a/1")
        self.assertEqual((route.fn(None), params), ("spezial", {"x": "1"}))
        self.assertEqual(r.match("GET", "/a/1/2")[0].fn(None), "allgemein")
        route, _ = r.match("POST", "/a/1")
        self.assertEqual((route.limiter, route.limit), (None, 5))
        self.assertIsNone(r.match("PUT", "/a/1"))
        self.assertIsNone(r.match("GET", "/b"))

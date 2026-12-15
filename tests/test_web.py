import http.client
import json
import threading
import unittest
import urllib.error
import urllib.request

from auslosung.app import App
from auslosung.handler import Handler, Server
from auslosung.web import assets, pages

from .helpers import fresh


class WebTest(unittest.TestCase):
    def test_pages_and_assets(self):
        for kind in ("lobby", "host", "play"):
            self.assertIn(b"/static/js/main.js", pages.page(kind))
        self.assertIn(b"/static/admin/admin.js", pages.admin_page())
        self.assertIsNotNone(assets.read("js/main.js"))
        self.assertIn(b"@font-face", assets.read("css/fonts.css")[0])
        self.assertIsNone(assets.read("../db.py"))
        self.assertIsNone(assets.read("../../auslosung/db.py"))
        for f in ("js/stages/slots.js", "js/slot-sfx.js", "css/slots.css", "img/symbols.svg"):
            self.assertIsNotNone(assets.read(f), f)
        self.assertIsNone(assets.read("js/stages/roulette.js"))
        for kind in ("host", "play"):
            self.assertIn(b'id="sym-cherry"', pages.page(kind))
        self.assertIn(b"css/slots.css", pages.page("lobby"))

    def test_play_has_desktop_layout(self):
        html = pages.page("play")
        for hook in (b'class="col-stage"', b'class="col-pick"', b'id="banner"', b'id="cards"'):
            self.assertIn(hook, html)
        css = assets.read("css/play.css")[0]
        self.assertIn(b"@media (min-width: 900px)", css)
        self.assertIn(b".col-stage", css)


class ApiTest(unittest.TestCase):
    """Echter Server auf einem freien Port: Fehler müssen als JSON zurückkommen, nie als Abbruch."""

    @classmethod
    def setUpClass(cls):
        draws, cls.db = fresh()
        quiet = type("QuietHandler", (Handler,), {"log_message": lambda *a: None, "app": App(draws, 0, "http://test")})
        cls.httpd = Server(("127.0.0.1", 0), quiet)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def post(self, path, body):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, raw, {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.load(e)

    def test_flow_and_bad_requests(self):
        status, d = self.post("/api/draws", {"title": "Test"})
        self.assertEqual(status, 200)
        code, key = d["code"], d["host_key"]
        self.assertEqual(self.post(f"/api/d/{code}/save", {"host_key": key})[0], 200)
        with urllib.request.urlopen(self.base + "/api/draws", timeout=5) as r:
            self.assertEqual([x["code"] for x in json.load(r)["draws"]], [code])
        for path, body in [(f"/api/d/{code}/join", b'"text"'), (f"/api/d/{code}/join", b"[]"),
                           (f"/api/d/{code}/remove", {"host_key": key, "entrant_id": None}),
                           (f"/api/d/{code}/rounds", {"host_key": key}),
                           ("/api/groups/delete", {}), ("/api/draws", {"group_id": "x"}),
                           (f"/api/d/{code}/join", b"{kaputt")]:
            status, data = self.post(path, body)
            self.assertEqual(status, 400, (path, body))
            self.assertIn("error", data)
        self.assertEqual(self.post(f"/api/d/{code}/pick", {"host_key": "falsch"})[0], 403)
        self.assertEqual(self.post("/api/d/ZZZZ/join", {"name": "Anna"})[0], 404)

    def test_keep_alive(self):
        """Eine Verbindung trägt mehrere Anfragen; ein ungelesener Rumpf schließt sie."""
        conn = http.client.HTTPConnection(*self.httpd.server_address, timeout=5)
        self.addCleanup(conn.close)

        def request(method, path, body=None):
            conn.request(method, path, body)
            r = conn.getresponse()
            r.read()
            return r.status, r.getheader("Connection")

        self.assertEqual(request("POST", "/api/draws", b'{"title": "x"}'), (200, None))
        sock = conn.sock
        self.assertEqual(request("GET", "/api/draws"), (200, None))
        self.assertIs(conn.sock, sock)
        self.assertEqual(request("POST", "/api/draws", b"x" * 20_000), (400, "close"))
        self.assertEqual(request("GET", "/api/draws"), (200, None))


class InternetTest(unittest.TestCase):
    """Betrieb hinter Reverse Proxy: Ratenbegrenzung je Client-IP, Verwaltung nie von außen."""

    def serve(self, **app_kw):
        from auslosung.admin import Admin
        from auslosung.handler import RateLimit
        draws, db = fresh()
        app = App(draws, 0, "https://los.example.org", proxy=True)
        app.admin, app.admin_key = Admin(db, draws), "geheim"
        quiet = type("H", (Handler,), {"log_message": lambda *a: None, "app": app,
                                       "creates": RateLimit(2, 0.0001), "writes": RateLimit(50, 1),
                                       "streams": RateLimit(5, 0.0001)})
        httpd = Server(("127.0.0.1", 0), quiet)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(lambda: (httpd.shutdown(), httpd.server_close()))
        return f"http://127.0.0.1:{httpd.server_address[1]}"

    def req(self, base, path, body=None, ip=None, key=None):
        headers = {"Content-Type": "application/json"}
        if ip:
            headers["X-Forwarded-For"] = ip
        if key:
            headers["X-Admin-Key"] = key
        r = urllib.request.Request(base + path, None if body is None else json.dumps(body).encode(), headers)
        try:
            with urllib.request.urlopen(r, timeout=5) as resp:
                return resp.status, resp.headers
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers

    def test_create_is_rate_limited_per_forwarded_ip(self):
        base = self.serve()
        codes = [self.req(base, "/api/draws", {"title": "x"}, ip="203.0.113.7")[0] for _ in range(3)]
        self.assertEqual(codes, [200, 200, 429])
        # Eine andere Client-IP ist davon unberührt; ein vorgetäuschter Anfang der Kette ändert nichts
        self.assertEqual(self.req(base, "/api/draws", {"title": "x"}, ip="198.51.100.9")[0], 200)
        self.assertEqual(self.req(base, "/api/draws", {"title": "x"}, ip="1.1.1.1, 203.0.113.7")[0], 429)

    def test_admin_not_reachable_through_proxy(self):
        base = self.serve()
        self.assertEqual(self.req(base, "/api/admin/overview", key="geheim")[0], 200)        # direkt, lokal
        self.assertEqual(self.req(base, "/api/admin/overview", key="geheim", ip="203.0.113.7")[0], 404)
        self.assertEqual(self.req(base, "/admin", ip="203.0.113.7")[0], 404)

    def test_security_headers(self):
        base = self.serve()
        _, headers = self.req(base, "/")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["X-Frame-Options"], "DENY")


class ClientQueueTest(unittest.TestCase):
    def test_slow_client_keeps_newest_state(self):
        from auslosung.app import Client
        c = Client("ABCD", None, "http://x")
        for i in range(40):
            c.send(str(i))
        got = [c.q.get_nowait() for _ in range(c.q.qsize())]
        self.assertEqual(got[-1], "39")
        self.assertEqual(len(got), 16)

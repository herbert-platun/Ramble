"""Alle Routen über echtes HTTP: Statuscodes, Fehlerabbildung, Rechte. Sichert das Verhalten beim Umbau ab."""
import json
import unittest
import urllib.error
import urllib.request

from .helpers import serve


class Client:
    def __init__(self, base: str):
        self.base = base

    def call(self, method: str, path: str, body=None, headers=None):
        raw = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
        req = urllib.request.Request(self.base + path, raw, headers or {}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read(), e.headers

    def json(self, method, path, body=None, headers=None):
        status, data, _ = self.call(method, path, body, headers)
        try:
            return status, json.loads(data)
        except ValueError:
            return status, data

    def get(self, path, headers=None):
        return self.json("GET", path, None, headers)

    def post(self, path, body=None, headers=None):
        return self.json("POST", path, {} if body is None else body, headers)


class GameRoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base, cls.app, cls.stop = serve()
        cls.c = Client(base)

    @classmethod
    def tearDownClass(cls):
        cls.stop()

    def table(self):
        _, d = self.c.post("/api/draws", {"title": "Route"})
        return d["code"], d["host_key"]

    def test_pages_and_static(self):
        code, _ = self.table()
        for path, marker in [("/", b"lobby"), (f"/host/{code}", b"host"), (f"/t/{code}", b"play")]:
            status, body, headers = self.c.call("GET", path)
            self.assertEqual(status, 200, path)
            self.assertIn("text/html", headers["Content-Type"])
            self.assertIn(marker, body)
        self.assertEqual(self.c.call("GET", "/host/ZZZZ")[0], 404)
        self.assertEqual(self.c.call("GET", "/t/ZZZZ")[0], 404)
        self.assertEqual(self.c.call("GET", "/gibt-es-nicht")[0], 404)
        status, _, headers = self.c.call("GET", "/static/js/main.js")
        self.assertEqual(status, 200)
        self.assertEqual(self.c.call("GET", "/static/js/main.js", headers={"If-None-Match": headers["ETag"]})[0], 304)
        self.assertIn("immutable", self.c.call("GET", "/static/js/main.js?v=1")[2]["Cache-Control"])
        self.assertEqual(self.c.call("GET", "/static/nope.js")[0], 404)
        self.assertEqual(self.c.call("GET", "/static/../db.py")[0], 404)
        status, _, headers = self.c.call("GET", "/favicon.ico")
        self.assertEqual((status, headers["Content-Type"].split(";")[0]), (200, "image/svg+xml"))

    def test_read_api(self):
        code, key = self.table()
        self.c.post(f"/api/d/{code}/save", {"host_key": key})
        status, data = self.c.get("/api/draws")
        self.assertEqual(status, 200)
        self.assertIn(code, [d["code"] for d in data["draws"]])
        self.assertIn("groups", data)
        status, state = self.c.get(f"/api/d/{code}/state")
        self.assertEqual((status, state["draw"]["code"]), (200, code))
        self.assertTrue(state["join_url"].endswith(f"/t/{code}"))
        self.assertEqual(self.c.get("/api/d/ZZZZ/state")[0], 404)
        self.assertEqual(self.c.get(f"/api/d/{code}/gibt-es-nicht")[0], 404)

    def test_player_actions(self):
        code, key = self.table()
        status, me = self.c.post(f"/api/d/{code}/join", {"name": "Anna"})
        self.assertEqual(status, 200)
        token = me["token"]
        self.c.post(f"/api/d/{code}/join", {"name": "Ben"})
        _, state = self.c.get(f"/api/d/{code}/state?token={token}")
        self.assertEqual(state["me"]["name"], "Anna")
        ben = next(e for e in state["entrants"] if e["name"] == "Ben")
        self.assertEqual(self.c.post(f"/api/d/{code}/tip", {"token": "falsch", "entrant_id": ben["id"]})[0], 403)
        self.assertEqual(self.c.post(f"/api/d/{code}/wager", {"token": "falsch", "wagers": {}})[0], 403)
        self.c.post(f"/api/d/{code}/pick", {"host_key": key})
        self.assertEqual(self.c.post(f"/api/d/{code}/tip", {"token": token, "entrant_id": ben["id"]}), (200, {"on": ben["id"]}))
        self.assertEqual(self.c.post(f"/api/d/{code}/wager", {"token": token, "wagers": {}})[0], 400)   # nicht Slots

    def test_host_actions_need_key(self):
        code, key = self.table()
        for name in ("Anna", "Ben"):
            self.assertEqual(self.c.post(f"/api/d/{code}/add", {"host_key": key, "name": name})[0], 200)
        _, state = self.c.get(f"/api/d/{code}/state")
        anna = state["entrants"][0]["id"]
        for action in ("add", "remove", "mode", "rounds", "pick", "group", "save", "reset", "bank"):
            self.assertEqual(self.c.post(f"/api/d/{code}/{action}", {})[0], 403, action)
            self.assertEqual(self.c.post(f"/api/d/{code}/{action}", {"host_key": "falsch"})[0], 403, action)
        self.assertEqual(self.c.post(f"/api/d/{code}/gibt-es-nicht", {"host_key": key})[0], 404)
        self.assertEqual(self.c.post(f"/api/d/{code}/mode", {"host_key": key, "mode": "plinko"})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/mode", {"host_key": key, "mode": "quatsch"})[0], 400)
        self.assertEqual(self.c.post(f"/api/d/{code}/rounds", {"host_key": key, "rounds": 5})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/save", {"host_key": key, "saved": True})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/group", {"host_key": key, "name": "Team"})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/remove", {"host_key": key, "entrant_id": anna})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/pick", {"host_key": key})[0], 400)   # nur noch ein Name
        self.assertEqual(self.c.post(f"/api/d/{code}/reset", {"host_key": key})[0], 200)
        self.assertEqual(self.c.post(f"/api/d/{code}/bank", {"host_key": key})[0], 200)

    def test_groups(self):
        code, key = self.table()
        self.c.post(f"/api/d/{code}/add", {"host_key": key, "name": "Anna"})
        _, g = self.c.post(f"/api/d/{code}/group", {"host_key": key, "name": "Kolleg:innen"})
        gid = (g.get("group") or g).get("id")
        _, listing = self.c.get("/api/draws")
        self.assertIn("Kolleg:innen", [x["name"] for x in listing["groups"]])
        self.assertEqual(self.c.post("/api/groups/delete", {"id": gid})[0], 200)
        self.assertEqual(self.c.post("/api/groups/delete", {})[0], 400)

    def test_bad_requests(self):
        code, _ = self.table()
        self.assertEqual(self.c.post(f"/api/d/{code}/join", b"[]")[0], 400)
        self.assertEqual(self.c.post(f"/api/d/{code}/join", b"{kaputt")[0], 400)
        self.assertEqual(self.c.post(f"/api/d/{code}/join", b" " * 20_000)[0], 400)           # zu groß
        self.assertEqual(self.c.post("/api/nope", {})[0], 404)
        self.assertEqual(self.c.post("/api/d/ZZZZ/join", {"name": "A"})[0], 404)

    def test_event_stream(self):
        import http.client
        code, _ = self.table()
        conn = http.client.HTTPConnection(self.c.base.split("//")[1], timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", f"/api/d/{code}/events")
        r = conn.getresponse()
        self.assertEqual((r.status, r.getheader("Content-Type")), (200, "text/event-stream"))
        lines = []
        while not any(x.startswith(b"data: ") for x in lines):
            lines.append(r.fp.readline())
        state = json.loads(next(x for x in lines if x.startswith(b"data: "))[6:])
        self.assertEqual(state["draw"]["code"], code)
        self.c.post(f"/api/d/{code}/join", {"name": "Neu"})          # Aktion löst einen weiteren Zustand aus
        later = r.fp.readline()
        while not later.startswith(b"data: "):
            later = r.fp.readline()
        self.assertEqual([e["name"] for e in json.loads(later[6:])["entrants"]], ["Neu"])


class AdminRoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base, cls.app, cls.stop = serve(admin=True)
        cls.c = Client(base)
        cls.key = {"X-Admin-Key": "k"}

    @classmethod
    def tearDownClass(cls):
        cls.stop()

    def a(self, method, path, body=None):
        return self.c.json(method, "/api/admin" + path, body if method == "GET" else (body or {}), self.key)

    def seed(self):
        _, d = self.c.post("/api/draws", {"title": "Admin"})
        for n in ("Anna", "Ben"):
            self.c.post(f"/api/d/{d['code']}/add", {"host_key": d["host_key"], "name": n})
        return d["code"]

    def test_access_rules(self):
        self.assertEqual(self.c.call("GET", "/admin")[0], 200)                       # Seite ohne Schlüssel
        self.assertEqual(self.c.call("GET", "/static/admin/admin.js")[0], 200)
        self.assertEqual(self.c.get("/api/admin/overview")[0], 403)                  # Daten nur mit Schlüssel
        self.assertEqual(self.c.get("/api/admin/overview", {"X-Admin-Key": "falsch"})[0], 403)
        self.assertEqual(self.a("GET", "/overview")[0], 200)
        for path in ("/admin", "/api/admin/overview", "/static/admin/admin.js"):    # über Proxy nie
            self.assertEqual(self.c.call("GET", path, headers={**self.key, "X-Forwarded-For": "203.0.113.1"})[0], 404)

    def test_admin_disabled(self):
        base, _, stop = serve(admin=False)
        self.addCleanup(stop)
        c = Client(base)
        self.assertEqual(c.call("GET", "/admin")[0], 404)
        self.assertEqual(c.json("GET", "/api/admin/overview", None, self.key)[0], 404)

    def test_reading(self):
        code = self.seed()
        self.assertGreater(self.a("GET", "/overview")[1]["counts"]["draws"], 0)
        self.assertIn(code, [d["code"] for d in self.a("GET", "/draws")[1]["draws"]])
        self.assertEqual([d["code"] for d in self.a("GET", "/draws?q=Admin")[1]["draws"]].count(code), 1)
        status, detail = self.a("GET", f"/draw/{code}")
        self.assertEqual((status, [e["name"] for e in detail["entrants"]]), (200, ["Anna", "Ben"]))
        self.assertEqual(self.a("GET", "/draw/ZZZZ")[0], 404)
        self.assertEqual(self.a("GET", f"/draw/{code}/export")[1]["draw"]["code"], code)
        self.assertEqual(self.a("GET", "/groups")[0], 200)
        status, raw, _ = self.c.call("GET", "/api/admin/backup", headers=self.key)
        self.assertEqual((status, raw[:15]), (200, b"SQLite format 3"))
        self.assertEqual(self.a("GET", "/gibt-es-nicht")[0], 404)

    def test_maintenance(self):
        self.seed()
        self.assertEqual(self.a("POST", "/integrity")[1]["integrity"], ["ok"])
        self.assertIn("after", self.a("POST", "/vacuum")[1])
        status, r = self.a("POST", "/sql", {"sql": "SELECT COUNT(*) AS n FROM draws"})
        self.assertEqual((status, r["columns"]), (200, ["n"]))
        self.assertEqual(self.a("POST", "/sql", {"sql": "DELETE FROM draws"})[0], 400)
        self.assertEqual(self.a("POST", "/purge", {"days": 0})[0], 400)
        self.assertEqual(self.a("POST", "/purge", {"days": 3650}), (200, {"deleted": 0}))
        self.assertEqual(self.a("POST", "/group/delete", {})[0], 400)

    def test_draw_actions(self):
        code = self.seed()
        entrants = self.a("GET", f"/draw/{code}")[1]["entrants"]
        eid = entrants[0]["id"]

        def post(action, body=None):
            return self.a("POST", f"/draw/{code}/{action}", body)

        self.assertEqual(post("rename", {"title": "Neu"})[0], 200)
        self.assertEqual(post("rename", {"title": " "})[0], 400)
        self.assertEqual(post("mode", {"mode": "plinko"})[0], 200)
        self.assertEqual(post("rounds", {"rounds": 3})[0], 200)
        self.assertEqual(post("chips", {"entrant_id": eid, "chips": 77})[0], 200)
        self.assertEqual(post("chips", {"entrant_id": eid, "chips": -1})[0], 400)
        self.assertEqual(post("entrant", {"entrant_id": eid, "name": "Annika"})[0], 200)
        self.assertEqual(post("bank")[0], 200)
        self.assertEqual(post("pot")[0], 200)
        self.assertEqual(post("kick", {"entrant_id": eid})[0], 200)
        self.assertEqual(post("gibt-es-nicht")[0], 404)
        self.assertEqual(self.a("POST", "/draw/ZZZZ/rename", {"title": "x"})[0], 404)
        self.assertEqual(post("delete"), (200, {"ok": True}))
        self.assertEqual(self.a("GET", f"/draw/{code}")[0], 404)

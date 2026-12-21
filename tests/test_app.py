import json
import threading
import time
import unittest
from unittest import mock

from auslosung import app as appmod
from auslosung import views
from auslosung.app import App, Client
from auslosung.game.rules import START_CHIPS, TIP_BONUS

from .helpers import fresh, lock_now, open_round


def entrant(i, chips=1000, tip=None):
    return {"id": i, "name": f"N{i}", "chips": chips, "tip_id": tip, "phone": 1, "member_id": None}


class PublicStateTest(unittest.TestCase):
    def setUp(self):
        self.s, self.db = fresh()
        self.app = App(self.s, 0, "http://t")
        self.d = self.s.create("Zustand")
        self.people = [self.s.join(self.d, n) for n in ("Anna", "Ben", "Chris")]

    def tearDown(self):
        self.db.close()

    def state(self, at=None):
        draw = self.s.get(self.d["code"])
        if at is None:
            return self.app.public(draw)
        with mock.patch.object(appmod, "now_ms", lambda: at):
            return self.app.public(draw)

    def test_basic_shape(self):
        st = self.state()
        self.assertEqual(st["draw"]["code"], self.d["code"])
        self.assertEqual([e["name"] for e in st["entrants"]], ["Anna", "Ben", "Chris"])
        self.assertEqual(st["entrants"][0]["chips"], START_CHIPS)
        self.assertEqual((st["rules"]["start"], st["rules"]["tip"]), (START_CHIPS, TIP_BONUS))
        self.assertIsNone(st["pick"])
        self.assertEqual((st["picked"], st["winners"], st["online"]), ([], [], 0))

    def test_secret_winner_not_published_before_lock(self):
        self.s.pick(self.s.get(self.d["code"]))
        pick = self.state()["pick"]
        self.assertFalse(pick["locked"])
        self.assertNotIn("winner", pick)
        self.assertNotIn("path", pick["layout"])

    def test_tips_are_counted_as_backers(self):
        self.s.pick(self.s.get(self.d["code"]))
        a, b, c = self.people
        self.s.tip(self.s.get(self.d["code"]), a, c["id"])
        self.s.tip(self.s.get(self.d["code"]), b, c["id"])
        st = {e["name"]: e for e in self.state()["entrants"]}
        self.assertEqual((st["Chris"]["backers"], st["Chris"]["backed"]), (2, 0))
        self.assertEqual(st["Anna"]["on"], c["id"])

    def test_balances_held_back_until_reveal(self):
        self.s.set_mode(self.s.get(self.d["code"]), "wheel")
        self.s.pick(self.s.get(self.d["code"]))
        a, b, c = self.people
        for p in (a, b, c):
            self.s.tip(self.s.get(self.d["code"]), p, c["id"])
        pick = lock_now(self.s, self.db, self.s.get(self.d["code"]))
        winner = pick["winner_id"]
        before = {e["id"]: e["chips"] for e in self.state(pick["ends_at"] - 1)["entrants"]}
        after = {e["id"]: e["chips"] for e in self.state(pick["ends_at"] + 1)["entrants"]}
        self.assertTrue(all(v == START_CHIPS for v in before.values()), before)     # noch nichts ausgezahlt zu sehen
        if winner == c["id"]:
            self.assertTrue(all(v == START_CHIPS + TIP_BONUS for v in after.values()), after)
        else:
            self.assertTrue(all(v == START_CHIPS for v in after.values()), after)

    def test_slots_wagers_and_paytable(self):
        self.s.set_mode(self.s.get(self.d["code"]), "slots")
        a, b, c = self.people
        self.assertIn("pay", self.state()["rules"])
        self.s.pick(self.s.get(self.d["code"]))
        open_round(self.db)
        self.s.wager(self.s.get(self.d["code"]), a, {c["id"]: 100})
        st = {e["name"]: e for e in self.state()["entrants"]}
        self.assertEqual(st["Anna"]["wagers"], {str(c["id"]): 100})
        self.assertEqual((st["Chris"]["backers"], st["Chris"]["backed"]), (1, 100))

    def test_helpers(self):
        view = views.entrant_view({**entrant(1), "phone": 0}, ["cherry", "red"], {2: 50}, (3, 150))
        self.assertEqual(view["wagers"], {"2": 50})
        self.assertEqual((view["backers"], view["backed"], view["phone"]), (3, 150, False))
        backed = views.backing_of([entrant(1, tip=3), entrant(2, tip=3), entrant(3)], {1: {3: 40}, 2: {1: 10}})
        self.assertEqual(backed, {3: (3, 40), 1: (1, 10)})
        self.assertEqual(views.rules_view({"mode": "wheel"}, None, [1, 2], 0), {"start": START_CHIPS, "tip": TIP_BONUS})
        self.assertIn("pay", views.rules_view({"mode": "slots"}, None, [1, 2, 3], 0))
        self.assertNotIn("pay", views.rules_view({"mode": "slots"}, None, [1], 0))

    def test_personal_adds_join_url_and_me(self):
        draw = self.s.get(self.d["code"])
        pub = self.app.public(draw)
        mine = self.app.personal(pub, draw, self.people[1]["token"], "https://los.example.org")
        self.assertEqual(mine["join_url"], f"https://los.example.org/t/{self.d['code']}")
        self.assertEqual(mine["me"]["name"], "Ben")
        self.assertNotIn("me", self.app.personal(pub, draw, "falsch", "x"))


class DeliveryTest(unittest.TestCase):
    def setUp(self):
        self.s, self.db = fresh()
        self.app = App(self.s, 0, "http://t")
        self.d = self.s.create("Versand")
        self.s.join(self.d, "Anna")
        self.client = Client(self.d["code"], None, "http://t")
        self.app.clients.add(self.client)

    def tearDown(self):
        self.db.close()

    def drain(self):
        out = []
        while not self.client.q.empty():
            out.append(json.loads(self.client.q.get_nowait()))
        return out

    def test_slow_client_keeps_newest(self):
        for i in range(40):
            self.client.send(str(i))
        got = [self.client.q.get_nowait() for _ in range(self.client.q.qsize())]
        self.assertEqual((len(got), got[-1]), (16, "39"))

    def test_notify_coalesces_bursts(self):
        for _ in range(50):
            self.app.notify(self.d["code"])
        time.sleep(App.NOTIFY_DELAY * 4)
        self.assertEqual(len(self.drain()), 1)
        self.app.notify(self.d["code"])                        # nach dem Versand geht wieder einer durch
        time.sleep(App.NOTIFY_DELAY * 4)
        self.assertEqual(len(self.drain()), 1)

    def test_notify_uses_one_background_thread(self):
        self.app.notify(self.d["code"])
        time.sleep(App.NOTIFY_DELAY * 4)
        before = threading.active_count()
        for _ in range(200):
            self.app.notify(self.d["code"])
            time.sleep(0.001)
        time.sleep(App.NOTIFY_DELAY * 4)
        self.assertEqual(threading.active_count(), before)         # kein Thread pro Meldung mehr
        self.assertTrue(self.app._worker.is_alive())

    def test_push_goes_to_one_client_only(self):
        other = Client(self.d["code"], None, "http://t")
        self.app.clients.add(other)
        self.app.push(self.client)
        self.assertEqual(len(self.drain()), 1)
        self.assertTrue(other.q.empty())

    def test_broadcast_only_reaches_same_table(self):
        elsewhere = Client("ZZZZ", None, "http://t")
        self.app.clients.add(elsewhere)
        self.app.broadcast(self.d["code"])
        self.assertEqual(len(self.drain()), 1)
        self.assertTrue(elsewhere.q.empty())
        self.app.broadcast("NOPE")                              # unbekannter Tisch: nichts passiert

    def test_broadcasts_never_reorder(self):
        """Mehrere Threads senden gleichzeitig: der zuletzt gelesene Stand muss auch zuletzt ankommen."""
        names = []

        def join(i):
            self.s.join(self.s.get(self.d["code"]), f"P{i}")
            self.app.broadcast(self.d["code"])
        threads = [threading.Thread(target=join, args=(i,)) for i in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        names = [len(m["entrants"]) for m in self.drain()]
        self.assertEqual(names[-1], 9)
        self.assertEqual(names, sorted(names))


class ScheduleTest(unittest.TestCase):
    def test_timer_is_planned_for_running_draw_and_cancelled_otherwise(self):
        s, db = fresh()
        self.addCleanup(db.close)
        app = App(s, 0, "http://t")
        d = s.create("Timer")
        s.join(d, "Anna")
        s.join(d, "Ben")
        app.schedule(d["code"])
        self.assertFalse(app.is_scheduled(d["code"]))          # nichts geplant, nichts läuft
        s.pick(s.get(d["code"]))
        app.schedule(d["code"])
        self.assertTrue(app.is_scheduled(d["code"]))

    def test_worker_broadcasts_when_the_time_has_come(self):
        """Der Hintergrund-Thread sendet am geplanten Zeitpunkt und plant danach den nächsten."""
        s, db = fresh()
        self.addCleanup(db.close)
        app = App(s, 0, "http://t")
        d = s.create("Zeitplan")
        s.join(d, "Anna")
        client = Client(d["code"], None, "http://t")
        app.clients.add(client)
        with app._cv:
            app._wakeups[d["code"]] = time.monotonic() + 0.1
            app._start_worker()
            app._cv.notify()
        self.assertIsNotNone(client.q.get(timeout=2))
        self.assertTrue(app._worker.is_alive())

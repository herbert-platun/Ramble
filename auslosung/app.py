"""Zustand für alle Geräte und Verteilung per Server-Sent Events."""
from __future__ import annotations

import contextlib
import json
import queue
import socket
import threading
import time
from typing import TYPE_CHECKING

from .game import slots
from .game.draws import Draws
from .game.rules import START_CHIPS, TIP_BONUS, now_ms

if TYPE_CHECKING:
    from .admin import Admin


def lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


class Client:
    def __init__(self, code: str, token: str | None, base: str):
        self.code, self.token, self.base = code, token, base
        self.q: queue.Queue = queue.Queue(maxsize=16)

    def send(self, msg: str) -> None:
        """Jede Nachricht ist ein vollständiger Zustand: ist ein langsames Gerät im Rückstand,
        fällt der älteste weg, nicht der neueste (sonst bliebe das Gerät auf altem Stand hängen)."""
        while True:
            try:
                self.q.put_nowait(msg)
                return
            except queue.Full:
                with contextlib.suppress(queue.Empty):
                    self.q.get_nowait()


class App:
    """Anwendungszustand: laufende Verbindungen, Versand und Zeitplan. Ein einziger Hintergrund-Thread
    führt alle Versandzeitpunkte aus (zusammengefasste Meldungen und Zeitpunkte, an denen sich etwas ändert)."""

    NOTIFY_DELAY = 0.05                   # Sekunden, in denen Meldungen zu einem Versand zusammengefasst werden
    WAKE_SLACK = 0.08                     # kleine Zugabe nach einem Zeitpunkt, damit der Zustand sicher fällig ist

    def __init__(self, draws: Draws, port: int, public_url: str | None, proxy: bool = False):
        self.draws, self.port, self.public_url = draws, port, public_url
        self.proxy = proxy                       # hinter Reverse Proxy: X-Forwarded-For für Ratenbegrenzung
        self.lan = lan_ip()
        self.clients: set[Client] = set()
        self.lock = threading.Lock()             # schützt clients
        self.admin: Admin | None = None          # nur mit --admin
        self.admin_key = ""
        self.admin_lan = False
        # Zustand lesen und senden am Stück, sonst überholt ein älterer Stand den neueren
        self.send_lock = threading.Lock()
        self._cv = threading.Condition()         # schützt _soon und _wakeups, weckt den Hintergrund-Thread
        self._soon: dict[str, float] = {}        # Tisch → Zeitpunkt (monotonic) des zusammengefassten Versands
        self._wakeups: dict[str, float] = {}     # Tisch → nächster Zeitpunkt, an dem sich etwas ändert
        self._worker: threading.Thread | None = None

    # -- Zeitplan ---------------------------------------------------------------
    def notify(self, code: str) -> None:
        """Wie broadcast(), aber zusammengefasst: viele Aktionen in kurzer Zeit (ein ganzer Raum tippt gleichzeitig)
        lösen nur einen Versand an alle aus, statt dass jede Aktion an jedes Gerät sendet (Aufwand ~ n²)."""
        with self._cv:
            self._soon.setdefault(code, time.monotonic() + self.NOTIFY_DELAY)
            self._start_worker()
            self._cv.notify()

    def schedule(self, code: str) -> None:
        """Auf den nächsten Zeitpunkt planen, an dem sich etwas ändert (Nichts geht mehr, Ende einer Runde,
        Ende der Ziehung). Dann wird gesendet und neu geplant. Ersetzt einen früheren Plan für den Tisch."""
        draw = self.draws.get(code)
        times = self.draws.wakeups(draw) if draw else []
        with self._cv:
            if not times:
                self._wakeups.pop(code, None)
                return
            self._wakeups[code] = time.monotonic() + max(0, times[0] + self.WAKE_SLACK * 1000 - now_ms()) / 1000
            self._start_worker()
            self._cv.notify()

    def is_scheduled(self, code: str) -> bool:
        with self._cv:
            return code in self._wakeups

    def _start_worker(self) -> None:
        """Hintergrund-Thread beim ersten Bedarf starten (unter _cv aufrufen)."""
        if self._worker is None:
            self._worker = threading.Thread(target=self._run, name="app-worker", daemon=True)
            self._worker.start()

    def _next_due(self) -> tuple[list[str], list[str]]:
        """Wartet, bis etwas fällig ist, und gibt (zusammengefasste Meldungen, Zeitpunkte) zurück, die dran sind."""
        with self._cv:
            while True:
                now = time.monotonic()
                soon = [c for c, t in self._soon.items() if t <= now]
                wake = [c for c, t in self._wakeups.items() if t <= now]
                if soon or wake:
                    for c in soon:
                        del self._soon[c]
                    for c in wake:
                        del self._wakeups[c]
                    return soon, wake
                ahead = [*self._soon.values(), *self._wakeups.values()]
                self._cv.wait(max(0.0, min(ahead) - now) if ahead else None)

    def _run(self) -> None:
        while True:
            soon, wake = self._next_due()
            for code in dict.fromkeys(soon + wake):
                try:
                    self.broadcast(code)
                except Exception as e:             # ein Fehler bei einem Tisch darf den Zeitplan nicht anhalten
                    print(f"! Versand fehlgeschlagen ({code}): {e}", flush=True)
            for code in wake:
                self.schedule(code)

    def public(self, draw: dict) -> dict:
        """Zustand für alle Geräte. Bis zum Ergebnis zeigen Konten den Stand vor der Abrechnung."""
        d = self.draws
        d.settle(draw)                              # falls der Timer verpasst wurde
        draw = d.fetch(draw["code"])
        t = now_ms()
        entrants = d.entrants(draw)
        wagers = d.wagers(draw)
        pick = d.latest(draw)
        self._show_balances_before_result(pick, entrants, wagers, t)
        backed = self._backing(entrants, wagers)
        skins = d.skins(draw, entrants)
        picked = d.picked_ids(draw)
        group = draw["group_id"] and d.db.one("SELECT id, name FROM groups WHERE id = ?", draw["group_id"])
        with self.lock:
            online = sum(1 for c in self.clients if c.code == draw["code"])
        return {
            "now": t,
            "draw": {k: draw[k] for k in ("code", "title", "mode", "rounds")}
                    | {"group": group or None, "saved": bool(draw["saved"])},
            "entrants": [self._entrant_view(e, skins[e["id"]], wagers.get(e["id"], {}), backed.get(e["id"], (0, 0)))
                         for e in entrants],
            "picked": sorted(picked),
            "pick": self._public_pick(pick, t) if pick else None,
            "winners": d.winners(draw),
            "online": online,
            "rules": self._rules(draw, pick, [e["id"] for e in entrants if e["id"] not in picked], t),
        }

    @staticmethod
    def _show_balances_before_result(pick: dict | None, entrants: list[dict], wagers: dict, t: int) -> None:
        """Abgerechnet, aber noch nicht zu sehen: Konten und Einsätze so zeigen wie davor (ändert die Listen)."""
        if not pick:
            return
        by_id = {e["id"]: e for e in entrants}
        if pick["mode"] == "slots":
            for r in pick["rounds"]:
                if r["locked"] and t < r["ends_at"]:
                    for bettor, x in r["payouts"].items():
                        if e := by_id.get(int(bettor)):
                            e["chips"] -= x["win"]
                            wagers[e["id"]] = {int(k): v for k, v in x["stakes"].items()}
        elif pick["locked"] and t < pick["ends_at"]:
            hits = pick["payouts"].get("hits", [])
            for bettor, on in pick["tips"].items():
                if e := by_id.get(int(bettor)):
                    e["tip_id"] = on
                    if int(bettor) in hits:
                        e["chips"] -= pick["payouts"]["bonus"]

    @staticmethod
    def _backing(entrants: list[dict], wagers: dict[int, dict[int, int]]) -> dict[int, tuple[int, int]]:
        """Je Name: (Anzahl Unterstützer, gesetzte Chips) aus Tipps und Einsätzen."""
        count: dict[int, int] = {}
        chips: dict[int, int] = {}
        for e in entrants:
            if e["tip_id"]:
                count[e["tip_id"]] = count.get(e["tip_id"], 0) + 1
        for stakes in wagers.values():
            for on, stake in stakes.items():
                count[on] = count.get(on, 0) + 1
                chips[on] = chips.get(on, 0) + stake
        return {on: (n, chips.get(on, 0)) for on, n in count.items()}

    @staticmethod
    def _entrant_view(e: dict, skin: list, wagers: dict[int, int], backing: tuple[int, int]) -> dict:
        return {"id": e["id"], "name": e["name"], "phone": bool(e["phone"]), "chips": e["chips"],
                "skin": skin, "member": bool(e["member_id"]), "on": e["tip_id"],
                "wagers": {str(k): v for k, v in wagers.items()},
                "backers": backing[0], "backed": backing[1]}

    @staticmethod
    def _rules(draw: dict, pick: dict | None, pool: list[int], t: int) -> dict:
        rules: dict = {"start": START_CHIPS, "tip": TIP_BONUS}
        if draw["mode"] == "slots" and len(pool) >= 2:
            names = len(pool)
            if pick and pick["mode"] == "slots" and t < pick["ends_at"]:
                names = len(pick["layout"]["slots"])
            rules["pay"] = slots.paytable(min(names, slots.MAX_NAMES))
        return rules

    @staticmethod
    def _public_pick(pick: dict, t: int) -> dict:
        keep = ["id", "mode", "locked", "locks_at", "started_at", "ends_at"]
        layout = pick["layout"]
        if pick["locked"]:
            keep += ["winner_id", "winner", "slot"]
        else:     # Weg der Plinko-Kugel gibt es erst nach dem Ziehen
            layout = {k: layout[k] for k in ("slots", "names", "per", "rows", "skins", "rounds", "q") if k in layout}
        out = {k: pick[k] for k in keep} | {"layout": layout}
        if pick["locked"]:
            out["payouts"] = pick["payouts"]
            if pick["mode"] != "slots":
                out["tips"] = pick["tips"]
        if pick["mode"] == "slots":
            out["rounds"] = [{k: r[k] for k in ("n", "calls_at", "locks_at", "started_at", "ends_at", "locked")}
                             | ({"result": r["result"], "payouts": r["payouts"]} if r["locked"] else {})
                             for r in pick["rounds"]]
        return out

    def personal(self, pub: dict, draw: dict, token: str | None, base: str) -> dict:
        s = dict(pub, join_url=f"{base}/t/{draw['code']}")
        me = self.draws.by_token(draw, token)
        if me:
            s["me"] = next((e for e in pub["entrants"] if e["id"] == me["id"]), None)
        return s

    def push(self, c: "Client") -> None:
        """Aktuellen Zustand nur an ein neu verbundenes Gerät."""
        with self.send_lock:
            draw = self.draws.get(c.code)
            if draw:
                c.send(json.dumps(self.personal(self.public(draw), draw, c.token, c.base)))

    def broadcast(self, code: str) -> None:
        with self.send_lock:
            draw = self.draws.get(code)
            if not draw:
                return
            pub = self.public(draw)
            with self.lock:
                targets = [c for c in self.clients if c.code == code]
            for c in targets:
                c.send(json.dumps(self.personal(pub, draw, c.token, c.base)))

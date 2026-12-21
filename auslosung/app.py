"""Verbundene Geräte, Versand per Server-Sent Events und Zeitplan. Was die Geräte sehen, steht in views.py."""
from __future__ import annotations

import contextlib
import json
import queue
import socket
import threading
import time
from typing import TYPE_CHECKING

from . import views
from .game.draws import Draws
from .game.rules import now_ms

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

    # -- Zustand für die Geräte ---------------------------------------------------
    def public(self, draw: dict) -> dict:
        """Zustand für alle Geräte am Tisch."""
        self.draws.settle(draw)                     # falls der Zeitplan verpasst wurde
        with self.lock:
            online = sum(1 for c in self.clients if c.code == draw["code"])
        return views.table_view(self.draws, self.draws.fetch(draw["code"]), online, now_ms())

    def personal(self, pub: dict, draw: dict, token: str | None, base: str) -> dict:
        s = dict(pub, join_url=f"{base}/t/{draw['code']}")
        me = self.draws.by_token(draw, token)
        if me:
            s["me"] = next((e for e in pub["entrants"] if e["id"] == me["id"]), None)
        return s

    def push(self, c: Client) -> None:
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

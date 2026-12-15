"""HTTP-Mechanik: Anfrage entgegennehmen, zur passenden Route leiten, Antwort senden, Event-Stream. Nur Standardbibliothek.

Was bei welchem Pfad passiert, steht in routes.py. Hier stehen nur Dinge, die für alle Routen gelten:
Ratenbegrenzung, Rumpf lesen, Fehler in Statuscodes übersetzen, Verwaltungsschutz, Cache-Köpfe.
"""
from __future__ import annotations

import json
import queue
import secrets
import sys
import threading
import time
from collections.abc import Mapping
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlparse

from . import __version__
from .app import App, Client
from .game.rules import DrawError
from .routes import router
from .web import assets

LOOPBACK = ("127.0.0.1", "::1", "::ffff:127.0.0.1")


class HttpError(Exception):
    """Antwort nur mit Statuscode (ohne JSON), z. B. 404 für die abgeschaltete Verwaltung."""

    def __init__(self, status: HTTPStatus):
        super().__init__(status.phrase)
        self.status = status


class RateLimit:
    """Token-Bucket je Schlüssel (IP): `burst` Anfragen sofort, danach `per_sec` pro Sekunde."""

    def __init__(self, burst: float, per_sec: float):
        self.burst, self.rate = burst, per_sec
        self.state: dict[str, tuple[float, float]] = {}
        self.lock = threading.Lock()

    def allow(self, key: str) -> bool:
        t = time.monotonic()
        with self.lock:
            tokens, last = self.state.get(key, (self.burst, t))
            tokens = min(self.burst, tokens + (t - last) * self.rate)
            ok = tokens >= 1
            self.state[key] = (tokens - 1 if ok else tokens, t)
            if len(self.state) > 10_000:        # alte, wieder volle Einträge verwerfen
                self.state = {k: v for k, v in self.state.items() if v[0] < self.burst}
            return ok


class Handler(BaseHTTPRequestHandler):
    app: App
    server_version = f"Auslosung/{__version__}"
    # Verbindung offen halten, sonst kostet jeder Klick einen neuen Verbindungsaufbau
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True      # Kopf und Rumpf nicht auf die Bestätigung warten lassen
    timeout = 60                        # ungenutzte Verbindungen wieder schließen

    # Je IP. Ein ganzer Raum teilt sich oft eine öffentliche Adresse (WLAN, NAT): die Grenzen für Mitspieler
    # sind darum weit (Hunderte Handys), nur Tische anlegen ist streng. Gröberen Schutz übernimmt der Webserver.
    writes = RateLimit(burst=600, per_sec=100)
    creates = RateLimit(burst=10, per_sec=1 / 30)
    streams = RateLimit(burst=400, per_sec=20)

    # Zustand der laufenden Anfrage, von dispatch() gesetzt
    query: dict[str, str]
    body: dict[str, Any]
    keep: bool = False                  # Verbindung nach einem POST offen lassen?

    @classmethod
    def bound_to(cls, app: App) -> type[Handler]:
        """Handler-Klasse für genau diese Anwendung (der Server legt je Anfrage eine Instanz an)."""
        return type("BoundHandler", (cls,), {"app": app})

    # -- Verbindung ------------------------------------------------------------
    def handle(self) -> None:
        try:
            super().handle()
        finally:
            self.app.draws.db.close()   # SQLite-Verbindung dieses Threads gleich schließen

    def handle_one_request(self) -> None:
        self.command = ""               # sonst wird das Schließen nach einem POST als Fehler protokolliert
        super().handle_one_request()

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        if self.close_connection:
            self.send_header("Connection", "close")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        if self.command == "POST":
            sys.stderr.write("· %s\n" % (format % args))

    # -- Anfrage ---------------------------------------------------------------
    def client_ip(self) -> str:
        """Nur mit --proxy zählt X-Forwarded-For (letzter Eintrag = vom Proxy gesetzt), sonst die Verbindung."""
        if self.app.proxy:
            fwd = self.headers.get("X-Forwarded-For", "").split(",")[-1].strip()
            if fwd:
                return fwd
        return self.client_address[0]

    def base_url(self) -> str:
        if self.app.public_url:
            return self.app.public_url.rstrip("/")
        host = self.headers.get("Host", f"localhost:{self.app.port}")
        if host.rsplit(":", 1)[0] in ("localhost", "127.0.0.1", "[::1]", "0.0.0.0"):
            return f"http://{self.app.lan}:{self.app.port}"
        return f"http://{host}"

    def limited(self, bucket: RateLimit) -> bool:
        """True, wenn die Anfrage abgelehnt wurde (die Antwort ist dann schon gesendet)."""
        if bucket.allow(self.client_ip()):
            return False
        self.close_connection = True
        self.send_json({"error": "Zu viele Anfragen – bitte kurz warten"}, 429)
        return True

    def read_json(self, limit: int) -> dict[str, Any]:
        """JSON-Objekt aus dem Rumpf der Anfrage. Alles andere ist eine ungültige Anfrage."""
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 <= n <= limit:
            raise DrawError("Anfrage zu groß")
        raw = self.rfile.read(n)
        self.close_connection = not self.keep       # Rumpf gelesen: Verbindung darf weiterleben
        data = json.loads(raw or b"{}")
        if not isinstance(data, dict):
            raise ValueError("JSON-Objekt erwartet")
        return data

    def check_admin(self, guard: str) -> None:
        """Verwaltung nur, wenn eingeschaltet und von diesem Rechner. Hinter einem Reverse Proxy kommt jede Anfrage
        von 127.0.0.1: dann zeigt X-Forwarded-For, dass sie von außen kam. Die API braucht zusätzlich den Schlüssel."""
        app = self.app
        local = self.client_address[0] in LOOPBACK and "X-Forwarded-For" not in self.headers
        if not app.admin or (not local and not app.admin_lan):
            raise HttpError(HTTPStatus.NOT_FOUND)
        if guard == "admin_api" and not secrets.compare_digest(self.headers.get("X-Admin-Key", ""), app.admin_key):
            raise PermissionError("Falscher oder fehlender Schlüssel")

    def dispatch(self, method: str) -> None:
        url = urlparse(self.path)
        parts = [p for p in url.path.split("/") if p]
        self.query = {k: v[0] for k, v in parse_qs(url.query).items()}
        found = router.match(method, "/" + "/".join(parts))
        if method == "POST":
            self.keep = not self.close_connection
            self.close_connection = True        # erst wieder offen, wenn der Rumpf gelesen ist (read_json)
        if not found:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        route, params = found
        try:
            if route.guard:
                self.check_admin(route.guard)
            if method == "POST":
                if route.limiter and self.limited(getattr(self, route.limiter)):
                    return
                self.body = self.read_json(route.limit)
            result = route.fn(self, **params)
            if result is not None:
                self.send_json(result)
        except HttpError as e:
            self.send_error(e.status)
        except DrawError as e:
            self.send_json({"error": str(e)}, 400)
        except PermissionError as e:
            self.send_json({"error": str(e)}, 403)
        except LookupError as e:
            self.send_json({"error": str(e)}, 404)
        except (ValueError, TypeError):
            self.send_json({"error": "Ungültige Anfrage"}, 400)

    def do_GET(self) -> None:
        self.dispatch("GET")

    def do_POST(self) -> None:
        self.dispatch("POST")

    # -- Antworten -------------------------------------------------------------
    def send_body(self, body: bytes, ctype: str, status: int = 200, cache: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=31536000, immutable" if cache else "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data: Any, status: int = 200, **dumps: Any) -> None:
        self.send_body(json.dumps(data, **dumps).encode(), "application/json; charset=utf-8", status)

    def send_static(self, rel: str, query: Mapping[str, object]) -> None:
        """Datei aus web/static. Mit ?v=… (Versionshash) unbegrenzt cachebar, sonst mit ETag prüfen lassen."""
        asset = assets.read(rel)
        if asset is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        body, ctype, etag = asset
        if self.headers.get("If-None-Match") == etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "public, max-age=31536000, immutable" if "v" in query else "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def stream(self, draw: dict[str, Any], token: str | None) -> None:
        """Server-Sent Events: erst der eigene Zustand, danach jeder neue, dazwischen ein Herzschlag."""
        if self.limited(self.streams):
            return
        c = Client(draw["code"], token, self.base_url())
        self.close_connection = True        # ein Stream hat kein Ende, an dem es weitergehen könnte
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        with self.app.lock:
            self.app.clients.add(c)
        self.app.push(c)
        if not self.app.is_scheduled(draw["code"]):     # z. B. nach einem Neustart mitten in einer Session
            self.app.schedule(draw["code"])
        try:
            self.wfile.write(b"retry: 1500\n\n")
            while True:
                try:
                    self.wfile.write(f"data: {c.q.get(timeout=15)}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with self.app.lock:
                self.app.clients.discard(c)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    # Standard sind 5 wartende Verbindungen: scannt ein ganzer Raum gleichzeitig den QR-Code, würden sie zurückgesetzt
    request_queue_size = 512

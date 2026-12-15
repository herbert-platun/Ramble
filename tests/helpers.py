"""Gemeinsame Hilfen: frische Datenbank, Ziehung beenden, „Keine Wetten mehr“ erzwingen."""
import os
import tempfile
import unittest

from auslosung.db import Database
from auslosung.game.draws import Draws


def temp_db() -> str:
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    return path


def fresh():
    """Frische Datenbank mit Draws; wird am Ende des Testmoduls geschlossen und gelöscht."""
    path = temp_db()
    db = Database(path)
    db.migrate()

    def cleanup():
        db.close()
        for suffix in ("", "-wal", "-shm"):
            if os.path.exists(path + suffix):
                os.remove(path + suffix)
    unittest.addModuleCleanup(cleanup)
    return Draws(db), db


def finish(db):
    db.execute("UPDATE picks SET ends_at = 0")
    db.execute("UPDATE rounds SET ends_at = 0")


def lock_now(s, db, d):
    """Die laufende Ziehung (bei Slots die aktuelle Runde) sofort ziehen."""
    db.execute("UPDATE picks SET locks_at = 0 WHERE locked = 0")
    db.execute("UPDATE rounds SET calls_at = 0, locks_at = 0 WHERE locked = 0")
    s.settle(d)
    return s.latest(d)


def open_round(db):
    """Bei Slots: die nächste Runde nimmt sofort Einsätze an."""
    db.execute("UPDATE rounds SET calls_at = 0 WHERE locked = 0")


def run_session(s, db, d):
    """Alle Runden einer Slots-Session durchziehen."""
    for _ in range(10):
        p = lock_now(s, db, d)
        if p["locked"]:
            return p
    raise AssertionError("Session endet nicht")


def serve(admin: bool = False, **app_kw):
    """Echter Server auf freiem Port, Ratenbegrenzung aus dem Weg. Gibt (Basis-URL, App, Stopp-Funktion) zurück."""
    import threading

    from auslosung.admin import Admin
    from auslosung.app import App
    from auslosung.handler import Handler, RateLimit, Server
    draws, db = fresh()
    app = App(draws, 0, "http://test", **app_kw)
    if admin:
        app.admin, app.admin_key = Admin(db, draws), "k"
    handler = type("TestHandler", (Handler.bound_to(app),), {
        "log_message": lambda *a: None,
        "writes": RateLimit(10_000, 10_000), "creates": RateLimit(10_000, 10_000), "streams": RateLimit(10_000, 10_000)})
    httpd = Server(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    def stop():
        httpd.shutdown()
        httpd.server_close()
        db.close()
    return f"http://127.0.0.1:{httpd.server_address[1]}", app, stop

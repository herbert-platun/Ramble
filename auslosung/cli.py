"""Kommandozeile: Server starten."""
from __future__ import annotations

import argparse
import secrets
from pathlib import Path

from .admin import Admin
from .app import App
from .backup import start_backups
from .db import Database
from .game.draws import Draws
from .handler import Handler, Server

DEFAULT_DB = Path.cwd() / "auslosung.db"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser(prog="auslosung", description="Auslosung – Las-Vegas-Auslosung mit Wetten")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--db", default=str(DEFAULT_DB), help="Datenbankdatei (Standard: auslosung.db im aktuellen Ordner)")
    ap.add_argument("--url", help="Adresse im QR-Code, z. B. https://los.example.org")
    ap.add_argument("--proxy", action="store_true",
                    help="läuft hinter einem Reverse Proxy (Caddy, nginx): Client-IP aus X-Forwarded-For")
    ap.add_argument("--backup-dir", help="Ordner für automatische Sicherungen der Datenbank")
    ap.add_argument("--backup-hours", type=float, default=24, help="Abstand der Sicherungen in Stunden (Standard 24)")
    ap.add_argument("--backup-keep", type=int, default=7, help="so viele Sicherungen behalten (Standard 7)")
    ap.add_argument("--admin", action="store_true", help="Verwaltung unter /admin einschalten")
    ap.add_argument("--admin-key", help="fester Schlüssel für die Verwaltung (sonst bei jedem Start neu)")
    ap.add_argument("--admin-lan", action="store_true", help="Verwaltung auch von anderen Geräten erreichbar")
    args = ap.parse_args(argv)
    args.admin = args.admin or bool(args.admin_key) or args.admin_lan      # Schlüssel oder LAN-Zugriff schalten sie ein
    return args


def build_app(args: argparse.Namespace) -> App:
    """Datenbank öffnen, migrieren, aufräumen und die Anwendung samt Verwaltung und Sicherungen zusammenbauen."""
    db = Database(args.db)
    db.migrate()
    draws = Draws(db)
    draws.purge_unsaved()
    app = App(draws, args.port, args.url, args.proxy)
    if args.admin:
        app.admin = Admin(db, draws)
        app.admin_key = args.admin_key or secrets.token_urlsafe(16)
        app.admin_lan = args.admin_lan
    if args.backup_dir:
        start_backups(db, args.backup_dir, args.backup_hours, args.backup_keep)
    return app


def banner(app: App, args: argparse.Namespace) -> str:
    text = (f"\n  ★ Auslosung läuft\n"
            f"    Auf diesem Rechner: http://localhost:{args.port}/\n"
            f"    Im WLAN:            {args.url or f'http://{app.lan}:{args.port}'}/\n")
    if app.admin:
        where = f"http://{app.lan}:{args.port}" if app.admin_lan else f"http://localhost:{args.port}"
        text += (f"\n  ⚙ Verwaltung:         {where}/admin#{app.admin_key}\n"
                 f"    {'auch von anderen Geräten erreichbar' if app.admin_lan else 'nur von diesem Rechner aus'}\n")
    return text


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    app = build_app(args)
    httpd = Server((args.host, args.port), Handler.bound_to(app))
    print(banner(app, args))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print()

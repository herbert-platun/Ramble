"""Regelmäßige, konsistente Sicherungen der laufenden Datenbank (VACUUM INTO, keine Sperre für Leser)."""
from __future__ import annotations

import threading
import time
from pathlib import Path

from .db import Database


def make_backup(db: Database, folder: str | Path, keep: int = 7) -> Path:
    """Schreibt auslosung-JJJJMMTT-HHMMSS-mmm.db in `folder` und behält nur die neuesten `keep` Dateien."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    t = time.time()
    while True:                                 # Millisekunden im Namen: Dateinamen sortieren zeitlich
        target = folder / (time.strftime("auslosung-%Y%m%d-%H%M%S", time.localtime(t)) + f"-{int(t * 1000) % 1000:03d}.db")
        if not target.exists():
            break
        t += 0.001
    with db._write_lock:
        db.conn.execute("VACUUM INTO ?", (str(target),))
    for old in sorted(folder.glob("auslosung-*.db"))[:-max(1, keep)]:
        old.unlink()
    return target


def start_backups(db: Database, folder: str | Path, every_hours: float = 24, keep: int = 7) -> threading.Thread:
    """Sichert sofort und danach alle `every_hours` Stunden im Hintergrund."""
    def loop():
        while True:
            try:
                make_backup(db, folder, keep)
            except Exception as e:                  # ein Fehler darf den Server nie stoppen
                print(f"! Sicherung fehlgeschlagen: {e}", flush=True)
            time.sleep(every_hours * 3600)
    t = threading.Thread(target=loop, daemon=True, name="backup")
    t.start()
    return t

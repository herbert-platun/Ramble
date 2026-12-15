"""Kleine SQLite-Schicht: eine Verbindung pro Thread, WAL, Migrationen in PRAGMA user_version.

Zeitstempel sind Unix-Millisekunden. Die erreichte Schemaversion steht in
PRAGMA user_version, es gibt keine Verwaltungstabelle. Die Migrationen liegen als
NNNN_name.sql in auslosung/migrations/; Nummern nie ändern, damit bestehende
Datenbanken älterer Fassungen nahtlos weitergeführt werden.
"""
from __future__ import annotations

import re
import sqlite3
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from . import resources


def load_migrations() -> list[tuple[int, str]]:
    """[(Nummer, SQL)] aus migrations/NNNN_name.sql, aufsteigend sortiert."""
    found = []
    for rel in resources.files("migrations"):
        m = re.match(r"(\d+)_.*\.sql$", rel.rsplit("/", 1)[-1])
        if m:
            found.append((int(m.group(1)), resources.text(rel)))
    return sorted(found)


MIGRATIONS = load_migrations()


def _dict_factory(cursor: sqlite3.Cursor, row: tuple) -> dict:
    return {col[0]: row[i] for i, col in enumerate(cursor.description)}


class Database:
    """Eine Verbindung pro Thread, WAL-Modus, Schreibzugriffe serialisiert."""

    def __init__(self, path: str | Path, migrations=None):
        self.path = str(path)
        self.migrations = MIGRATIONS if migrations is None else migrations
        self._local = threading.local()
        self._write_lock = threading.RLock()
        # Lesen läuft über Python-Zeilenfabrik und gibt den GIL bei jeder Zeile ab. Laufen mehrere
        # Threads gleichzeitig, wartet jede Zeile auf die anderen (Konvoi: bis 30-mal langsamer).
        # Eine kurze Lesesperre hält die Abfragen am Stück; SQLite selbst liest ohnehin in Mikrosekunden.
        self._read_lock = threading.RLock()

    @property
    def conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, timeout=10, isolation_level=None)
            conn.row_factory = _dict_factory
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
            self._local.conn = conn
        return conn

    # -- Wartung (greift auf die Verbindung zu, damit niemand `_write_lock` von außen anfassen muss) -----
    def file_size(self) -> int:
        return Path(self.path).stat().st_size

    def vacuum(self) -> tuple[int, int]:
        """Datei verkleinern. Gibt (Größe vorher, nachher) zurück."""
        before = self.file_size()
        with self._write_lock:
            self.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self.conn.execute("VACUUM")
        return before, self.file_size()

    def backup_to(self, target: str | Path) -> None:
        """Konsistente Kopie der laufenden Datenbank in eine neue Datei (Leser werden nicht gesperrt)."""
        with self._write_lock:
            self.conn.execute("VACUUM INTO ?", (str(target),))

    def backup_bytes(self) -> bytes:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "backup.db"
            self.backup_to(target)
            return target.read_bytes()

    def open_readonly(self, timeout: float = 3) -> sqlite3.Connection:
        """Eigene, nur lesende Verbindung (für freie SQL-Abfragen der Verwaltung)."""
        conn = sqlite3.connect(f"file:{Path(self.path).resolve()}?mode=ro", uri=True, timeout=timeout)
        conn.execute("PRAGMA query_only = ON")
        return conn

    def close(self) -> None:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            conn.close()
            self._local.conn = None

    def all(self, sql: str, *params: Any) -> list[dict]:
        with self._read_lock:
            return self.conn.execute(sql, params).fetchall()

    def one(self, sql: str, *params: Any) -> dict | None:
        with self._read_lock:
            return self.conn.execute(sql, params).fetchone()

    def get(self, sql: str, *params: Any) -> dict:
        """Wie one(), aber die Zeile muss es geben (sonst LookupError)."""
        row = self.one(sql, *params)
        if row is None:
            raise LookupError("Eintrag nicht gefunden")
        return row

    def value(self, sql: str, *params: Any) -> Any:
        with self._read_lock:
            row = self.conn.execute(sql, params).fetchone()
        return None if row is None else next(iter(row.values()))

    def execute(self, sql: str, *params: Any) -> sqlite3.Cursor:
        with self._write_lock:
            return self.conn.execute(sql, params)

    @contextmanager
    def transaction(self) -> Iterator["Tx"]:
        """BEGIN IMMEDIATE … COMMIT, bei Ausnahme ROLLBACK. Verschachtelbar."""
        with self._write_lock:
            depth = getattr(self._local, "depth", 0)
            conn = self.conn
            conn.execute("BEGIN IMMEDIATE" if depth == 0 else f"SAVEPOINT sp{depth}")
            self._local.depth = depth + 1
            try:
                yield Tx(conn)
            except BaseException:
                if depth == 0:
                    conn.execute("ROLLBACK")
                else:
                    conn.execute(f"ROLLBACK TO sp{depth}")
                    conn.execute(f"RELEASE sp{depth}")
                raise
            else:
                conn.execute("COMMIT" if depth == 0 else f"RELEASE sp{depth}")
            finally:
                self._local.depth = depth

    def migrate(self) -> list[int]:
        current = self.value("PRAGMA user_version") or 0
        applied = []
        for number, sql in self.migrations:
            if number <= current:
                continue
            with self._write_lock:
                # Fremdschlüssel aus, damit Tabellen umgebaut werden können, ohne dass
                # ON DELETE CASCADE beim Kopieren Zeilen mitnimmt; danach prüfen.
                self.conn.execute("PRAGMA foreign_keys = OFF")
                try:
                    self.conn.executescript(f"BEGIN;\n{sql}\nPRAGMA user_version = {number};\nCOMMIT;")
                    broken = self.conn.execute("PRAGMA foreign_key_check").fetchall()
                finally:
                    self.conn.execute("PRAGMA foreign_keys = ON")
                if broken:
                    raise RuntimeError(f"Migration {number}: Fremdschlüssel verletzt: {broken[:3]}")
            applied.append(number)
        return applied


class Tx:
    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn

    def execute(self, sql: str, *params: Any) -> sqlite3.Cursor:
        return self.conn.execute(sql, params)

    def insert(self, sql: str, *params: Any) -> int:
        rowid = self.conn.execute(sql, params).lastrowid
        assert rowid is not None
        return rowid

    def get(self, sql: str, *params: Any) -> dict:
        """Wie one(), aber die Zeile muss es geben (sonst LookupError)."""
        row = self.one(sql, *params)
        if row is None:
            raise LookupError("Eintrag nicht gefunden")
        return row

    def all(self, sql: str, *params: Any) -> list[dict]:
        return self.conn.execute(sql, params).fetchall()

    def one(self, sql: str, *params: Any) -> dict | None:
        return self.conn.execute(sql, params).fetchone()

    def value(self, sql: str, *params: Any) -> Any:
        row = self.conn.execute(sql, params).fetchone()
        return None if row is None else next(iter(row.values()))


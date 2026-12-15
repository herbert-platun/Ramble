"""Verwaltung (nur mit --admin): Datenbank-Manager unter /admin und /api/admin/…

Bewusst getrennt vom Spiel: eigene Klasse, eigenes HTML, CSS und JavaScript
(web/static/admin/). Die Routen stehen in routes.py; ohne --admin gibt es keine einzige davon.
Diese Klasse enthält nur die Logik und weiß nichts von HTTP.

  --admin            Verwaltung einschalten (nur von diesem Rechner aus)
  --admin-key KEY    fester Schlüssel; sonst wird bei jedem Start einer erzeugt
  --admin-lan        Verwaltung auch von anderen Geräten im Netz erreichbar

Die Seite bekommt den Schlüssel einmalig im URL-Fragment (/admin#SCHLÜSSEL) und
schickt ihn danach als Kopfzeile X-Admin-Key mit. SQL-Abfragen laufen über eine
eigene, nur lesende Verbindung.
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

from .db import MIGRATIONS, Database
from .game.draws import Draws
from .game.rules import DrawError, clean_name, now_ms


class Admin:
    READ_ONLY_START = ("select", "with", "pragma", "explain", "values")

    def __init__(self, db: Database, draws: Draws):
        self.db, self.draws = db, draws

    # -- Überblick ----------------------------------------------------------
    def overview(self) -> dict:
        path = Path(self.db.path)
        def size(p: Path) -> int:
            return p.stat().st_size if p.exists() else 0

        v = self.db.value
        return {
            "path": str(path.resolve()),
            "size": size(path), "wal": size(Path(str(path) + "-wal")),
            "version": v("PRAGMA user_version"), "latest": max(n for n, _ in MIGRATIONS),
            "sqlite": sqlite3.sqlite_version,
            "pages": v("PRAGMA page_count"), "free_pages": v("PRAGMA freelist_count"),
            "counts": {t: v(f"SELECT COUNT(*) FROM {t}") for t in ("draws", "entrants", "picks", "groups", "members")},
            "phones": v("SELECT COUNT(*) FROM entrants WHERE token IS NOT NULL"),
            "chips": v("SELECT COALESCE(SUM(chips), 0) + (SELECT COALESCE(SUM(stake), 0) FROM wagers)"
                       " FROM entrants WHERE token IS NOT NULL"),
            "staked": v("SELECT COALESCE(SUM(stake), 0) FROM wagers"),
            "first": v("SELECT MIN(created_at) FROM draws"),
            "last": v("SELECT MAX(t) FROM (SELECT MAX(created_at) t FROM draws UNION ALL SELECT MAX(ends_at) FROM picks)"),
        }

    def integrity(self) -> dict:
        return {"integrity": [r["integrity_check"] for r in self.db.all("PRAGMA integrity_check")],
                "foreign_keys": self.db.all("PRAGMA foreign_key_check")}

    def vacuum(self) -> dict:
        before, after = self.db.vacuum()
        return {"before": before, "after": after}

    def backup(self) -> bytes:
        """Konsistente Kopie der laufenden Datenbank."""
        return self.db.backup_bytes()

    # -- Tische -------------------------------------------------------------
    def list_draws(self, q: str = "") -> list[dict]:
        like = f"%{q.strip()}%"
        return self.db.all(
            "SELECT d.id, d.code, d.title, d.mode, d.created_at, g.name AS grp,"
            " (SELECT COUNT(*) FROM entrants e WHERE e.draw_id = d.id) AS entrants,"
            " (SELECT COUNT(*) FROM entrants e WHERE e.draw_id = d.id AND e.token IS NOT NULL) AS phones,"
            " (SELECT COUNT(*) FROM picks p WHERE p.draw_id = d.id) AS picks,"
            " MAX(d.created_at, COALESCE((SELECT MAX(ends_at) FROM picks p WHERE p.draw_id = d.id), 0)) AS active_at"
            " FROM draws d LEFT JOIN groups g ON g.id = d.group_id"
            " WHERE d.code LIKE ? OR d.title LIKE ? OR g.name LIKE ? ORDER BY active_at DESC LIMIT 500", like, like, like)

    def draw(self, code: str) -> dict:
        d = self.get(code)
        picks = []
        for p in self.db.all("SELECT * FROM picks WHERE draw_id = ? ORDER BY id DESC LIMIT 200", d["id"]):
            row = {k: p[k] for k in ("id", "mode", "winner", "started_at", "ends_at", "cleared", "locked")}
            if p["mode"] == "slots":
                rounds = self.db.all("SELECT payouts FROM rounds WHERE pick_id = ?", p["id"])
                bets = [b for r in rounds for b in json.loads(r["payouts"]).values()]
                row |= {"rounds": len(rounds), "bets": len(bets),
                        "staked": sum(sum(b["stakes"].values()) for b in bets), "paid": sum(b["win"] for b in bets)}
            else:
                pay = json.loads(p["payouts"] or "{}")
                row |= {"tips": len(json.loads(p["tips"] or "{}")), "hits": len(pay.get("hits", []))}
            picks.append(row)
        wagers: dict[int, int] = {}
        for w in self.db.all("SELECT w.* FROM wagers w JOIN entrants e ON e.id = w.entrant_id WHERE e.draw_id = ?",
                             d["id"]):
            wagers[w["entrant_id"]] = wagers.get(w["entrant_id"], 0) + w["stake"]
        group = d["group_id"] and self.db.one("SELECT id, name FROM groups WHERE id = ?", d["group_id"])
        return {"draw": {k: d[k] for k in ("code", "title", "mode", "rounds", "created_at", "host_key")}
                | {"group": group or None},
                "entrants": [e | {"staked": wagers.get(e["id"], 0)} for e in self.db.all(
                    "SELECT e.id, e.name, e.token IS NOT NULL AS phone, e.chips, e.tip_id, e.member_id IS NOT NULL"
                    " AS member, e.created_at FROM entrants e WHERE e.draw_id = ? ORDER BY e.id", d["id"])],
                "picks": picks}

    def groups(self) -> list[dict]:
        return self.draws.groups()

    def export(self, code: str) -> dict:
        d = self.get(code)
        def rows(table: str) -> list[dict]:
            return self.db.all(f"SELECT * FROM {table} WHERE draw_id = ? ORDER BY id", d["id"])

        entrants = [{k: v for k, v in e.items() if k != "token"} | {"phone": e["token"] is not None}
                    for e in rows("entrants")]
        picks = [p | {k: json.loads(p[k]) for k in ("layout", "tips", "payouts")} for p in rows("picks")]
        for p in picks:
            p["rounds"] = [r | {"result": json.loads(r["result"] or "null"), "payouts": json.loads(r["payouts"])}
                           for r in self.db.all("SELECT * FROM rounds WHERE pick_id = ? ORDER BY n", p["id"])]
        return {"exported_at": now_ms(), "draw": {k: v for k, v in d.items() if k != "host_key"},
                "entrants": entrants, "picks": picks}

    def rename(self, code: str, title: str) -> None:
        title = " ".join((title or "").split())[:60]
        if not title:
            raise DrawError("Die Frage darf nicht leer sein")
        self.db.execute("UPDATE draws SET title = ? WHERE id = ?", title, self.get(code)["id"])

    def set_chips(self, code: str, entrant_id, chips) -> None:
        d = self.get(code)
        self.draws.ensure_idle(d)
        chips = int(chips)
        if not 0 <= chips <= 10_000_000:
            raise DrawError("Chips zwischen 0 und 10 Millionen")
        self.db.execute("UPDATE entrants SET chips = ? WHERE id = ? AND draw_id = ?", chips, int(entrant_id), d["id"])

    def rename_entrant(self, code: str, entrant_id, name: str) -> None:
        d = self.get(code)
        name = clean_name(name)
        if self.db.value("SELECT 1 FROM entrants WHERE draw_id = ? AND name = ? COLLATE NOCASE AND id != ?",
                         d["id"], name, int(entrant_id)):
            raise DrawError(f"„{name}“ gibt es an diesem Tisch schon")
        self.db.execute("UPDATE entrants SET name = ? WHERE id = ? AND draw_id = ?", name, int(entrant_id), d["id"])

    def delete_draw(self, code: str) -> None:
        d = self.get(code)
        self.draws.ensure_idle(d)
        self.db.execute("DELETE FROM draws WHERE id = ?", d["id"])     # Namen und Ziehungen fallen mit

    def purge(self, days) -> int:
        """Tische löschen, an denen seit `days` Tagen nichts passiert ist."""
        days = int(days)
        if days < 1:
            raise DrawError("Mindestens einen Tag")
        cutoff = now_ms() - days * 86_400_000
        old = [r["code"] for r in self.list_draws() if r["active_at"] < cutoff]
        for code in old:
            self.delete_draw(code)
        return len(old)

    def query(self, sql: str, limit: int = 500) -> dict:
        """Nur lesende Abfrage über eine eigene Verbindung, höchstens 3 Sekunden."""
        sql = (sql or "").strip().rstrip(";").strip()
        first = sql.split(None, 1)[0].lower() if sql else ""
        if first not in self.READ_ONLY_START:
            raise DrawError("Nur lesende Abfragen: SELECT, WITH, PRAGMA, EXPLAIN")
        conn = self.db.open_readonly(timeout=3)
        try:
            deadline = time.monotonic() + 3
            conn.set_progress_handler(lambda: time.monotonic() > deadline, 10_000)
            t0 = time.perf_counter()
            try:
                cur = conn.execute(sql)
            except (sqlite3.Error, sqlite3.Warning) as e:     # Warning: mehrere Anweisungen (bis 3.11)
                raise DrawError(f"SQL: {e}") from None
            cols = [c[0] for c in cur.description or []]
            rows = cur.fetchmany(limit + 1)
            return {"columns": cols, "rows": [list(r) for r in rows[:limit]], "truncated": len(rows) > limit,
                    "ms": round((time.perf_counter() - t0) * 1000, 1)}
        finally:
            conn.close()

    def get(self, code: str) -> dict:
        d = self.draws.get(code)
        if not d:
            raise LookupError("Diesen Tisch gibt es nicht")
        return d

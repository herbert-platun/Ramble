"""Alles, was man mit einem Tisch tun kann. Die Klasse prüft die Eingaben und hält die Transaktionen;
die Regeln selbst stehen in groups.py (Gruppen), bets.py (Tipps und Einsätze) und picking.py (Ziehung)."""
from __future__ import annotations

import secrets
from typing import Any

from ..db import Database, Tx
from . import bets, groups, picking, queries, slots
from .rules import CODE_ALPHABET, MODES, START_CHIPS, DrawError, clean_name, now_ms

UNSAVED_TTL = 12 * 3600 * 1000   # so lange bleibt ein ungespeicherter Tisch ohne Aktivität
MAX_ENTRANTS = 200


class Draws:
    def __init__(self, db: Database):
        self.db = db

    # -- Tisch --------------------------------------------------------------
    def create(self, title: str, group_id: Any = None) -> dict:
        title = " ".join(str(title or "").split())[:60] or "Wer wird gezogen?"
        self.purge_unsaved()
        t = now_ms()
        with self.db.transaction() as tx:
            group = tx.one("SELECT * FROM groups WHERE id = ?", int(group_id)) if group_id else None
            if group_id and not group:
                raise DrawError("Diese Gruppe gibt es nicht mehr")
            draw_id = tx.insert("INSERT INTO draws(code, title, host_key, created_at, group_id) VALUES (?,?,?,?,?)",
                                self._free_code(tx), title, secrets.token_urlsafe(18), t, group and group["id"])
            if group:
                groups.seat_group(tx, group, draw_id, t)
                queries.store_skins(tx, draw_id)
            return self._reload(tx, draw_id)

    @staticmethod
    def _free_code(tx: Tx) -> str:
        while True:
            code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(4))
            if not tx.value("SELECT 1 FROM draws WHERE code = ?", code):
                return code

    @staticmethod
    def _reload(tx: Tx, draw_id: int) -> dict:
        """Aktueller Stand des Tischs: der übergebene kann schon veraltet sein."""
        return tx.get("SELECT * FROM draws WHERE id = ?", draw_id)

    def get(self, code: str) -> dict | None:
        return self.db.one("SELECT * FROM draws WHERE code = ?", (code or "").upper())

    def fetch(self, code: str) -> dict:
        """Wie get(), aber der Tisch muss existieren (sonst LookupError)."""
        draw = self.get(code)
        if draw is None:
            raise LookupError("Diesen Tisch gibt es nicht")
        return draw

    def recent(self) -> list[dict]:
        """Gespeicherte Tische für die Startseite. Ungespeicherte tauchen dort nicht auf."""
        return self.db.all("SELECT d.code, d.title, d.created_at, d.mode, g.name AS grp,"
                           " (SELECT COUNT(*) FROM entrants e WHERE e.draw_id = d.id) AS entrants"
                           " FROM draws d LEFT JOIN groups g ON g.id = d.group_id WHERE d.saved = 1"
                           " ORDER BY d.id DESC LIMIT 12")

    def set_saved(self, draw: dict, saved: bool) -> None:
        self.db.execute("UPDATE draws SET saved = ? WHERE id = ?", int(saved), draw["id"])

    def purge_unsaved(self, idle_ms: int = UNSAVED_TTL) -> int:
        """Ungespeicherte Tische löschen, an denen seit `idle_ms` nichts passiert ist."""
        cutoff = now_ms() - idle_ms
        return self.db.execute(
            "DELETE FROM draws WHERE saved = 0 AND created_at < ? AND NOT EXISTS"
            " (SELECT 1 FROM picks p WHERE p.draw_id = draws.id AND p.ends_at >= ?)"
            " AND NOT EXISTS (SELECT 1 FROM entrants e WHERE e.draw_id = draws.id AND e.created_at >= ?)",
            cutoff, cutoff, cutoff).rowcount

    def set_mode(self, draw: dict, mode: str) -> None:
        if mode not in MODES:
            raise DrawError("Unbekannte Art der Ziehung")
        self.ensure_idle(draw)
        with self.db.transaction() as tx:
            if mode == "slots":        # Einsätze gibt es nur bei Slots, Tipps nur sonst
                tx.execute("UPDATE entrants SET tip_id = NULL WHERE draw_id = ?", draw["id"])
            else:
                bets.refund_wagers(tx, draw["id"])
            tx.execute("UPDATE draws SET mode = ? WHERE id = ?", mode, draw["id"])

    def set_rounds(self, draw: dict, rounds: Any) -> None:
        rounds = int(rounds)
        if rounds not in slots.SESSION_ROUNDS:
            raise DrawError("1, 3, 5 oder 7 Runden")
        self.ensure_idle(draw)
        self.db.execute("UPDATE draws SET rounds = ? WHERE id = ?", rounds, draw["id"])

    def reset(self, draw: dict) -> None:
        """Alle Gezogenen kommen zurück in den Topf."""
        self.ensure_idle(draw)
        self.db.execute("UPDATE picks SET cleared = 1 WHERE draw_id = ?", draw["id"])

    def reset_bank(self, draw: dict) -> None:
        """Neues Spiel: alle Konten zurück auf Start, Tipps und Einsätze weg."""
        self.ensure_idle(draw)
        with self.db.transaction() as tx:
            bets.clear_wagers(tx, draw["id"])
            tx.execute("UPDATE entrants SET chips = ?, stake = 0, tip_id = NULL, streak = 0 WHERE draw_id = ?",
                       START_CHIPS, draw["id"])

    def ensure_idle(self, draw: dict) -> None:
        end = self.db.value("SELECT MAX(ends_at) FROM picks WHERE draw_id = ?", draw["id"])
        if end and end > now_ms():
            raise DrawError("Bitte warten, bis die Ziehung vorbei ist")

    # -- Gruppen ------------------------------------------------------------
    def groups(self) -> list[dict]:
        return groups.list_groups(self.db)

    def group_of(self, draw: dict) -> dict | None:
        """Die Gruppe des Tischs als {id, name}."""
        return self.db.one("SELECT id, name FROM groups WHERE id = ?", draw["group_id"]) if draw["group_id"] else None

    def save_group(self, draw: dict, name: str) -> dict:
        name = groups.clean_group(name)
        with self.db.transaction() as tx:
            return groups.save_group(tx, self._reload(tx, draw["id"]), name)

    def delete_group(self, group_id: Any) -> None:
        """Gruppe weg; Tische und ihre Namen bleiben, nur die Verbindung fällt."""
        if not self.db.execute("DELETE FROM groups WHERE id = ?", int(group_id)).rowcount:
            raise DrawError("Diese Gruppe gibt es nicht mehr")

    # -- Teilnehmer ---------------------------------------------------------
    def join(self, draw: dict, name: str, by_host: bool = False) -> dict:
        """Neuer Name. Vom Handy mit einem Namen, den der Host schon eingetragen hat
        (oder der aus der Gruppe kommt): Das Handy übernimmt diesen Eintrag."""
        name = clean_name(name)
        with self.db.transaction() as tx:
            same = tx.one("SELECT * FROM entrants WHERE draw_id = ? AND name = ? COLLATE NOCASE", draw["id"], name)
            if same and (by_host or same["token"]):
                raise DrawError(f"„{same['name']}“ ist schon {'mit einem Handy dabei' if same['token'] else 'im Topf'}")
            if same:
                tx.execute("UPDATE entrants SET token = ? WHERE id = ?", secrets.token_urlsafe(24), same["id"])
                return tx.get("SELECT * FROM entrants WHERE id = ?", same["id"]) | {"claimed": True}
            if tx.value("SELECT COUNT(*) FROM entrants WHERE draw_id = ?", draw["id"]) >= MAX_ENTRANTS:
                raise DrawError("Der Topf ist voll")
            member_id = tx.value("SELECT m.id FROM members m JOIN draws d ON d.group_id = m.group_id"
                                 " WHERE d.id = ? AND m.name = ? COLLATE NOCASE", draw["id"], name)
            entrant_id = tx.insert(
                "INSERT INTO entrants(draw_id, name, token, created_at, chips, member_id) VALUES (?,?,?,?,?,?)",
                draw["id"], name, None if by_host else secrets.token_urlsafe(24), now_ms(), START_CHIPS, member_id)
            queries.store_skins(tx, draw["id"])
            return tx.get("SELECT * FROM entrants WHERE id = ?", entrant_id)

    def by_token(self, draw: dict, token: str | None) -> dict | None:
        if not token:
            return None
        return self.db.one("SELECT * FROM entrants WHERE token = ? AND draw_id = ?", token, draw["id"])

    def remove(self, draw: dict, entrant_id: Any) -> None:
        self.ensure_idle(draw)
        entrant_id = int(entrant_id)
        with self.db.transaction() as tx:
            queries.store_skins(tx, draw["id"])      # alle anderen behalten ihr Symbol
            bets.refund_wagers_on(tx, draw["id"], entrant_id)
            tx.execute("DELETE FROM entrants WHERE id = ? AND draw_id = ?", entrant_id, draw["id"])

    def entrants(self, draw: dict) -> list[dict]:
        return queries.entrants_of(self.db, draw["id"])

    def picked_ids(self, draw: dict) -> set[int]:
        return queries.picked_ids(self.db, draw["id"])

    def skins(self, draw: dict, entrants: list[dict] | None = None) -> dict[int, list]:
        """Bild und Farbe für jeden Namen am Tisch, stabil über Ziehungen hinweg."""
        return slots.assign_skins(entrants if entrants is not None else self.entrants(draw))

    # -- Tipps und Einsätze -------------------------------------------------
    def tip(self, draw: dict, me: dict, entrant_id: Any) -> dict:
        """Glücksrad und Plinko: kostenloser Tipp. Richtig getippt bringt TIP_BONUS Chips."""
        on = None if entrant_id is None else int(entrant_id)
        with self.db.transaction() as tx:
            return bets.place_tip(tx, self._reload(tx, draw["id"]), me["id"], on)

    def wager(self, draw: dict, me: dict, stakes: dict | None) -> dict:
        """Slots: setzt alle eigenen Einsätze der nächsten Runde auf einmal ({name_id: chips})."""
        parsed = bets.parse_stakes(stakes)
        with self.db.transaction() as tx:
            return bets.place_wagers(tx, self._reload(tx, draw["id"]), me["id"], parsed)

    def wagers(self, draw: dict) -> dict[int, dict[int, int]]:
        """Offene Slot-Einsätze {wetter_id: {name_id: chips}}."""
        return queries.open_wagers(self.db, draw["id"])

    # -- Ziehen -------------------------------------------------------------
    def pick(self, draw: dict) -> dict:
        """Startet eine Ziehung. Ohne Handys wird sofort gezogen, sonst laufen erst die letzten Einsätze."""
        with self.db.transaction() as tx:
            pick_id = picking.start(tx, self._reload(tx, draw["id"]))
        self.settle(draw)
        return self.db.get("SELECT * FROM picks WHERE id = ?", pick_id)

    def settle(self, draw: dict) -> bool:
        """Fällige Ziehung oder Runde ziehen und abrechnen. Gibt zurück, ob etwas gezogen wurde."""
        if not picking.is_due(self.db, draw["id"]):
            return False
        with self.db.transaction() as tx:
            return picking.settle(tx, draw["id"])

    def latest(self, draw: dict) -> dict | None:
        return picking.load_latest(self.db, draw["id"])

    def winners(self, draw: dict) -> list[dict]:
        return self.db.all("SELECT id, mode, winner, winner_id, ends_at FROM picks WHERE draw_id = ?"
                           " AND cleared = 0 AND locked = 1 ORDER BY id", draw["id"])

    def wakeups(self, draw: dict) -> list[int]:
        """Kommende Zeitpunkte, zu denen sich der Zustand ändert."""
        return picking.wakeups(self.db, draw["id"])

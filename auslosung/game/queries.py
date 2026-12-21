"""Abfragen, die mehrere Teile des Spiels brauchen. `q` ist die Datenbank selbst oder eine laufende Transaktion."""
from __future__ import annotations

from ..db import Reader, Tx
from . import slots


def entrants_of(q: Reader, draw_id: int) -> list[dict]:
    """Alle Einträge am Tisch. Gruppenmitglieder tragen ihr Symbol über Tische hinweg, sonst gilt das am Eintrag."""
    return q.all("SELECT e.id, e.name, e.token IS NOT NULL AS phone, e.tip_id, e.chips, e.member_id,"
                 " COALESCE(m.symbol, e.symbol) AS symbol, COALESCE(m.accent, e.accent) AS accent,"
                 " e.symbol AS own_symbol"
                 " FROM entrants e LEFT JOIN members m ON m.id = e.member_id"
                 " WHERE e.draw_id = ? ORDER BY e.id", draw_id)


def picked_ids(q: Reader, draw_id: int) -> set[int]:
    """Wer schon gezogen ist und bis „Alle zurück in den Topf“ draußen bleibt."""
    return {r["winner_id"] for r in q.all("SELECT winner_id FROM picks WHERE draw_id = ? AND cleared = 0"
                                          " AND locked = 1 AND winner_id IS NOT NULL", draw_id)}


def open_wagers(q: Reader, draw_id: int) -> dict[int, dict[int, int]]:
    """Offene Slot-Einsätze {wetter_id: {name_id: chips}}."""
    out: dict[int, dict[int, int]] = {}
    for w in q.all("SELECT w.* FROM wagers w JOIN entrants e ON e.id = w.entrant_id WHERE e.draw_id = ?", draw_id):
        out.setdefault(w["entrant_id"], {})[w["on_id"]] = w["stake"]
    return out


def latest_pick(q: Reader, draw_id: int) -> dict | None:
    """Die jüngste Ziehung, wie sie in der Datenbank steht (JSON-Spalten noch als Text)."""
    return q.one("SELECT * FROM picks WHERE draw_id = ? ORDER BY id DESC LIMIT 1", draw_id)


def latest_round(q: Reader, pick_id: int) -> dict | None:
    """Slots: die jüngste Runde einer Session."""
    return q.one("SELECT * FROM rounds WHERE pick_id = ? ORDER BY n DESC LIMIT 1", pick_id)


def store_skins(tx: Tx, draw_id: int) -> None:
    """Bild und Farbe für jeden Eintrag festhalten, der noch keine hat. Bestehende bleiben."""
    entrants = entrants_of(tx, draw_id)
    skins = slots.assign_skins(entrants)
    for e in entrants:
        if not e["own_symbol"]:
            tx.execute("UPDATE entrants SET symbol = ?, accent = ? WHERE id = ?", *skins[e["id"]], e["id"])

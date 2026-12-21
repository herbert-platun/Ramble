"""Tipps (Glücksrad, Plinko: kostenlos, richtig getippt gibt Chips) und Einsätze (Slots: Chips auf Namen)."""
from __future__ import annotations

import json

from ..db import Tx
from . import slots
from .queries import latest_pick, latest_round, open_wagers, picked_ids
from .rules import TIP_BONUS, DrawError, now_ms


# -- Annehmen -----------------------------------------------------------------
def betting_pool(tx: Tx, draw_id: int) -> set[int]:
    """Namen, auf die man gerade tippen oder setzen darf. Wirft, wenn nichts mehr geht."""
    t = now_ms()
    pick = latest_pick(tx, draw_id)
    if pick and pick["ends_at"] > t:
        if not _accepts_bets(tx, pick, t):
            raise DrawError("Nichts geht mehr")
        return set(json.loads(pick["layout"])["slots"])
    return {r["id"] for r in tx.all("SELECT id FROM entrants WHERE draw_id = ?", draw_id)} - picked_ids(tx, draw_id)


def _accepts_bets(tx: Tx, pick: dict, t: int) -> bool:
    """Nimmt die laufende Ziehung noch Wetten an? Bei Slots gilt das Fenster der jüngsten Runde."""
    if pick["mode"] != "slots":
        return not pick["locked"] and t < pick["locks_at"]
    r = latest_round(tx, pick["id"])
    return r is not None and not r["locked"] and r["calls_at"] <= t < r["locks_at"]


def place_tip(tx: Tx, draw: dict, bettor_id: int, on: int | None) -> dict:
    """Tipp setzen, ändern oder mit None zurücknehmen."""
    if draw["mode"] == "slots":
        raise DrawError("Bei Slots wird mit Chips gesetzt")
    pool = betting_pool(tx, draw["id"])
    if on is not None and on not in pool:
        raise DrawError("Dieser Name ist nicht mehr im Topf")
    tx.execute("UPDATE entrants SET tip_id = ? WHERE id = ?", on, bettor_id)
    return {"on": on}


def parse_stakes(raw: object) -> dict[int, int]:
    """Einsätze aus einer Anfrage ({name_id: chips}); Nullen und Negatives fallen weg."""
    try:
        if not isinstance(raw or {}, dict):
            raise TypeError
        return {int(k): int(v) for k, v in (raw or {}).items() if int(v) > 0}     # type: ignore[attr-defined]
    except (TypeError, ValueError):
        raise DrawError("Ungültiger Einsatz") from None


def place_wagers(tx: Tx, draw: dict, bettor_id: int, stakes: dict[int, int]) -> dict:
    """Ersetzt alle offenen Einsätze eines Spielers."""
    if draw["mode"] != "slots":
        raise DrawError("Einsätze gibt es nur bei Slots")
    if set(stakes) - betting_pool(tx, draw["id"]):
        raise DrawError("Dieser Name ist nicht mehr im Topf")
    held = tx.value("SELECT COALESCE(SUM(stake), 0) FROM wagers WHERE entrant_id = ?", bettor_id)
    left = tx.value("SELECT chips FROM entrants WHERE id = ?", bettor_id) + held - sum(stakes.values())
    if left < 0:
        raise DrawError("So viele Chips hast du nicht")
    tx.execute("DELETE FROM wagers WHERE entrant_id = ?", bettor_id)
    for on, stake in stakes.items():
        tx.execute("INSERT INTO wagers(entrant_id, on_id, stake) VALUES (?,?,?)", bettor_id, on, stake)
    tx.execute("UPDATE entrants SET chips = ? WHERE id = ?", left, bettor_id)
    return {"chips": left, "wagers": {str(k): v for k, v in stakes.items()}}


# -- Zurückgeben und auszahlen ------------------------------------------------
def add_chips(tx: Tx, entrant_id: int, chips: int) -> None:
    tx.execute("UPDATE entrants SET chips = chips + ? WHERE id = ?", chips, entrant_id)


def clear_wagers(tx: Tx, draw_id: int) -> None:
    """Offene Einsätze löschen, ohne sie zurückzugeben."""
    tx.execute("DELETE FROM wagers WHERE entrant_id IN (SELECT id FROM entrants WHERE draw_id = ?)", draw_id)


def refund_wagers(tx: Tx, draw_id: int) -> None:
    """Alle offenen Einsätze am Tisch zurückgeben."""
    for bettor, stakes in open_wagers(tx, draw_id).items():
        add_chips(tx, bettor, sum(stakes.values()))
    clear_wagers(tx, draw_id)


def refund_wagers_on(tx: Tx, draw_id: int, entrant_id: int) -> None:
    """Einsätze anderer auf diesen Namen zurückgeben (die Zeilen löscht die Datenbank mit dem Namen)."""
    for bettor, stakes in open_wagers(tx, draw_id).items():
        if entrant_id in stakes:
            add_chips(tx, bettor, stakes[entrant_id])


def pay_tips(tx: Tx, draw_id: int, winner_id: int) -> tuple[dict[int, int], dict]:
    """Richtige Tipps belohnen, alle Tipps löschen. Gibt ({wetter_id: name_id}, Auszahlung) zurück."""
    tips = {e["id"]: e["tip_id"]
            for e in tx.all("SELECT id, tip_id FROM entrants WHERE draw_id = ? AND tip_id IS NOT NULL", draw_id)}
    hits = [bettor for bettor, on in tips.items() if on == winner_id]
    for bettor in hits:
        add_chips(tx, bettor, TIP_BONUS)
    tx.execute("UPDATE entrants SET tip_id = NULL WHERE draw_id = ?", draw_id)
    return tips, {"hits": hits, "bonus": TIP_BONUS}


def pay_round(tx: Tx, draw_id: int, result: dict, q: float) -> dict[int, dict]:
    """Zahlt alle offenen Einsätze einer gedrehten Runde aus. {wetter_id: {stakes, wins, win}}

    Nur der reguläre Spin zahlt. Nachdrehen bei Gleichstand entscheidet allein über die Punkte,
    sonst brächte eine Wette in der letzten Runde mehr als RTP (bis über 120 %).
    """
    payouts = {}
    for bettor, stakes in open_wagers(tx, draw_id).items():
        wins = [slots.spin_payout(stakes, s, q) if k == 0 else 0 for k, s in enumerate(result["spins"])]
        add_chips(tx, bettor, sum(wins))
        payouts[bettor] = {"stakes": stakes, "wins": wins, "win": sum(wins)}
    clear_wagers(tx, draw_id)
    return payouts

"""Ablauf einer Ziehung (Zeiten in Server-Millisekunden):

  start()     Host drückt „Ziehen“. Topf wird eingefroren, Name steht noch NICHT fest.
  locks_at    „Nichts geht mehr“: settle() zieht mit `secrets` (jeder im Topf hat
              dieselbe Chance, Tipps und Einsätze ändern daran nichts) und rechnet ab.
  started_at  Animation beginnt und landet dort, wo der Server entschieden hat.
  ends_at     Ergebnis.
Weil erst bei locks_at gezogen wird, steht der Name vorher nirgends im Netzwerkverkehr.

Slots laufen als Session aus mehreren Runden (Tabelle rounds). Jede Runde hat ihr
eigenes Fenster für Einsätze (calls_at … locks_at) und wird erst bei ihrem locks_at
gedreht. Gezogen ist am Ende, wer über alle Runden die meisten Punkte hat.
"""
from __future__ import annotations

import json
import secrets
from typing import Any

from ..db import Reader, Tx
from . import bets, slots
from .plinko import plinko_duration, plinko_path, plinko_shape
from .queries import entrants_of, latest_pick, latest_round, picked_ids
from .rules import CALLS, DURATION, LOCK, SLOT_BREAK, SLOT_CALLS, DrawError, now_ms

FAR = 6 * 3600 * 1000       # vorläufiges Ende einer Slot-Session, bis die letzte Runde feststeht


# -- Starten ------------------------------------------------------------------
def start(tx: Tx, draw: dict) -> int:
    """Topf einfrieren und die letzten Einsätze laufen lassen. Gibt die ID der Ziehung zurück."""
    t = now_ms()
    last = latest_pick(tx, draw["id"])
    if last and last["ends_at"] > t:
        raise DrawError("Es wird gerade gezogen")
    picked = picked_ids(tx, draw["id"])
    everyone = entrants_of(tx, draw["id"])
    pool = [e for e in everyone if e["id"] not in picked]
    if len(pool) < 2:
        raise DrawError("Für eine Ziehung braucht es mindestens zwei Namen im Topf")
    mode = draw["mode"]
    calls = 0
    if any(e["phone"] for e in everyone):       # ohne Handys wartet niemand auf Einsätze
        calls = SLOT_CALLS if mode == "slots" else CALLS
    locks_at = t + calls
    started_at = locks_at + LOCK
    # Ein Feld pro Name, in Eintragsreihenfolge
    layout: dict[str, Any] = {"slots": [e["id"] for e in pool], "names": {e["id"]: e["name"] for e in pool}}
    if mode == "slots":
        layout |= _slots_layout(tx, draw, everyone, pool, calls)
        ends_at = t + FAR
    elif mode == "plinko":
        per, rows = plinko_shape(len(pool))
        layout |= {"per": per, "rows": rows}
        ends_at = started_at + plinko_duration(rows)
    else:
        ends_at = started_at + DURATION[mode]
    pick_id = tx.insert("INSERT INTO picks(draw_id, mode, winner_id, winner, slot, layout, tips, started_at,"
                        " ends_at, locks_at, locked) VALUES (?,?,NULL,'',0,?,'{}',?,?,?,0)",
                        draw["id"], mode, json.dumps(layout), started_at, ends_at, locks_at)
    if mode == "slots":
        _open_round(tx, pick_id, 1, t, locks_at)
    return pick_id


def _slots_layout(tx: Tx, draw: dict, everyone: list[dict], pool: list[dict], calls: int) -> dict:
    if len(pool) > slots.MAX_NAMES:
        raise DrawError(f"Slots gehen mit höchstens {slots.MAX_NAMES} Namen")
    skins = slots.assign_skins(everyone)
    for e in everyone:          # Gruppenmitglieder behalten ihr Bild für das nächste Mal
        if e["member_id"]:
            tx.execute("UPDATE members SET symbol = ?, accent = ? WHERE id = ? AND symbol IS NULL",
                       *skins[e["id"]], e["member_id"])
    return {"skins": {e["id"]: skins[e["id"]] for e in pool}, "rounds": draw["rounds"],
            "calls": calls, "q": slots.quote(len(pool))}


def _open_round(tx: Tx, pick_id: int, n: int, calls_at: int, locks_at: int) -> None:
    """Runde n anlegen. Ihr Ende steht erst nach dem Drehen fest, bis dahin gilt ihr Start."""
    started_at = locks_at + LOCK
    tx.execute("INSERT INTO rounds(pick_id, n, calls_at, locks_at, started_at, ends_at) VALUES (?,?,?,?,?,?)",
               pick_id, n, calls_at, locks_at, started_at, started_at)


# -- Ziehen und abrechnen -----------------------------------------------------
def is_due(q: Reader, draw_id: int) -> bool:
    """Nur lesen (keine Schreibsperre): ist überhaupt etwas zu ziehen? settle() läuft bei jedem Abruf
    und jedem Broadcast; ohne diese Vorprüfung würde jeder davon die Schreibsperre anfassen."""
    p = _unsettled(q, draw_id)
    if not p:
        return False
    if p["mode"] != "slots":
        return p["locks_at"] <= now_ms()
    r = latest_round(q, p["id"])
    return r is None or (not r["locked"] and r["locks_at"] <= now_ms())


def _unsettled(q: Reader, draw_id: int) -> dict | None:
    return q.one("SELECT * FROM picks WHERE draw_id = ? AND locked = 0 ORDER BY id DESC LIMIT 1", draw_id)


def settle(tx: Tx, draw_id: int) -> bool:
    """„Nichts geht mehr“: ziehen und abrechnen, sobald locks_at erreicht ist. Idempotent."""
    p = _unsettled(tx, draw_id)
    if not p:
        return False
    if p["mode"] == "slots":
        return _settle_rounds(tx, p)
    if p["locks_at"] > now_ms():
        return False
    layout = json.loads(p["layout"])
    pool = layout["slots"]
    winner_id = secrets.choice(pool)
    slot = pool.index(winner_id)
    if p["mode"] == "plinko":
        column = slot * layout["per"] + secrets.randbelow(layout["per"])
        layout |= plinko_path(len(pool) * layout["per"], column, layout["rows"])
    tips, payouts = bets.pay_tips(tx, draw_id, winner_id)
    tx.execute("UPDATE picks SET layout = ?, tips = ? WHERE id = ?", json.dumps(layout), json.dumps(tips), p["id"])
    _set_winner(tx, p, layout, winner_id, p["ends_at"], payouts)
    return True


def _set_winner(tx: Tx, p: dict, layout: dict, winner_id: int, ends_at: int, payouts: dict) -> None:
    tx.execute("UPDATE picks SET winner_id = ?, winner = ?, slot = ?, ends_at = ?, payouts = ?, locked = 1 WHERE id = ?",
               winner_id, layout["names"][str(winner_id)], layout["slots"].index(winner_id), ends_at,
               json.dumps(payouts), p["id"])


def _settle_rounds(tx: Tx, p: dict) -> bool:
    """Dreht alle Runden, deren locks_at erreicht ist, und legt jeweils die nächste an."""
    layout = json.loads(p["layout"])
    rng = secrets.SystemRandom()
    done = False
    while True:
        r = latest_round(tx, p["id"])
        if r is None or r["locked"] or r["locks_at"] > now_ms():
            return done
        done = True
        results = [json.loads(x["result"])
                   for x in tx.all("SELECT result FROM rounds WHERE pick_id = ? AND locked = 1 ORDER BY n", p["id"])]
        final = r["n"] >= layout["rounds"]
        result = slots.play_round(rng, layout["slots"], session_points(results), final=final)
        ends_at = r["started_at"] + slots.timeline(result, final)
        payouts = bets.pay_round(tx, p["draw_id"], result, layout["q"])
        tx.execute("UPDATE rounds SET locked = 1, result = ?, payouts = ?, ends_at = ? WHERE id = ?",
                   json.dumps(result), json.dumps(payouts), ends_at, r["id"])
        if final:
            books = [json.loads(x["payouts"]) for x in tx.all("SELECT payouts FROM rounds WHERE pick_id = ?", p["id"])]
            _set_winner(tx, p, layout, result["leader"], ends_at,
                        {"totals": session_points([*results, result])} | session_balance(books))
            return True
        pause = SLOT_BREAK if layout["calls"] else 0      # ohne Handys geht es gleich weiter
        _open_round(tx, p["id"], r["n"] + 1, ends_at, ends_at + pause)


def session_points(results: list[dict]) -> dict[int, int]:
    """Punkte je Name über alle gedrehten Runden einer Session."""
    out: dict[int, int] = {}
    for res in results:
        for i, v in res["pts"].items():
            out[int(i)] = out.get(int(i), 0) + v
    return out


def session_balance(books: list[dict]) -> dict:
    """Chip-Bilanz einer Session je Wetter aus den Auszahlungen aller Runden.

    {"net": {id: gewonnen − gesetzt}, "staked": {id: gesetzt}, "won": {id: gewonnen}}
    """
    staked: dict[int, int] = {}
    won: dict[int, int] = {}
    for book in books:
        for b, x in book.items():
            b = int(b)
            staked[b] = staked.get(b, 0) + sum(x["stakes"].values())
            won[b] = won.get(b, 0) + x["win"]
    return {"net": {b: won[b] - staked[b] for b in staked}, "staked": staked, "won": won}


# -- Lesen --------------------------------------------------------------------
def load_latest(q: Reader, draw_id: int) -> dict | None:
    """Die jüngste Ziehung mit entpackten JSON-Spalten, bei Slots samt Runden."""
    p = latest_pick(q, draw_id)
    if not p:
        return None
    p |= {"layout": json.loads(p["layout"]), "tips": json.loads(p["tips"]), "payouts": json.loads(p["payouts"] or "{}")}
    if p["mode"] == "slots":
        p["rounds"] = [r | {"result": json.loads(r["result"] or "null"), "payouts": json.loads(r["payouts"] or "{}")}
                       for r in q.all("SELECT * FROM rounds WHERE pick_id = ? ORDER BY n", p["id"])]
    return p


def wakeups(q: Reader, draw_id: int) -> list[int]:
    """Kommende Zeitpunkte, zu denen sich der Zustand ändert (für den Zeitplan des Servers)."""
    t = now_ms()
    p = latest_pick(q, draw_id)
    if not p:
        return []
    times = [p["ends_at"]] + ([] if p["locked"] else [p["locks_at"]])
    if p["mode"] == "slots":
        for r in q.all("SELECT * FROM rounds WHERE pick_id = ?", p["id"]):
            times += [r["calls_at"], r["ends_at"]] + ([] if r["locked"] else [r["locks_at"]])
        times = [x for x in times if x - t < FAR // 2]      # das vorläufige Ende der Session zählt nicht
    return sorted(x for x in times if x > t)

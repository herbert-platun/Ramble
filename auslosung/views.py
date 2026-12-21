"""Was die Geräte sehen: aus den Daten eines Tischs wird der Zustand, der als JSON an alle geht.

Zwei Dinge bleiben hier verborgen, bis sie dran sind: der Name, solange nicht gezogen ist, und die
Abrechnung, solange die Animation noch läuft (Konten zeigen bis dahin den Stand davor).
"""
from __future__ import annotations

from .game import slots
from .game.draws import Draws
from .game.rules import START_CHIPS, TIP_BONUS


def table_view(d: Draws, draw: dict, online: int, t: int) -> dict:
    """Vollständiger Zustand eines Tischs zum Zeitpunkt t (Server-Millisekunden)."""
    entrants = d.entrants(draw)
    wagers = d.wagers(draw)
    pick = d.latest(draw)
    show_balances_before_result(pick, entrants, wagers, t)
    backing = backing_of(entrants, wagers)
    skins = d.skins(draw, entrants)
    picked = d.picked_ids(draw)
    return {
        "now": t,
        "draw": {k: draw[k] for k in ("code", "title", "mode", "rounds")}
                | {"group": d.group_of(draw), "saved": bool(draw["saved"])},
        "entrants": [entrant_view(e, skins[e["id"]], wagers.get(e["id"], {}), backing.get(e["id"], (0, 0)))
                     for e in entrants],
        "picked": sorted(picked),
        "pick": pick_view(pick) if pick else None,
        "winners": d.winners(draw),
        "online": online,
        "rules": rules_view(draw, pick, [e["id"] for e in entrants if e["id"] not in picked], t),
    }


def show_balances_before_result(pick: dict | None, entrants: list[dict], wagers: dict, t: int) -> None:
    """Abgerechnet, aber noch nicht zu sehen: Konten und Einsätze so zeigen wie davor (ändert die Listen)."""
    if not pick:
        return
    by_id = {e["id"]: e for e in entrants}
    if pick["mode"] == "slots":
        for r in pick["rounds"]:
            if r["locked"] and t < r["ends_at"]:
                for bettor, x in r["payouts"].items():
                    if e := by_id.get(int(bettor)):
                        e["chips"] -= x["win"]
                        wagers[e["id"]] = {int(k): v for k, v in x["stakes"].items()}
    elif pick["locked"] and t < pick["ends_at"]:
        hits = pick["payouts"].get("hits", [])
        for bettor, on in pick["tips"].items():
            if e := by_id.get(int(bettor)):
                e["tip_id"] = on
                if int(bettor) in hits:
                    e["chips"] -= pick["payouts"]["bonus"]


def backing_of(entrants: list[dict], wagers: dict[int, dict[int, int]]) -> dict[int, tuple[int, int]]:
    """Je Name: (Anzahl Unterstützer, gesetzte Chips) aus Tipps und Einsätzen."""
    count: dict[int, int] = {}
    chips: dict[int, int] = {}
    for e in entrants:
        if e["tip_id"]:
            count[e["tip_id"]] = count.get(e["tip_id"], 0) + 1
    for stakes in wagers.values():
        for on, stake in stakes.items():
            count[on] = count.get(on, 0) + 1
            chips[on] = chips.get(on, 0) + stake
    return {on: (n, chips.get(on, 0)) for on, n in count.items()}


def entrant_view(e: dict, skin: list, wagers: dict[int, int], backing: tuple[int, int]) -> dict:
    return {"id": e["id"], "name": e["name"], "phone": bool(e["phone"]), "chips": e["chips"],
            "skin": skin, "member": bool(e["member_id"]), "on": e["tip_id"],
            "wagers": {str(k): v for k, v in wagers.items()},
            "backers": backing[0], "backed": backing[1]}


def rules_view(draw: dict, pick: dict | None, pool: list[int], t: int) -> dict:
    rules: dict = {"start": START_CHIPS, "tip": TIP_BONUS}
    if draw["mode"] == "slots" and len(pool) >= 2:
        names = len(pool)
        if pick and pick["mode"] == "slots" and t < pick["ends_at"]:
            names = len(pick["layout"]["slots"])
        rules["pay"] = slots.paytable(min(names, slots.MAX_NAMES))
    return rules


def pick_view(pick: dict) -> dict:
    keep = ["id", "mode", "locked", "locks_at", "started_at", "ends_at"]
    layout = pick["layout"]
    if pick["locked"]:
        keep += ["winner_id", "winner", "slot"]
    else:     # Weg der Plinko-Kugel gibt es erst nach dem Ziehen
        layout = {k: layout[k] for k in ("slots", "names", "per", "rows", "skins", "rounds", "q") if k in layout}
    out = {k: pick[k] for k in keep} | {"layout": layout}
    if pick["locked"]:
        out["payouts"] = pick["payouts"]
        if pick["mode"] != "slots":
            out["tips"] = pick["tips"]
    if pick["mode"] == "slots":
        out["rounds"] = [{k: r[k] for k in ("n", "calls_at", "locks_at", "started_at", "ends_at", "locked")}
                         | ({"result": r["result"], "payouts": r["payouts"]} if r["locked"] else {})
                         for r in pick["rounds"]]
    return out

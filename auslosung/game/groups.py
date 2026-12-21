"""Gruppen: Namen, die sich ein Tisch für das nächste Mal merkt, samt Bild und Farbe je Mitglied."""
from __future__ import annotations

from ..db import Reader, Tx
from . import slots
from .queries import entrants_of
from .rules import START_CHIPS, DrawError, now_ms


def clean_group(name: str) -> str:
    name = " ".join(str(name or "").split())[:40]
    if len(name) < 2:
        raise DrawError("Die Gruppe braucht einen Namen")
    return name


def list_groups(q: Reader) -> list[dict]:
    """Alle Gruppen mit ihren Mitgliedernamen, zuletzt benutzte zuerst."""
    names: dict[int, list[str]] = {}
    for m in q.all("SELECT group_id, name FROM members ORDER BY id"):
        names.setdefault(m["group_id"], []).append(m["name"])
    return [g | {"members": names.get(g["id"], [])}
            for g in q.all("SELECT id, name, used_at FROM groups ORDER BY used_at DESC, id DESC")]


def seat_group(tx: Tx, group: dict, draw_id: int, t: int) -> None:
    """Alle Mitglieder an einen neuen Tisch setzen (ohne Handy, das kommt mit dem Eintragen)."""
    for m in tx.all("SELECT * FROM members WHERE group_id = ? ORDER BY id", group["id"]):
        tx.execute("INSERT INTO entrants(draw_id, name, token, created_at, chips, member_id)"
                   " VALUES (?,?,NULL,?,?,?)", draw_id, m["name"], t, START_CHIPS, m["id"])
    tx.execute("UPDATE groups SET used_at = ? WHERE id = ?", t, group["id"])


def save_group(tx: Tx, draw: dict, name: str) -> dict:
    """Namen dieses Tischs als Gruppe speichern. Gleicher Gruppenname: wird überschrieben."""
    t = now_ms()
    entrants = entrants_of(tx, draw["id"])
    if not entrants:
        raise DrawError("Erst Namen eintragen, dann speichern")
    gid = _find_or_create(tx, draw["group_id"], name, t)
    members = _store_members(tx, gid, entrants, t)
    tx.execute("UPDATE draws SET group_id = ? WHERE id = ?", gid, draw["id"])
    return {"id": gid, "name": name, "members": members}


def _find_or_create(tx: Tx, own_id: int | None, name: str, t: int) -> int:
    """Gruppe dieses Namens, sonst die des Tischs (wird umbenannt), sonst eine neue."""
    group = tx.one("SELECT id FROM groups WHERE name = ? COLLATE NOCASE", name)
    if not group and own_id:
        group = tx.one("SELECT id FROM groups WHERE id = ?", own_id)
    if not group:
        return tx.insert("INSERT INTO groups(name, created_at, used_at) VALUES (?,?,?)", name, t, t)
    tx.execute("UPDATE groups SET name = ?, used_at = ? WHERE id = ?", name, t, group["id"])
    return group["id"]


def _store_members(tx: Tx, gid: int, entrants: list[dict], t: int) -> int:
    """Mitglieder an die Einträge angleichen: bekannte anpassen, neue anlegen, fehlende löschen."""
    members = {m["id"]: m for m in tx.all("SELECT * FROM members WHERE group_id = ?", gid)}
    by_name = {m["name"].casefold(): m for m in members.values()}
    skins = slots.assign_skins(entrants)
    keep: set[int] = set()
    for e in entrants:
        known = members.get(e["member_id"]) or by_name.get(e["name"].casefold())
        symbol, accent = skins[e["id"]]
        if known and known["id"] not in keep:
            mid = known["id"]
            tx.execute("UPDATE members SET name = ?, symbol = ?, accent = ? WHERE id = ?", e["name"], symbol, accent, mid)
        else:
            tx.execute("DELETE FROM members WHERE group_id = ? AND name = ? COLLATE NOCASE", gid, e["name"])
            mid = tx.insert("INSERT INTO members(group_id, name, symbol, accent, created_at) VALUES (?,?,?,?,?)",
                            gid, e["name"], symbol, accent, t)
        keep.add(mid)
        tx.execute("UPDATE entrants SET member_id = ? WHERE id = ?", mid, e["id"])
    for mid in set(members) - keep:
        tx.execute("DELETE FROM members WHERE id = ?", mid)
    return len(keep)

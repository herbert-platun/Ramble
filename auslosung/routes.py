"""Alle Routen der Anwendung: Seiten, Spiel-API, Verwaltung. Die Funktionen bekommen den Handler `h`
(h.app, h.query, h.body) und die Pfadplatzhalter. Ein Rückgabewert (dict/list) wird als JSON gesendet,
`None` heißt: die Funktion hat selbst geantwortet."""
from __future__ import annotations

import secrets
from collections.abc import Callable
from functools import partial
from typing import TYPE_CHECKING, Any

from .admin import Admin
from .routing import Router
from .web import pages

if TYPE_CHECKING:
    from .handler import Handler

router = Router()
HTML = "text/html; charset=utf-8"
Draw = dict[str, Any]


# -- Seiten und Statisches ----------------------------------------------------
@router.get("/")
def lobby(h: Handler) -> None:
    h.send_body(pages.page("lobby"), HTML)


@router.get("/{kind:host|t}/{code}")
def table_page(h: Handler, kind: str, code: str) -> None:
    h.app.draws.fetch(code)
    h.send_body(pages.page("host" if kind == "host" else "play"), HTML)


@router.get("/static/admin/{rest:path}", guard="admin_page")
def admin_static(h: Handler, rest: str) -> None:
    h.send_static(f"admin/{rest}", h.query)


@router.get("/static/{rest:path}")
def static_file(h: Handler, rest: str) -> None:
    h.send_static(rest, h.query)


@router.get("/favicon.ico")
def favicon(h: Handler) -> None:
    h.send_static("favicon.svg", {"v": 1})


# -- Spiel-API: lesen ---------------------------------------------------------
@router.get("/api/draws")
def recent(h: Handler) -> dict:
    return {"draws": h.app.draws.recent(), "groups": h.app.draws.groups()}


@router.get("/api/d/{code}/state")
def state(h: Handler, code: str) -> dict:
    draw = h.app.draws.fetch(code)
    return h.app.personal(h.app.public(draw), draw, h.query.get("token"), h.base_url())


@router.get("/api/d/{code}/events")
def events(h: Handler, code: str) -> None:
    h.stream(h.app.draws.fetch(code), h.query.get("token"))


# -- Spiel-API: schreiben -----------------------------------------------------
@router.post("/api/draws", limiter="creates")
def create_draw(h: Handler) -> dict:
    d = h.app.draws.create(h.body.get("title", ""), h.body.get("group_id"))
    return {"code": d["code"], "host_key": d["host_key"]}


@router.post("/api/groups/delete")
def delete_group(h: Handler) -> dict:
    h.app.draws.delete_group(h.body.get("id"))
    return {"ok": True}


def player(h: Handler, draw: Draw) -> Draw:
    me = h.app.draws.by_token(draw, h.body.get("token"))
    if not me:
        raise PermissionError("Unbekannt – bitte neu eintragen")
    return me


@router.post("/api/d/{code}/join")
def join(h: Handler, code: str) -> dict:
    draw = h.app.draws.fetch(code)
    e = h.app.draws.join(draw, h.body.get("name", ""))
    h.app.notify(code)
    return {"token": e["token"], "claimed": bool(e.get("claimed"))}


@router.post("/api/d/{code}/tip")
def tip(h: Handler, code: str) -> dict:
    draw = h.app.draws.fetch(code)
    result = h.app.draws.tip(draw, player(h, draw), h.body.get("entrant_id"))
    h.app.notify(code)
    return result


@router.post("/api/d/{code}/wager")
def wager(h: Handler, code: str) -> dict:
    draw = h.app.draws.fetch(code)
    result = h.app.draws.wager(draw, player(h, draw), h.body.get("wagers"))
    h.app.notify(code)
    return result


# Aktionen des Hosts: Name → Funktion(app, tisch, rumpf). Nur "group" gibt etwas zurück.
HostAction = Callable[[Any, Draw, dict], Any]


def _add(app, draw, body):
    app.draws.join(draw, body.get("name", ""), by_host=True)


def _pick(app, draw, body):
    app.draws.pick(draw)
    app.schedule(draw["code"])


HOST_ACTIONS: dict[str, HostAction] = {
    "add": _add,
    "remove": lambda app, draw, body: app.draws.remove(draw, body.get("entrant_id")),
    "mode": lambda app, draw, body: app.draws.set_mode(draw, body.get("mode", "")),
    "rounds": lambda app, draw, body: app.draws.set_rounds(draw, body.get("rounds")),
    "pick": _pick,
    "group": lambda app, draw, body: app.draws.save_group(draw, body.get("name", "")),
    "save": lambda app, draw, body: app.draws.set_saved(draw, bool(body.get("saved", True))),
    "reset": lambda app, draw, body: app.draws.reset(draw),
    "bank": lambda app, draw, body: app.draws.reset_bank(draw),
}


@router.post("/api/d/{code}/{action}")
def host_action(h: Handler, code: str, action: str) -> dict:
    draw = h.app.draws.fetch(code)
    if not secrets.compare_digest(str(h.body.get("host_key") or ""), draw["host_key"]):
        raise PermissionError("Nur der Host darf das")
    if action not in HOST_ACTIONS:
        raise LookupError("Unbekannte Aktion")
    result = HOST_ACTIONS[action](h.app, draw, h.body)
    h.app.notify(code)
    return result or {"ok": True}


# -- Verwaltung (nur mit --admin, nur lokal, API zusätzlich mit Schlüssel) --------
admin_post = partial(router.post, guard="admin_api", limit=100_000, limiter=None)


def admin(h: Handler) -> Admin:
    assert h.app.admin is not None          # check_admin() hat das schon sichergestellt
    return h.app.admin


@router.get("/admin", guard="admin_page")
def admin_page(h: Handler) -> None:
    h.send_body(pages.admin_page(), HTML)


@router.get("/api/admin/overview", guard="admin_api")
def admin_overview(h: Handler) -> dict:
    return admin(h).overview()


@router.get("/api/admin/draws", guard="admin_api")
def admin_draws(h: Handler) -> dict:
    return {"draws": admin(h).list_draws(h.query.get("q", ""))}


@router.get("/api/admin/draw/{code}", guard="admin_api")
def admin_draw(h: Handler, code: str) -> dict:
    return admin(h).draw(code)


@router.get("/api/admin/draw/{code}/export", guard="admin_api")
def admin_export(h: Handler, code: str) -> None:
    h.send_json(admin(h).export(code), indent=1, ensure_ascii=False)


@router.get("/api/admin/groups", guard="admin_api")
def admin_groups(h: Handler) -> dict:
    return {"groups": admin(h).groups()}


@router.get("/api/admin/backup", guard="admin_api")
def admin_backup(h: Handler) -> None:
    h.send_body(admin(h).backup(), "application/vnd.sqlite3")


@admin_post("/api/admin/integrity")
def admin_integrity(h: Handler) -> dict:
    return admin(h).integrity()


@admin_post("/api/admin/vacuum")
def admin_vacuum(h: Handler) -> dict:
    return admin(h).vacuum()


@admin_post("/api/admin/purge")
def admin_purge(h: Handler) -> dict:
    return {"deleted": admin(h).purge(h.body.get("days", 0))}


@admin_post("/api/admin/group/delete")
def admin_delete_group(h: Handler) -> dict:
    h.app.draws.delete_group(h.body.get("id"))
    return {"ok": True}


@admin_post("/api/admin/sql")
def admin_sql(h: Handler) -> dict:
    return admin(h).query(h.body.get("sql", ""))


# Aktionen an einem Tisch: Name → Funktion(verwaltung, tisch, rumpf)
AdminAction = Callable[[Admin, Draw, dict], Any]

ADMIN_ACTIONS: dict[str, AdminAction] = {
    "rename": lambda a, draw, body: a.rename(draw["code"], body.get("title", "")),
    "mode": lambda a, draw, body: a.draws.set_mode(draw, body.get("mode", "")),
    "rounds": lambda a, draw, body: a.draws.set_rounds(draw, body.get("rounds")),
    "bank": lambda a, draw, body: a.draws.reset_bank(draw),
    "pot": lambda a, draw, body: a.draws.reset(draw),
    "chips": lambda a, draw, body: a.set_chips(draw["code"], body.get("entrant_id"), body.get("chips")),
    "entrant": lambda a, draw, body: a.rename_entrant(draw["code"], body.get("entrant_id"), body.get("name", "")),
    "kick": lambda a, draw, body: a.draws.remove(draw, body.get("entrant_id")),
    "delete": lambda a, draw, body: a.delete_draw(draw["code"]),
}


@admin_post("/api/admin/draw/{code}/{action}")
def admin_draw_action(h: Handler, code: str, action: str) -> dict:
    draw = h.app.draws.fetch(code)
    if action not in ADMIN_ACTIONS:
        raise LookupError("Unbekannte Aktion")
    ADMIN_ACTIONS[action](admin(h), draw, h.body)
    h.app.notify(code)                      # offene Bildschirme sofort aktualisieren
    return {"ok": True}

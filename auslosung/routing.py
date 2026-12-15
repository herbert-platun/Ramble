"""Kleiner Router: (Methode, Pfadmuster) → Funktion.

Muster: feste Pfade wie "/api/draws" und Platzhalter in Klammern. "{code}" passt auf ein Pfadstück,
"{rest:path}" auf den ganzen Rest und "{kind:host|t}" auf einen eigenen regulären Ausdruck.
Die erste passende Route gilt, also spezielle Pfade vor allgemeinen eintragen.
"""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

PLACEHOLDER = re.compile(r"\{(\w+)(?::([^}]+))?\}")


def compile_pattern(pattern: str) -> re.Pattern[str]:
    def group(m: re.Match[str]) -> str:
        name, rx = m.group(1), m.group(2)
        rx = ".+" if rx == "path" else rx or "[^/]+"
        return f"(?P<{name}>{rx})"
    return re.compile(PLACEHOLDER.sub(group, pattern))


@dataclass(frozen=True)
class Route:
    method: str
    pattern: re.Pattern[str]
    fn: Callable[..., Any]
    guard: str | None = None        # "admin_page" oder "admin_api": nur mit eingeschalteter, lokaler Verwaltung
    limit: int = 10_000             # größter erlaubter Anfragerumpf in Bytes (nur POST)
    limiter: str | None = "writes"  # Name der Ratenbegrenzung am Handler (nur POST); None = unbegrenzt


class Router:
    def __init__(self) -> None:
        self.routes: list[Route] = []

    def add(self, method: str, pattern: str, **options: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        def register(fn: Callable[..., Any]) -> Callable[..., Any]:
            self.routes.append(Route(method, compile_pattern(pattern), fn, **options))
            return fn
        return register

    def get(self, pattern: str, **options: Any):
        return self.add("GET", pattern, **options)

    def post(self, pattern: str, **options: Any):
        return self.add("POST", pattern, **options)

    def match(self, method: str, path: str) -> tuple[Route, dict[str, str]] | None:
        for route in self.routes:
            if route.method == method and (m := route.pattern.fullmatch(path)):
                return route, m.groupdict()
        return None

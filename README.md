# Ramble · Auslosung

> Frühe Alpha. Dinge ändern sich, Datenbanken bleiben aber lesbar (Migrationen).

Zufallsziehung im Casino-Stil: Alle scannen den QR-Code am großen Bildschirm, tragen sich ein,
und dann wird gezogen: per **Glücksrad**, **Plinko** oder **Slots**. Python 3.10+, keine Abhängigkeiten.

![Slots am großen Bildschirm: Gewinn-Spin, links der Topf, rechts Stand, Einsätze und Bestenliste](docs/bilder/slots.webp)

<table>
  <tr>
    <td width="66%">
      <img src="docs/bilder/gluecksrad.webp" alt="Glücksrad mit Tipps vom Handy"><br>
      <img src="docs/bilder/plinko.webp" alt="Plinko: die Kugel fällt in ein Namensfach">
    </td>
    <td width="34%"><img src="docs/bilder/handy.webp" alt="Handy: Chips auf Symbole setzen"></td>
  </tr>
</table>

## Starten

```sh
python3 auslosung.py                   # gebündelte Einzeldatei (aus den Builds / Releases)
python3 -m auslosung                   # aus dem Quellcode
```

Optionen: `--port 8000`, `--db auslosung.db`, `--url https://…` (Adresse im QR-Code),
`--admin` (Verwaltung unter `/admin`, Schlüssel steht in der Konsole).

Auf der Startseite erscheinen nur Tische, die am großen Bildschirm gespeichert wurden.
Ungespeicherte Tische werden nach 12 Stunden ohne Aktivität gelöscht.

## Im Internet betreiben

nginx, Apache, systemd, Docker/Caddy und HTTPS: siehe [deploy/README.md](deploy/README.md). Kurz:
`RAMBLE_DOMAIN=los.example.org docker compose -f deploy/docker-compose.yml up -d --build`

## Entwickeln

```sh
python3 -m unittest          # Tests
node --test tests/js/*.test.js   # JavaScript-Tests
ruff check . && mypy         # Stil und Typen (pip install ruff mypy)
python3 tools/bundle.py      # baut dist/auslosung.py
BASE=http://127.0.0.1:8770 node tests/e2e/flow.js   # Browser-Test (Playwright), Server dazu starten
python3 tools/loadtest.py    # Lasttest mit echten Event-Streams (Server mit --proxy starten)
```

Wo was steht:

| Ort | Aufgabe |
| --- | --- |
| `game/draws.py` | alles, was man mit einem Tisch tun kann: prüft Eingaben, hält die Transaktionen |
| `game/picking.py`, `bets.py`, `groups.py`, `queries.py` | Ablauf der Ziehung, Tipps und Einsätze, Gruppen, gemeinsame Abfragen |
| `game/slots.py`, `plinko.py`, `rules.py` | reine Regeln ohne Datenbank |
| `views.py`, `app.py` | was die Geräte sehen; Versand und Zeitplan |
| `routes.py`, `routing.py`, `handler.py` | Routentabelle, Router, HTTP-Mechanik |
| `web/static/js/pages` | Seiten: `host.js` und `play.js` halten Zustand und Phasen, `*-view.js` sind reine Ansichten ohne DOM |
| `web/static/js/stages` | Bühnen für Glücksrad, Plinko und Slots |
| `migrations` | Schema (`NNNN_name.sql`, Nummern nie ändern) |

Die Pfade gelten ab `auslosung/`. Das Frontend besteht aus ES-Modulen ohne Build-Schritt.

## Lizenz

GPL-3.0, siehe [LICENSE](LICENSE). Schriften: SIL OFL 1.1. qrcode.js: MIT.

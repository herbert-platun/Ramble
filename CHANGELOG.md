# Änderungen

Format nach [Keep a Changelog](https://keepachangelog.com/de/), Versionen nach [SemVer](https://semver.org/lang/de/).

## [Unveröffentlicht]

### Geändert
- **Release-Workflow:** Ein Release lässt sich jetzt ohne eigenen Rechner in GitHub auslösen (Actions → Build → Run workflow,
  Tag eintragen). Der Workflow prüft, dass der Tag zur Version passt, legt Tag und Vorabversion an oder hängt die Datei an ein
  bestehendes Release. Ein Fehler bei Python 3.13 bricht 3.10 nicht mehr ab.

## [0.1.0a4] – 2026-12-15

### Hinzugefügt
- **Betrieb im Internet:** Schalter `--proxy` für den Betrieb hinter einem Reverse Proxy (Client-IP aus `X-Forwarded-For`).
- **Deployment-Dateien** in `deploy/`: `nginx.conf`, `apache.conf`, `ramble.service` (systemd, gehärtet), `install.sh`,
  `Dockerfile`, `docker-compose.yml` und `Caddyfile`. Getestet mit nginx 1.24 und Apache 2.4, Anleitung in `deploy/README.md`.
- **Automatische Sicherungen** der Datenbank (`--backup-dir`, `--backup-hours`, `--backup-keep`) mit Rotation.
- **Ratenbegrenzung je IP** für Tische anlegen, Aktionen und Live-Verbindungen. Die Grenzen für Mitspieler sind weit gefasst,
  weil sich ein Raum oft eine öffentliche IP teilt.
- **Sicherheitsheader:** `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.
- **Browser-Test** `tests/e2e/flow.js` (Playwright): Lobby, Host-Bildschirm, mehrere Handys, Glücksrad, Plinko und Slots.
- **Lasttest** `tools/loadtest.py` mit echten Event-Stream-Verbindungen.

### Geändert
- Live-Zustand wird zusammengefasst versendet: 100 gleichzeitige Tipps brauchen statt rund 4 Sekunden etwa 0,1 Sekunden.
- Ein neu verbundenes Gerät bekommt nur seinen eigenen Zustand statt eines Versands an alle.
- Der Host-Schlüssel wird zeitkonstant verglichen.

### Behoben
- **Verwaltung hinter Reverse Proxy:** Wegen `127.0.0.1` als Absender galt jede Anfrage von außen als lokal. Anfragen mit
  `X-Forwarded-For` gelten jetzt nie als lokal.
- **Veralteter Zustand auf den Handys:** Bei mehreren gleichzeitigen Aktionen konnte ein älterer Stand den neueren überholen.
  Lesen und Senden eines Zustands laufen jetzt am Stück.
- **Langsame Geräte:** Bei voller Warteschlange fiel der neueste Zustand weg statt des ältesten.
- **Datenbank unter Last:** Parallele Zustandsabfragen brachen auf etwa ein Dreißigstel ein (GIL-Konvoi durch die Zeilenfabrik).
  Eine kurze Lesesperre behebt das, etwa 20-fache Leistung bei 16 Threads. `settle()` öffnet außerdem keine Schreibtransaktion
  mehr, wenn nichts fällig ist.
- **Verbindungsabbrüche beim gleichzeitigen QR-Scan:** Die Warteschlange des Servers fasste nur 5 Verbindungen, jetzt 512.

## [0.1.0a3]
Frühe Alpha, siehe Git-Verlauf.

[Unveröffentlicht]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a4...HEAD
[0.1.0a4]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a3...v0.1.0a4
[0.1.0a3]: https://github.com/herbert-platun/Ramble/releases/tag/v0.1.0a3

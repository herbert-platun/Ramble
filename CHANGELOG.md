# Änderungen

Format nach [Keep a Changelog](https://keepachangelog.com/de/), Versionen nach [SemVer](https://semver.org/lang/de/).

## [Unveröffentlicht]

## [0.1.0a6] – 2026-12-21

### Geändert
- **`Draws` zerlegt:** Die Klasse prüft nur noch Eingaben und hält die Transaktionen. Ablauf der Ziehung (`picking.py`), Tipps und
  Einsätze (`bets.py`), Gruppen (`groups.py`) und gemeinsame Abfragen (`queries.py`) sind eigene Module.
- **Sicht und Versand getrennt:** `views.py` baut den Zustand für die Geräte, `app.py` kümmert sich nur noch um Verbindungen und Zeitplan.
- **Weniger Doppeltes im Server:** `Database` und `Tx` teilen sich ihre Lesemethoden (`Reader`), Tische werden überall über
  `Draws.fetch` geholt, Antworten mit Rumpf laufen über `send_body`.
- **Großer Bildschirm und Handy:** Aus `host.js` sind Bedienung, Listen, Ergebnis-Show, Automaten-Effekte und QR-Code ausgezogen
  (`host-*.js`), aus `play.js` Gewinnleiste und Versand (`play-gain.js`, `play-sender.js`).
- **Slot-Bühne:** Das große `switch` ist eine Methode je Ereignis; Ereignisliste, Füllstreifen und Karten stehen als reine Funktionen
  in `stages/slot-view.js`. Die Verwaltung nutzt die Helfer aus `core.js` statt eigener Kopien.

### Behoben
- **Gruppendialog:** Die Eingabetaste speichert jetzt, statt abzubrechen. Esc speichert nach einem früheren Speichern nicht mehr
  versehentlich noch einmal.
- **DOM-Schnappschüsse (`tests/e2e/snapshot.js`):** Die Spieluhr blieb durch Neuverbinden fast stehen, dadurch kamen Spins
  nie bis zum Ende. Zeitpunkte und Zeitlimit sind jetzt einstellbar (`STEPS`, `LIMIT`).

## [0.1.0a5] – 2026-12-15

### Geändert
- **Release-Workflow:** Ein Release lässt sich jetzt ohne eigenen Rechner in GitHub auslösen (Actions → Build → Run workflow,
  Tag eintragen). Der Workflow prüft, dass der Tag zur Version passt, legt Tag und Vorabversion an oder hängt die Datei an ein
  bestehendes Release. Ein Fehler bei Python 3.13 bricht 3.10 nicht mehr ab.
- **Routen als Tabelle:** Die langen If-Ketten in `do_GET`, `do_POST`, `action` und `admin_route` (zusammen über 100 Zweige)
  sind einer Routentabelle gewichen (`routing.py`, `routes.py`). Host- und Verwaltungsaktionen sind Tabellen kleiner Funktionen,
  Fehler werden an einer Stelle in Statuscodes übersetzt. `handler.py` enthält nur noch die HTTP-Mechanik.
- **`App.public` zerlegt:** Komplexität von 35 auf 10. Die Ausgabe ist für alle Spielzustände unverändert.
- **Ein Hintergrund-Thread statt eines Timer-Threads pro Meldung** für Versand und Zeitplan. Weniger Threads und
  SQLite-Verbindungen unter Last. SQLite-Verbindungen der Anfrage-Threads werden beim Ende der Verbindung geschlossen.
- **Datenbank:** `Database` bietet `vacuum()`, `backup_to()`, `backup_bytes()`, `open_readonly()` und `get()`. Niemand greift
  mehr von außen auf `_write_lock` oder `conn` zu.
- **`cli.py`:** In `parse_args`, `build_app`, `banner` und `main` getrennt. `Handler.bound_to(app)` ersetzt das Setzen eines
  Klassenattributs.
- **Frontend:** Der Zwischenspeicher `el._h` an DOM-Elementen ist durch `setHtml()` und `changed()` in `core.js` ersetzt
  (WeakMap statt Eigenschaften an Elementen). Reine Darstellungslogik von Host- und Handy-Seite steht in `pages/host-view.js`
  und `pages/play-view.js` (Zustand rein, Text oder HTML raus, kein DOM). `fmt` liegt in `core.js` und ist ohne Browser importierbar.
- **Host- und Handy-Seite weiter zerlegt:** Der Phasenwechsel (`enterPhase`, vorher eine Kette aus If/Else mit über 60 Zeilen)
  ist eine Tabelle kleiner Funktionen je Phase, die Effekte des Automaten (`slotEvent`) sind ebenfalls eine Tabelle, `loop`
  trennt Phasenwechsel und Sekundenzähler. Banner, Karten, Wettschein, Pause, Stempel und Ergebniszeilen sind reine Funktionen in
  `host-view.js` und `play-view.js`.
- **Ton und Effekte:** Gemeinsame Helfer (`mtof`, `rnd`, seeded) stehen in `audio-util.js` statt dreimal. Der Puls der Knöpfe
  (`--pulse`, `--swing`) liegt in `beat.js` und startet von Host- und Handy-Seite, nicht mehr als Nebenwirkung beim Import von
  `audio.js`; `_hit` und `groove` sind Teil der Klasse statt nachträglich angehängt. In `fx.js` hängen Farben, Größe, Schwerkraft und
  Zeichenfunktion der Partikel an Tabellen je Art, die drei Bildschleifen teilen sich `everyFrame`.
- **Typen:** mypy meldet keinen Fehler mehr (vorher 36). `Draws.fetch`, `Database.get` und `Tx.get` für Zeilen, die es geben muss.

### Hinzugefügt
- **CI:** Eigene Jobs für ruff, mypy, Abdeckung (Untergrenze 85 %), JavaScript-Syntax und den Browser-Test.
- **JavaScript-Tests:** `node --test tests/js/*.test.js` prüft Hilfen aus `core.js` und die neuen Ansichtsmodule (33 Tests), läuft in der CI.
- **Klang- und Effekt-Aufzeichnung (`tests/js/audio.test.js`, `fx.test.js`):** Eine Attrappe der Web-Audio-API, von Canvas und WebGL
  zeichnet bei fester Uhr und festem Zufall jeden Aufruf von `audio.js`, `slot-sfx.js`, `slot-real.js` und `fx.js` auf (rund 40 000
  Zeilen Klang, 21 000 Zeilen Effekte) und vergleicht mit einer eingefrorenen Referenz. Jede Änderung an Tonhöhe, Lautstärke, Zeitpunkt
  oder Zeichnung fällt auf. Bewusste Änderungen: `UPDATE_GOLDEN=1 node tests/js/audio.test.js`. Prüft außerdem, dass jede öffentliche
  Methode abgedeckt ist.
- **DOM-Schnappschüsse (`tests/e2e/snapshot.js`):** Lädt Host- und Handy-Seite mit festen Spielzuständen, angehaltener Uhr und festem
  Zufall und schreibt das DOM zu vier Zeitpunkten in eine Datei. Vor und nach einem Umbau laufen lassen und vergleichen. Der Umbau
  oben ergab in allen 26 Fällen (acht Spielzustände, Host und Handy) dasselbe DOM wie vorher.
- **Tests:** 74 statt 39. Alle Routen inklusive Verwaltung über echtes HTTP, Zustandsaufbau, Versand und Zeitplan, CLI, Router,
  Datenbankwartung. Abdeckung von 78 % auf 95 %.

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

[Unveröffentlicht]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a6...HEAD
[0.1.0a6]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a5...v0.1.0a6
[0.1.0a5]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a4...v0.1.0a5
[0.1.0a4]: https://github.com/herbert-platun/Ramble/compare/v0.1.0a3...v0.1.0a4
[0.1.0a3]: https://github.com/herbert-platun/Ramble/releases/tag/v0.1.0a3

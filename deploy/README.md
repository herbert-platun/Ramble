# Betrieb im Internet

Ramble ist ein einzelner Python-Prozess (Standardbibliothek, SQLite). Davor steht ein üblicher Webserver, der HTTPS
beendet. Er muss die Live-Verbindung (`/api/d/<Tisch>/events`, Server-Sent Events) ungepuffert und lange offen
durchreichen. Dafür sind die mitgelieferten Konfigurationen gedacht.

Voraussetzung: ein Server mit Python ≥ 3.10, Domain per A/AAAA-Eintrag auf den Server, Ports 80/443 offen.

## Variante 1: systemd + nginx (oder Apache), ohne Docker

```sh
python3 tools/bundle.py                       # baut dist/auslosung.py (oder aus den Releases laden)
sudo sh deploy/install.sh https://los.example.org
```
Das legt den Benutzer `ramble` an, kopiert das Bündel nach `/opt/ramble`, schreibt `/etc/ramble.env` und startet den
Dienst `ramble` auf `127.0.0.1:8000` (Daten und tägliche Sicherungen unter `/var/lib/ramble`).

Dann den Webserver davorsetzen, `los.example.org` in der Datei ersetzen:

| Server | Datei | Einrichten |
|---|---|---|
| nginx | `deploy/nginx.conf` | nach `/etc/nginx/sites-available/ramble`, Symlink nach `sites-enabled`, `nginx -t && systemctl reload nginx` |
| Apache | `deploy/apache.conf` | `a2enmod proxy proxy_http headers deflate`, nach `/etc/apache2/sites-available/ramble.conf`, `a2ensite ramble` |

HTTPS danach: `certbot --nginx -d los.example.org` bzw. `certbot --apache -d los.example.org`.

## Variante 2: Docker mit Caddy (Zertifikat automatisch)

```sh
RAMBLE_DOMAIN=los.example.org docker compose -f deploy/docker-compose.yml up -d --build
```

## Was geprüft wurde
Das gebündelte `auslosung.py` lief hinter **nginx 1.24** und **Apache 2.4** (mit den Dateien aus diesem Ordner):
Browser-Test `tests/e2e/flow.js` (Lobby, Host-Bildschirm, 3 Handys, Glücksrad, Plinko, Slots, Reload, Speichern)
bestanden, ebenso `tools/loadtest.py` mit 200 Handys hinter einer einzigen IP. Systemd-Dienst, Docker/Caddy und
Zertifikatsausstellung sind hier nicht ausgeführt worden.

## Sicherheit
- `--proxy` nur mit vorgeschaltetem Proxy, der `X-Forwarded-For` selbst setzt (nginx: `$remote_addr`, in der Datei so
  eingestellt). Sonst könnte ein Client seine IP fälschen und die Ratenbegrenzung umgehen.
- Der Server lauscht nur auf `127.0.0.1`; nach außen geht nur der Webserver.
- Verwaltung (`--admin`) ist über den Proxy gesperrt (Webserver-Regel und Server-Regel: Anfragen mit `X-Forwarded-For`
  gelten nie als lokal). Wartung per SSH-Tunnel: `ssh -L 8000:localhost:8000 server`, dort mit `--admin` starten.
- Ratenbegrenzung je IP, großzügig, weil ein Raum sich oft eine öffentliche IP teilt: 10 neue Tische am Stück, danach 2 pro
  Minute; 600 Aktionen und 400 Event-Streams am Stück für Mitspieler. Gröberen Schutz (fail2ban, `limit_req`) macht der Webserver.
- Backup: automatisch täglich, 7 Stück, in `backups/` neben der Datenbank (`--backup-dir`, `--backup-hours`, `--backup-keep`).
  Zusätzlich den Datenordner (`/var/lib/ramble`) mitsichern.

## Grenzen
Ein Prozess, eine SQLite-Datei: nicht auf mehrere Server verteilen. Gemessen: 200 Handys an einem Tisch, Antwort ~0,2 s.

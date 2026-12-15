# Betrieb im Internet

1. Domain per A/AAAA-Eintrag auf den Server zeigen lassen, Ports 80 und 443 freigeben.
2. `RAMBLE_DOMAIN=los.example.org docker compose -f deploy/docker-compose.yml up -d --build`
3. Fertig: `https://los.example.org`. QR-Codes zeigen die HTTPS-Adresse, Handys aus jedem Netz funktionieren.

Ohne Docker: `python3 -m auslosung --host 127.0.0.1 --proxy --url https://los.example.org` hinter nginx/Caddy
(bei nginx: `proxy_buffering off;`, `proxy_read_timeout 1h;`, `proxy_set_header X-Forwarded-For $remote_addr;`).

Sicherheit
- `--proxy` nur setzen, wenn wirklich ein Proxy davor steht, der `X-Forwarded-For` selbst setzt (sonst kann ein Client seine IP fälschen).
- Verwaltung (`--admin`) ist über den Proxy gesperrt, auch ohne Caddy-Regel: Anfragen mit `X-Forwarded-For` gelten nicht als lokal.
  Wartung per SSH-Tunnel: `ssh -L 8000:localhost:8000 server` und dort `--admin` starten.
- Ratenbegrenzung je IP: 5 neue Tische pro Minute-Burst, 40 schreibende Anfragen Burst (5/s), 30 Event-Streams Burst.
- Backup: läuft automatisch (täglich, 7 Stück) nach `/data/backups` (`--backup-dir`, `--backup-hours`, `--backup-keep`). Zusätzlich das Volume `ramble-data` (SQLite, WAL) sichern, z. B. `docker compose exec ramble python -c "import sqlite3;sqlite3.connect('/data/auslosung.db').execute(\"VACUUM INTO '/data/backup.db'\")"`.

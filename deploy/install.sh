#!/bin/sh
# Installiert Ramble als systemd-Dienst (Debian/Ubuntu u. ä.). Als root ausführen:
#   sh deploy/install.sh https://los.example.org
# Voraussetzung: python3 (>= 3.10); dist/auslosung.py gebaut (python3 tools/bundle.py) oder aus den Releases.
set -eu
URL="${1:?Aufruf: install.sh https://deine-domain}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BUNDLE="${BUNDLE:-$HERE/../dist/auslosung.py}"
[ -f "$BUNDLE" ] || { echo "Bündel fehlt: $BUNDLE (erst: python3 tools/bundle.py)"; exit 1; }
id ramble >/dev/null 2>&1 || useradd --system --home /var/lib/ramble --shell /usr/sbin/nologin ramble
install -d -o root -g root /opt/ramble
install -m 644 "$BUNDLE" /opt/ramble/auslosung.py
echo "RAMBLE_URL=$URL" > /etc/ramble.env
install -m 644 "$HERE/ramble.service" /etc/systemd/system/ramble.service
systemctl daemon-reload
systemctl enable --now ramble
echo "Läuft auf 127.0.0.1:8000. Jetzt nginx.conf oder apache.conf einrichten (siehe deploy/README.md)."

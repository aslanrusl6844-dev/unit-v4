#!/usr/bin/env bash
# Ставит или обновляет службу карты. Запуск от root из папки репозитория: bash map/install.sh
set -euo pipefail; umask 022
S=$(cd "$(dirname "$0")" && pwd); R=/opt/mymarket-map; A=$R/app
id mmmap >/dev/null 2>&1 || useradd --system --home-dir "$R" --shell /usr/sbin/nologin mmmap
mkdir -p "$A/fonts" "$R/cache" "$R/data"; chmod 755 "$R"
cp "$S"/{build.py,data.js,render.js,route.js,server.js,update.sh,package.json,package-lock.json} "$A/"
cp "$S"/../src/assets/fonts/{manrope-cyrillic-700-normal.woff,manrope-latin-700-normal.woff,DejaVuSans-Bold.ttf} "$A/fonts/"
[ -x "$R/venv/bin/python" ] || { python3 -m venv "$R/venv" 2>/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get install -y -q python3-venv >/dev/null; python3 -m venv "$R/venv"; }; }
"$R/venv/bin/pip" install -q osmium==4.1.1 'shapely>=2,<3'
(cd "$A" && npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -1)
cat > /etc/systemd/system/mymarket-map.service <<U
[Unit]
Description=My Market: бесплатная карта и маршруты
After=network.target
[Service]
User=mmmap
WorkingDirectory=$A
Environment=MAP_FONTS=$A/fonts NODE_ENV=production
ExecStart=$(command -v node) $A/server.js
Restart=always
RestartSec=5
Nice=10
MemoryMax=1800M
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=$R/cache
[Install]
WantedBy=multi-user.target
U
cat > /etc/systemd/system/mymarket-map-update.service <<U
[Unit]
Description=My Market: обновление карты
[Service]
Type=oneshot
ExecStart=/usr/bin/bash $A/update.sh
Nice=19
IOSchedulingClass=idle
MemoryMax=4500M
TimeoutStartSec=3h
U
cat > /etc/systemd/system/mymarket-map-update.timer <<U
[Unit]
Description=My Market: карта обновляется раз в месяц ночью
[Timer]
OnCalendar=*-*-05 21:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
U
chmod -R go+rX "$A" "$R/data" "$R/venv"; chown -R mmmap "$R/cache"; systemctl daemon-reload; systemctl enable -q mymarket-map mymarket-map-update.timer; systemctl start mymarket-map-update.timer
if [ -s "$R/data/map.db" ]; then systemctl restart mymarket-map; else systemctl start mymarket-map-update.service; fi

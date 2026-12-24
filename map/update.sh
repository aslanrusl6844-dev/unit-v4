#!/usr/bin/env bash
# Свежая карта Казахстана: скачать OSM, собрать map.db и дороги, подменить и перезапустить. Старые данные работают до конца.
set -euo pipefail; umask 022
R=/opt/mymarket-map; A=$R/app; N=$R/next; B=$A/node_modules/@project-osrm/osrm
if [ "${1:-}" != swap ]; then # swap — только подменить уже собранное в next
rm -rf "$N"; mkdir -p "$N" "$R/data"; cd "$N"
curl -sSfL --retry 3 -m 1800 -o kz.osm.pbf https://download.geofabrik.de/asia/kazakhstan-latest.osm.pbf
[ "$(stat -c %s kz.osm.pbf)" -gt 100000000 ] || { echo "карта скачалась не полностью"; exit 1; }
"$R/venv/bin/python" "$A/build.py" kz.osm.pbf map.db
"$B"/lib/binding_napi_v8/osrm-extract -t 2 -p "$B/profiles/car.lua" kz.osm.pbf 2>&1 | grep -iE 'error|RAM' || true
"$B"/lib/binding_napi_v8/osrm-partition -t 2 kz.osrm 2>&1 | grep -iE 'error|RAM' || true
"$B"/lib/binding_napi_v8/osrm-customize -t 2 kz.osrm 2>&1 | grep -iE 'error|RAM' || true
[ -s map.db ] && [ -s kz.osrm.mldgr ] || { echo "карта не собралась, оставляем прежнюю"; exit 1; }
fi
cd "$R"; chmod -R go+rX "$N"
alive(){ local h; for _ in $(seq 1 45); do sleep 2; h=$(curl -s -m 5 http://127.0.0.1:4100/health || true); case "$h" in *'"routes":true'*) return 0;; esac; done; return 1; }
rm -f "$N/kz.osm.pbf"; rm -rf "$R/old" "$R/bad"; mv "$R/data" "$R/old"; mv "$N" "$R/data"
systemctl restart mymarket-map
if alive; then rm -rf "$R/old"; echo "карта обновлена"; exit 0; fi
journalctl -u mymarket-map --no-pager -o cat -n 15
# Прежних данных может не быть (первая установка) — тогда новые не выбрасываем.
if [ -s "$R/old/map.db" ]; then mv "$R/data" "$R/bad"; mv "$R/old" "$R/data"; systemctl restart mymarket-map; echo "новая карта не запустилась, вернули прежнюю"; fi
exit 1

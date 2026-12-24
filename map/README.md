# Карта My Market

Бесплатная карта вместо 2ГИС: © OpenStreetMap (подпись на карте обязательна), дороги — OSRM.

- `build.py` — из OSM делает `map.db`; `update.sh` — скачать и обновить данные (сам раз в месяц).
- `server.js` — `127.0.0.1:4100`: `/t/{d|n}/{z}/{x}/{y}` тайлы 512 px (день/ночь), `/house` дом и район под меткой, `/route` порядок адресов и дорога, `/health`.
- Установка на сервере: `sudo bash map/install.sh`. Журнал: `journalctl -u mymarket-map`.

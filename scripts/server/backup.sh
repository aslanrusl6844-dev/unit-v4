#!/usr/bin/env bash
# Копия базы My Market: каждый день в 04:00. На сервере — 7 дней, вне сервера (R2, зашифровано) — 30 дней.
# Расшифровать: openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in КОПИЯ.dump.enc -out база.dump   (спросит ключ)
# Развернуть:   pg_restore --no-owner -d АДРЕС_БАЗЫ база.dump
set -uo pipefail
umask 077
DIR=${BACKUP_DIR:-/var/backups/mymarket}; KEYF=${BACKUP_KEY_FILE:-/etc/mymarket/backup.key}
PGBIN=${PGBIN:-/usr/lib/postgresql/18/bin}; ST=${BACKUP_STATUS_FILE:-/var/lib/mymarket/backup.json}
DB=${BACKUP_DB:-$(cat /etc/mymarket/local_db_url)}; OFF=${OFFSITE_CMD:-/opt/mymarket/offsite.sh}
N=mymarket-$(date +%F-%H%M).dump; F=$DIR/$N; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
local_ok=false; off_ok=false; why=
if "$PGBIN/pg_dump" "$DB" -Fc -f "$T/$N" && "$PGBIN/pg_restore" -l "$T/$N" >/dev/null; then mv "$T/$N" "$F"; local_ok=true; else why='копия базы не сделалась'; fi
if $local_ok; then
  find "$DIR" -name 'mymarket-*.dump' -mtime +7 -delete
  E="$T/$N.enc"
  if [ -s "$KEYF" ] && openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$KEYF" -in "$F" -out "$E" \
     && openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$KEYF" -in "$E" | cmp -s - "$F"; then
    chmod 755 "$T"; chmod 644 "$E"
    if "$OFF" "$E"; then off_ok=true; else why='копия есть на сервере, но не ушла в отдельное хранилище'; fi
  else why='копия есть на сервере, но не зашифровалась'; fi
fi
mkdir -p "$(dirname "$ST")"; chmod 755 "$(dirname "$ST")"
printf '{"at":"%s","local":%s,"offsite":%s}\n' "$(date -u +%FT%TZ)" $local_ok $off_ok > "$ST"; chmod 644 "$ST"
echo "backup local=$local_ok offsite=$off_ok $(du -h "$F" 2>/dev/null | cut -f1) $why"
[ -z "$why" ] || { [ -x /opt/mymarket/tell.sh ] && /opt/mymarket/tell.sh "⚠️ My Market: $why."; exit 1; }

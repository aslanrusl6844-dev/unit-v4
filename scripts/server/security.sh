#!/usr/bin/env bash
# Защита сервера My Market. Запускать от root; можно повторять. Пароли и ключи не печатает.
#   1) копии базы: шифрование + отдельное хранилище   2) nginx: ограничение частоты
#   3) файрвол: открыты только сайт и SSH             4) fail2ban и обновления безопасности
set -uo pipefail
umask 077
export DEBIAN_FRONTEND=noninteractive
APP=/opt/mymarket/app; ENVF=/etc/mymarket/app.env; SRC=$APP/scripts/server
APT="apt-get -y -o DPkg::Lock::Timeout=900"
[ "$(id -u)" = 0 ] && [ -f "$ENVF" ] && [ -d "$SRC" ] || { echo "нужен root и установленный My Market"; exit 1; }
health() { [ "$(curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/health)" = 200 ]; }

echo "== 1. Копии базы"
[ -s /etc/mymarket/backup.key ] || openssl rand -base64 33 | tr -d '\n' > /etc/mymarket/backup.key
chmod 600 /etc/mymarket/backup.key
if ! grep -q '^BACKUP_KEY=' $ENVF; then printf '\nBACKUP_KEY=%s\n' "$(cat /etc/mymarket/backup.key)" >> $ENVF; NEED_RESTART=1; fi
cat > /opt/mymarket/offsite.sh <<'SH'
#!/usr/bin/env bash
set -a; . /etc/mymarket/app.env; set +a
exec sudo -u runner -H --preserve-env=R2_ACCOUNT_ID,R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY,R2_BUCKET_NAME,BACKUP_R2_BUCKET,BACKUP_R2_ACCESS_KEY_ID,BACKUP_R2_SECRET_ACCESS_KEY node /opt/mymarket/app/scripts/server/backup-offsite.js "$1"
SH
cat > /opt/mymarket/tell.sh <<'SH'
#!/usr/bin/env bash
# Сообщение владельцу в Telegram.
set -a; . /etc/mymarket/app.env; set +a
for c in ${TELEGRAM_CHAT_IDS//[,;]/ }; do
  curl -s -m 15 -o /dev/null --config - --data-urlencode "chat_id=$c" --data-urlencode "text=$1" <<<"url = \"https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage\""
done
SH
install -m 700 $SRC/backup.sh /opt/mymarket/backup.sh; chmod 700 /opt/mymarket/offsite.sh /opt/mymarket/tell.sh
/opt/mymarket/backup.sh

echo "== 2. nginx"
B=$(mktemp -d); cp -a /etc/nginx/. "$B/"
cat > /etc/nginx/conf.d/mymarket-security.conf <<'NG'
# Защита от заваливания запросами: до 40 в секунду с одного адреса, короткий всплеск до 300.
limit_req_zone $binary_remote_addr zone=mm_req:10m rate=40r/s;
limit_req zone=mm_req burst=300 nodelay;
limit_req_status 429;
limit_conn_zone $binary_remote_addr zone=mm_conn:10m;
limit_conn mm_conn 150;
limit_conn_status 429;
client_header_timeout 15s;
NG
# Скрыть версию nginx (в nginx.conf строка может уже быть, вторая такая же — ошибка).
if grep -qE '^\s*#?\s*server_tokens' /etc/nginx/nginx.conf; then sed -i -E 's/^(\s*)#?\s*server_tokens.*/\1server_tokens off;/' /etc/nginx/nginx.conf; else echo 'server_tokens off;' >> /etc/nginx/conf.d/mymarket-security.conf; fi
# Запасной путь к приложению должен передавать настоящий адрес клиента: по нему считается подбор пароля.
sed -i -E '/location @app/ { /X-Forwarded-For/! s|proxy_set_header Host \$host;|proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme;| }' /etc/nginx/sites-available/* 2>/dev/null
if nginx -t 2>/tmp/ng.log; then systemctl reload nginx && echo "nginx ok"; else tail -3 /tmp/ng.log; rm -rf /etc/nginx/conf.d/mymarket-security.conf; cp -a "$B/." /etc/nginx/; nginx -t && echo "nginx: вернул как было"; fi
rm -rf "$B"

echo "== 3. Файрвол"
echo "Открытые наружу порты сейчас:"; ss -Htln | awk '$4 !~ /^(127\.|\[::1\])/ {print $4}' | sort -u | sed 's/^/  /'
$APT install ufw >/dev/null 2>&1
SSHP=$(ss -Htlnp | awk '/sshd|"systemd"/ {n=split($4,a,":"); print a[n]}' | sort -un); SSHP="$SSHP $(sshd -T 2>/dev/null | awk '$1=="port"{print $2}')"
for p in 22 $SSHP; do [ "$p" -gt 0 ] 2>/dev/null && ufw allow "$p/tcp" >/dev/null; done
ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
ufw --force enable >/dev/null
if curl -s -m 15 -o /dev/null https://api.github.com && health; then ufw status | sed 's/^/  /'; else ufw disable; echo "файрвол: проверка не прошла, выключил обратно"; fi

echo "== 4. Подбор пароля к SSH и обновления"
$APT install fail2ban unattended-upgrades >/dev/null 2>&1
cat > /etc/fail2ban/jail.d/mymarket.conf <<'F2'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 15m
bantime = 1h
F2
systemctl enable --now fail2ban >/dev/null 2>&1; systemctl restart fail2ban; sleep 3; fail2ban-client status sshd 2>&1 | head -3
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades; chmod 644 /etc/apt/apt.conf.d/20auto-upgrades

echo "== 5. Проверка"
chown root:runner $ENVF; chmod 640 $ENVF
echo "PostgreSQL слушает: $(sudo -u postgres psql -Atc 'show listen_addresses' 2>/dev/null)"
sshd -T 2>/dev/null | grep -E '^(permitrootlogin|passwordauthentication) ' | sed 's/^/SSH: /'
if [ "${NEED_RESTART:-0}" = 1 ]; then sudo -u runner -H pm2 restart mymarket >/dev/null; sleep 8; fi
health && echo "приложение ok" || echo "ПРИЛОЖЕНИЕ НЕ ОТВЕЧАЕТ"
echo ГОТОВО

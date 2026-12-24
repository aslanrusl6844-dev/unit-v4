#!/usr/bin/env bash
# Перенос: сервер My Market сам забирает задания из репозитория, без GitHub Actions.
# Запускать один раз от root; можно повторять. Паролей и секретов не печатает.
#   1) делает ключ сервера (закрытая часть остаётся только здесь)
#   2) ставит задание «раз в минуту проверить ветку ops/pskz»
#   3) ждёт, пока владелец добавит открытую часть ключа на GitHub
main() {
set -uo pipefail
umask 077
REPO=aslanrusl6844-dev/my-market-app-742
CI=/opt/mymarket/ci; ST=/var/lib/mymarket-ci; KEY=/etc/mymarket/github_key
[ "$(id -u)" = 0 ] || { echo "Нужны права администратора: добавьте sudo перед bash."; exit 1; }
[ -f /etc/mymarket/app.env ] || { echo "Это не сервер My Market: нет /etc/mymarket/app.env. Ничего не изменил."; exit 1; }
for c in git curl python3 ssh ssh-keygen flock timeout; do command -v $c >/dev/null || { apt-get install -y -o DPkg::Lock::Timeout=300 git curl python3 openssh-client util-linux coreutils >/dev/null 2>&1; break; }; done

echo "[1/3] KEY / Ключ сервера…"
mkdir -p $CI $ST/logs; chmod 700 $CI $ST
[ -s $KEY ] || ssh-keygen -q -t ed25519 -N '' -C mymarket-pskz -f $KEY || { echo "Не удалось создать ключ."; exit 1; }
# Отпечатки GitHub берём с самого GitHub по https, чтобы не довериться чужому серверу.
curl -fsS -m 30 https://api.github.com/meta | python3 -c '
import json, sys
for k in json.load(sys.stdin)["ssh_keys"]: print("github.com", k); print("[ssh.github.com]:443", k)' > $ST/known_hosts.new && [ -s $ST/known_hosts.new ] || { echo "GitHub не отвечает. Подождите минуту и повторите команду."; exit 1; }
mv $ST/known_hosts.new $ST/known_hosts

echo "[2/3] TIMER / Задание раз в минуту…"
cat > $CI/agent.sh <<'SH'
#!/usr/bin/env bash
# Новая запись в ветке ops/pskz с изменённой папкой ops → выполнить ops/task.sh, отчёт — в ветку ops/log.
set -uo pipefail
umask 077
ST=/var/lib/mymarket-ci; export MM_REPO=$ST/repo.git MM_URL=${MM_URL:-ssh://git@ssh.github.com:443/aslanrusl6844-dev/my-market-app-742.git}
export GIT_SSH_COMMAND="ssh -i /etc/mymarket/github_key -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ST/known_hosts" GIT_TERMINAL_PROMPT=0
exec 9>$ST/lock; flock -n 9 || exit 0
[ -d "$MM_REPO" ] || git init -q --bare "$MM_REPO"
g() { git --git-dir="$MM_REPO" "$@"; }
timeout 300 git --git-dir="$MM_REPO" fetch -q --no-tags "$MM_URL" +refs/heads/ops/pskz:refs/heads/ops/pskz || exit 1
date -u +%FT%TZ > $ST/last_ok
new=$(g rev-parse refs/heads/ops/pskz); old=$(cat $ST/done 2>/dev/null || true)
[ "$new" = "$old" ] && exit 0
# Отметка ставится до запуска: задание, которое упало, само по кругу не повторяется.
echo "$new" > $ST/done
if [ -n "$old" ] && g cat-file -e "$old" 2>/dev/null && g diff --quiet "$old" "$new" -- ops; then exit 0; fi

log=$ST/logs/$(date -u +%Y%m%d-%H%M%S)-${new:0:7}.txt
publish() {
  local i=$ST/index t c; rm -f "$i"
  for f in $(ls -1 $ST/logs | tail -15); do GIT_INDEX_FILE=$i g update-index --add --cacheinfo "100644,$(g hash-object -w "$ST/logs/$f"),$f"; done
  t=$(GIT_INDEX_FILE=$i g write-tree) && c=$(GIT_AUTHOR_NAME=pskz GIT_AUTHOR_EMAIL=server@mymarket.kz GIT_COMMITTER_NAME=pskz GIT_COMMITTER_EMAIL=server@mymarket.kz g commit-tree "$t" -m "Отчёт: ${new:0:7} $1") \
    && timeout 120 git --git-dir="$MM_REPO" push -q -f "$MM_URL" "$c:refs/heads/ops/log"
}
work=$(mktemp -d $ST/work.XXXXXX); trap 'rm -rf "$work"' EXIT
g archive "$new" ops | tar -x -C "$work"
echo "НАЧАЛО $new $(date -u +%FT%TZ)" > "$log"; publish "выполняется"
if [ -f "$work/ops/task.sh" ]; then
  ( cd "$work" && exec 9>&- && timeout 5400 bash ops/task.sh ) >> "$log" 2>&1 & pid=$!
  n=0; while kill -0 $pid 2>/dev/null; do sleep 5; n=$((n+1)); [ $((n % 18)) = 0 ] && publish "выполняется"; done
  wait $pid; code=$?
else code=127; echo "нет ops/task.sh" >> "$log"; fi
echo "КОНЕЦ код=$code $(date -u +%FT%TZ)" >> "$log"
publish "код=$code" || { sleep 20; publish "код=$code"; }
ls -1 $ST/logs | head -n -60 | while read -r f; do rm -f "$ST/logs/$f"; done
exit 0
SH
chmod 700 $CI/agent.sh
cat > /etc/systemd/system/mymarket-ci.service <<'U'
[Unit]
Description=My Market: задания из репозитория
After=network-online.target
[Service]
Type=oneshot
ExecStart=/opt/mymarket/ci/agent.sh
TimeoutStartSec=2h
Nice=10
KillMode=process
Environment=HOME=/root
U
cat > /etc/systemd/system/mymarket-ci.timer <<'U'
[Unit]
Description=My Market: проверять задания раз в минуту
[Timer]
OnBootSec=1min
OnUnitInactiveSec=1min
AccuracySec=5s
[Install]
WantedBy=timers.target
U
chmod 644 /etc/systemd/system/mymarket-ci.*
systemctl daemon-reload && systemctl enable -q mymarket-ci.timer && systemctl restart mymarket-ci.timer || { echo "Не удалось включить задание."; exit 1; }

echo "[3/3] GITHUB / Связь с GitHub…"
try() { GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ST/known_hosts" timeout 60 git ls-remote ssh://git@ssh.github.com:443/$REPO.git refs/heads/ops/pskz >/dev/null 2>&1; }
if ! try; then
  PUB=$(cat $KEY.pub)
  # Дублируем в Telegram: из окна консоли на сайте хостинга текст не всегда копируется. Ключ открытый, это не пароль.
  ( set +u; set -a; . /etc/mymarket/app.env; set +a
    for c in ${TELEGRAM_CHAT_IDS//[,;]/ }; do
      curl -s -m 15 -o /dev/null --config - --data-urlencode "chat_id=$c" --data-urlencode "text=$PUB" <<<"url = \"https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage\""
    done ) 2>/dev/null
  printf '\n================ СКОПИРУЙТЕ ЭТУ СТРОКУ ================\n%s\n=======================================================\n' "$PUB"
  echo "Эта же строка отправлена вам в Telegram от бота My Market."
  echo "Вставьте её здесь: https://github.com/$REPO/settings/keys/new"
  echo "Поставьте галочку «Allow write access» и нажмите «Add key»."
  echo; echo "WAITING: add the key on GitHub / Жду, пока вы добавите ключ (до 30 минут)…"
  ok=; for _ in $(seq 1 180); do sleep 10; try && { ok=1; break; }; done
  [ -n "$ok" ] || { echo "Ключ пока не добавлен. Ничего страшного: добавьте его, и сервер подхватит сам в течение минуты."; exit 0; }
fi
systemctl start --no-block mymarket-ci.service
echo; echo "=== DONE / OK ==="; echo "ГОТОВО. Сервер связан с GitHub. Окно можно закрыть, напишите в чат «готово»."
}
main "$@"

#!/usr/bin/env bash
# My Market — первичная настройка облачного сервера PS.kz (Ubuntu 24.04).
# Запуск (от root):  curl -fsSL <этот файл> | bash -s -- <ТОКЕН_РАННЕРА_GITHUB>
# Делает: базовая защита (фаервол, автообновления) и подключает сервер к GitHub
# как раннер приватного репозитория. Ход работы пишет в /var/log/mymarket-bootstrap.log
# и, пока не закончит, показывает его на http://<IP>/ (токен в логе скрыт).
set -uo pipefail
TOKEN="${1:-}"; TOKEN="${TOKEN//$'\r'/}"; TOKEN="${TOKEN//[[:space:]]/}"
REPO_URL="https://github.com/aslanrusl6844-dev/my-market-app-742"
LOG=/var/log/mymarket-bootstrap.log
WEB=/var/www/bootstrap
mkdir -p "$WEB"
exec > >(tee -a "$LOG") 2>&1
mask() { sed "s/${TOKEN:-NO_TOKEN}/***TOKEN***/g" "$LOG" > "$WEB/index.txt" 2>/dev/null; }
# Пока идёт настройка — страничка статуса на порту 80 (видна в браузере по IP).
( cd "$WEB" && python3 -m http.server 80 >/dev/null 2>&1 ) & WEBPID=$!
trap 'mask' EXIT
step() { echo; echo "== $(date '+%H:%M:%S') $*"; mask; }
fail() { echo "ОШИБКА: $*"; echo "Откройте http://<IP>/index.txt и пришлите скриншот."; mask; exit 1; }

[ -n "$TOKEN" ] || fail "нет токена раннера"
[ "$(id -u)" = 0 ] || fail "нужен root"
export DEBIAN_FRONTEND=noninteractive
APT="apt-get -y -o DPkg::Lock::Timeout=900"

step "1/5 Жду сеть"
for i in $(seq 1 60); do curl -fsS -o /dev/null https://api.github.com && break; sleep 5; done

step "2/5 Пакеты"
for i in 1 2 3; do $APT update && break; sleep 20; done
$APT install curl jq ufw unattended-upgrades ca-certificates tar git || fail "apt install"

step "3/5 Пользователь runner"
id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner
echo "runner ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/runner && chmod 440 /etc/sudoers.d/runner

step "4/5 Раннер GitHub"
VER=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | jq -r .tag_name | sed 's/^v//')
[ -n "$VER" ] && [ "$VER" != null ] || VER=2.338.2
echo "версия раннера: $VER"
D=/home/runner/actions-runner
mkdir -p "$D" && cd "$D"
curl -fsSL -o runner.tgz "https://github.com/actions/runner/releases/download/v${VER}/actions-runner-linux-x64-${VER}.tar.gz" || fail "скачивание раннера"
tar xzf runner.tgz && rm -f runner.tgz
chown -R runner:runner "$D"
./bin/installdependencies.sh || echo "(installdependencies: предупреждение)"
sudo -u runner ./config.sh --unattended --url "$REPO_URL" --token "$TOKEN" --name mymarket-api --labels pskz --replace \
  || fail "регистрация раннера (токен истёк или неверный?)"
./svc.sh install runner && ./svc.sh start || fail "служба раннера"

step "5/5 Фаервол: только SSH, HTTP, HTTPS"
ufw default deny incoming; ufw default allow outgoing
ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp
ufw --force enable
echo; echo "ГОТОВО ✅ Сервер подключён к GitHub."
mask
sleep 600; kill $WEBPID 2>/dev/null || true

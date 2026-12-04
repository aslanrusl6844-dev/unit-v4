#!/usr/bin/env bash
# My Market — первичная настройка облачного сервера PS.kz (Ubuntu 24.04).
# Запуск (от root):  curl -fsSL <этот файл> | bash -s -- <ТОКЕН_РАННЕРА_GITHUB>
# Что делает: базовая защита (фаервол, автообновления безопасности) и подключает
# сервер к GitHub как «раннер» приватного репозитория — дальше установку и обновления
# сервер выполняет сам по заданиям из GitHub. Секретов в файле нет.
set -euo pipefail
TOKEN="${1:-}"
REPO_URL="https://github.com/aslanrusl6844-dev/my-market-app-742"
[ -n "$TOKEN" ] || { echo "Нужен токен раннера: bash -s -- <ТОКЕН>"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Запустите от root (sudo -i)"; exit 1; }

echo "== 1/4 Обновление системы и пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl jq ufw unattended-upgrades ca-certificates tar git

echo "== 2/4 Фаервол: открыты только SSH, HTTP, HTTPS"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
dpkg-reconfigure -f noninteractive unattended-upgrades || true

echo "== 3/4 Пользователь для автоматизации"
id runner >/dev/null 2>&1 || useradd -m -s /bin/bash runner
echo "runner ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/runner
chmod 440 /etc/sudoers.d/runner

echo "== 4/4 Подключение к GitHub"
VER=$(curl -fsSL https://api.github.com/repos/actions/runner/releases/latest | jq -r .tag_name | sed 's/^v//')
cd /home/runner
mkdir -p actions-runner && cd actions-runner
curl -fsSL -o runner.tgz "https://github.com/actions/runner/releases/download/v${VER}/actions-runner-linux-x64-${VER}.tar.gz"
tar xzf runner.tgz && rm runner.tgz
chown -R runner:runner /home/runner/actions-runner
./bin/installdependencies.sh
sudo -u runner ./config.sh --unattended --url "$REPO_URL" --token "$TOKEN" \
  --name mymarket-api --labels pskz --replace
./svc.sh install runner
./svc.sh start

echo
echo "ГОТОВО ✅ Сервер подключён к GitHub. Напишите в чат: «готово»."

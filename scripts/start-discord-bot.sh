#!/usr/bin/env bash
set -Eeuo pipefail

cd /home/container
mkdir -p "$(dirname "$ANOBANK_DB_PATH")"

exec node /opt/anobank/discord-bot/src/index.js

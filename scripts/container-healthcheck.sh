#!/usr/bin/env bash
set -Eeuo pipefail

SUPERVISOR=/opt/anobank/supervisord.conf

if ! supervisorctl -c "$SUPERVISOR" status paperproxy 2>/dev/null | grep -q 'RUNNING'; then
  echo "PaperProxy is not running." >&2
  exit 1
fi

if [[ "${ENABLE_DISCORD_BOT:-false}" == "true" ]]; then
  if ! supervisorctl -c "$SUPERVISOR" status discord-bot 2>/dev/null | grep -q 'RUNNING'; then
    echo "Discord bot is enabled but not running." >&2
    exit 1
  fi
fi

exit 0

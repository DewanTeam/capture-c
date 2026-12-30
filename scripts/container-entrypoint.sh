#!/usr/bin/env bash
set -Eeuo pipefail

# Falix exposes the allocation as PORT; other panels may use SERVER_PORT.
SERVER_PORT="${SERVER_PORT:-${PORT:-}}"

if [[ -z "${SERVER_PORT:-}" ]]; then
  echo "[anobank] ERROR: SERVER_PORT is required; set it to the hosting panel's allocated TCP port." >&2
  exit 64
fi

if ! [[ "$SERVER_PORT" =~ ^[0-9]{1,5}$ ]] || (( SERVER_PORT < 1 || SERVER_PORT > 65535 )); then
  echo "[anobank] ERROR: SERVER_PORT must be an integer from 1 to 65535." >&2
  exit 64
fi

PAPERPROXY_BIND_ADDRESS="${PAPERPROXY_BIND_ADDRESS:-0.0.0.0}"
if ! [[ "$PAPERPROXY_BIND_ADDRESS" =~ ^[0-9A-Fa-f:.]+$ ]]; then
  echo "[anobank] ERROR: PAPERPROXY_BIND_ADDRESS must be an IP literal." >&2
  exit 64
fi

PAPERPROXY_HAPROXY_PROTOCOL="${PAPERPROXY_HAPROXY_PROTOCOL:-false}"
case "$PAPERPROXY_HAPROXY_PROTOCOL" in
  true|false) ;;
  *)
    echo "[anobank] ERROR: PAPERPROXY_HAPROXY_PROTOCOL must be 'true' or 'false'." >&2
    exit 64
    ;;
esac

JAVA_XMS="${JAVA_XMS:-256M}"
JAVA_XMX="${JAVA_XMX:-1200M}"
ENABLE_DISCORD_BOT="${ENABLE_DISCORD_BOT:-auto}"
INSTALL_SUPERPOWER_PLUGIN="${INSTALL_SUPERPOWER_PLUGIN:-false}"
ANOBANK_DB_PATH="${ANOBANK_DB_PATH:-/home/container/data/anobank.sqlite}"

case "$ENABLE_DISCORD_BOT" in
  auto)
    if [[ -n "${DISCORD_TOKEN:-}" ]]; then
      ENABLE_DISCORD_BOT=true
    else
      ENABLE_DISCORD_BOT=false
    fi
    ;;
  true|false) ;;
  *)
    echo "[anobank] ERROR: ENABLE_DISCORD_BOT must be 'auto', 'true' or 'false'." >&2
    exit 64
    ;;
esac

if [[ "$ENABLE_DISCORD_BOT" == "true" ]]; then
  touch /tmp/anobank-discord-bot-enabled
else
  rm -f /tmp/anobank-discord-bot-enabled
fi

if [[ "$ENABLE_DISCORD_BOT" == "true" ]]; then
  for name in DISCORD_TOKEN DISCORD_CLIENT_ID DISCORD_GUILD_ID; do
    if [[ -z "${!name:-}" ]]; then
      echo "[anobank] ERROR: $name is required when ENABLE_DISCORD_BOT=true." >&2
      exit 64
    fi
  done
fi

case "$INSTALL_SUPERPOWER_PLUGIN" in
  true|false) ;;
  *)
    echo "[anobank] ERROR: INSTALL_SUPERPOWER_PLUGIN must be 'true' or 'false'." >&2
    exit 64
    ;;
esac

export SERVER_PORT PAPERPROXY_BIND_ADDRESS PAPERPROXY_HAPROXY_PROTOCOL
export JAVA_XMS JAVA_XMX ENABLE_DISCORD_BOT INSTALL_SUPERPOWER_PLUGIN ANOBANK_DB_PATH

mkdir -p /home/container/plugins /home/container/data /home/container/logs

CONFIG=/home/container/velocity.toml
LEGACY_CONFIG=/home/container/paperproxy/velocity.toml
if [[ ! -f "$CONFIG" ]]; then
  if [[ -f "$LEGACY_CONFIG" ]]; then
    cp "$LEGACY_CONFIG" "$CONFIG"
    chmod u+rw "$CONFIG"
    echo "[anobank] Migrated the existing PaperProxy config from paperproxy/velocity.toml."
    echo "[anobank] The original legacy config was preserved."
  else
    cp /opt/anobank/default-velocity.toml "$CONFIG"
    echo "[anobank] Created velocity.toml from the pinned PaperProxy defaults."
  fi
fi

# The public allocation and PROXY protocol mode are controlled by host environment variables.
sed -i -E \
  "s|^[[:space:]]*bind[[:space:]]*=.*$|bind = \"$PAPERPROXY_BIND_ADDRESS:$SERVER_PORT\"|" \
  "$CONFIG"
sed -i -E \
  "s|^[[:space:]]*haproxy-protocol[[:space:]]*=.*$|haproxy-protocol = $PAPERPROXY_HAPROXY_PROTOCOL|" \
  "$CONFIG"

if ! grep -qE '^[[:space:]]*bind[[:space:]]*=' "$CONFIG"; then
  echo "[anobank] ERROR: velocity.toml has no bind setting." >&2
  exit 78
fi
if ! grep -qE '^[[:space:]]*haproxy-protocol[[:space:]]*=' "$CONFIG"; then
  echo "[anobank] ERROR: velocity.toml has no haproxy-protocol setting." >&2
  exit 78
fi

if [[ "$INSTALL_SUPERPOWER_PLUGIN" == "true" ]]; then
  if [[ ! -f /home/container/plugins/SuperpowerPlugin.jar ]]; then
    cp /opt/anobank/optional-plugins/SuperpowerPlugin.jar /home/container/plugins/SuperpowerPlugin.jar
    echo "[anobank] Installed the optional SuperpowerPlugin JAR."
  else
    echo "[anobank] Existing SuperpowerPlugin.jar preserved."
  fi
fi

echo "[anobank] PaperProxy will bind to $PAPERPROXY_BIND_ADDRESS:$SERVER_PORT."
echo "[anobank] HAProxy PROXY protocol: $PAPERPROXY_HAPROXY_PROTOCOL."
echo "[anobank] Discord bot enabled: $ENABLE_DISCORD_BOT."
echo "[anobank] Persistent data directory: /home/container."

exec /usr/bin/supervisord -n -c /opt/anobank/supervisord.conf

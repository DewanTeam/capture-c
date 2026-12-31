#!/usr/bin/env bash
set -Eeuo pipefail

# Falix supplies the allocation as PORT; other panels may use SERVER_PORT.
SERVER_PORT="$(printenv SERVER_PORT || printenv PORT || true)"
if [[ -z "$SERVER_PORT" ]]; then
  echo "[anobank] ERROR: Falix did not provide PORT and SERVER_PORT is not set." >&2
  exit 64
fi
if ! [[ "$SERVER_PORT" =~ ^[0-9]{1,5}$ ]] || (( SERVER_PORT < 1 || SERVER_PORT > 65535 )); then
  echo "[anobank] ERROR: PORT must be an integer from 1 to 65535." >&2
  exit 64
fi

mkdir -p /home/container/config /home/container/plugins /home/container/data /home/container/logs
CONFIG_FILE=/home/container/config/anobank.json
if [[ ! -f "$CONFIG_FILE" ]]; then
  cp /opt/anobank/default-anobank.json "$CONFIG_FILE"
  echo "[anobank] Created /home/container/config/anobank.json."
  echo "[anobank] Edit that file to configure the bot and runtime options."
fi

CONFIG_OUTPUT="$(mktemp)"
if ! node /opt/anobank/bin/read-runtime-config.mjs "$CONFIG_FILE" > "$CONFIG_OUTPUT"; then
  rm -f "$CONFIG_OUTPUT"
  exit 78
fi
IFS=$'\t' read -r PAPERPROXY_BIND_ADDRESS PAPERPROXY_HAPROXY_PROTOCOL JAVA_XMS JAVA_XMX ENABLE_DISCORD_BOT INSTALL_SUPERPOWER_PLUGIN ANOBANK_DB_PATH < "$CONFIG_OUTPUT"
rm -f "$CONFIG_OUTPUT"

if [[ -z "$PAPERPROXY_BIND_ADDRESS" || -z "$PAPERPROXY_HAPROXY_PROTOCOL" ||
      -z "$JAVA_XMS" || -z "$JAVA_XMX" || -z "$ENABLE_DISCORD_BOT" ||
      -z "$INSTALL_SUPERPOWER_PLUGIN" || -z "$ANOBANK_DB_PATH" ]]; then
  echo "[anobank] ERROR: Could not read all settings from anobank.json." >&2
  exit 78
fi

ANOBANK_CONFIG_FILE="$CONFIG_FILE"
export SERVER_PORT PAPERPROXY_BIND_ADDRESS PAPERPROXY_HAPROXY_PROTOCOL
export JAVA_XMS JAVA_XMX ENABLE_DISCORD_BOT INSTALL_SUPERPOWER_PLUGIN ANOBANK_DB_PATH
export ANOBANK_CONFIG_FILE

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

# The host allocation is supplied by Falix; non-secret tuning lives in anobank.json.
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
echo "[anobank] Persistent config: $CONFIG_FILE."
echo "[anobank] Persistent data directory: /home/container."

exec /usr/bin/supervisord -n -c /opt/anobank/supervisord.conf

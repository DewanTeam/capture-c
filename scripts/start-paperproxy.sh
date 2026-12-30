#!/usr/bin/env bash
set -Eeuo pipefail

cd /home/container

JAVA_EXTRA_OPTS=()
if [[ -n "${JAVA_OPTS:-}" ]]; then
  read -r -a JAVA_EXTRA_OPTS <<< "$JAVA_OPTS"
fi

exec java \
  "-Xms${JAVA_XMS:-512M}" \
  "-Xmx${JAVA_XMX:-2048M}" \
  "${JAVA_EXTRA_OPTS[@]}" \
  -jar /opt/anobank/paperproxy.jar

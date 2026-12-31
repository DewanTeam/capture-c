# syntax=docker/dockerfile:1.7

ARG PAPERPROXY_VERSION=1.2.6-BETA
ARG PAPERPROXY_SHA256=91cab91db3456878fc8206d773e5ba0b332527ef91f78a1188c3966cdd353f7f

FROM eclipse-temurin:25-jdk-noble AS plugin-builder

WORKDIR /workspace

COPY gradlew gradle.properties settings.gradle.kts build.gradle.kts ./
COPY gradle ./gradle
COPY src ./src

RUN chmod +x ./gradlew \
    && ./gradlew --no-daemon clean build


FROM eclipse-temurin:25-jre-noble AS runtime

ARG PAPERPROXY_VERSION
ARG PAPERPROXY_SHA256
ARG NODE_MAJOR=22

LABEL org.opencontainers.image.title="ANOBank Runtime" \
      org.opencontainers.image.description="PaperProxy and ANOBank Discord bot in one supervised container" \
      org.opencontainers.image.source="https://github.com/DewanTeam/capture-c" \
      org.opencontainers.image.licenses="GPL-3.0"

ENV HOME=/home/container \
    NODE_ENV=production \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      curl \
      gnupg \
      supervisor \
      tini \
      unzip; \
    install -d -m 0755 /etc/apt/keyrings; \
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
      | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg; \
    chmod a+r /etc/apt/keyrings/nodesource.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
      > /etc/apt/sources.list.d/nodesource.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends nodejs; \
    node --version; \
    npm --version; \
    rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    install -d -m 0755 /opt/anobank /opt/anobank/bin /opt/anobank/optional-plugins /usr/share/licenses/paperproxy; \
    curl -fsSL --retry 3 \
      "https://github.com/LucasTHCRR/PaperProxy/releases/download/v${PAPERPROXY_VERSION}/paperproxy-${PAPERPROXY_VERSION}-full.jar" \
      -o /tmp/paperproxy.jar; \
    echo "${PAPERPROXY_SHA256}  /tmp/paperproxy.jar" | sha256sum -c -; \
    install -m 0644 /tmp/paperproxy.jar /opt/anobank/paperproxy.jar; \
    unzip -p /tmp/paperproxy.jar default-velocity.toml > /opt/anobank/default-velocity.toml; \
    test -s /opt/anobank/default-velocity.toml; \
    curl -fsSL --retry 3 \
      "https://raw.githubusercontent.com/LucasTHCRR/PaperProxy/v${PAPERPROXY_VERSION}/LICENSE" \
      -o /usr/share/licenses/paperproxy/LICENSE; \
    test -s /usr/share/licenses/paperproxy/LICENSE; \
    rm -f /tmp/paperproxy.jar

COPY discord-bot/package.json discord-bot/package-lock.json /opt/anobank/discord-bot/
RUN cd /opt/anobank/discord-bot \
    && npm install --omit=dev --no-audit --no-fund

COPY discord-bot/src /opt/anobank/discord-bot/src
COPY config/default-anobank.json /opt/anobank/default-anobank.json
COPY docker/supervisord.conf /opt/anobank/supervisord.conf
COPY scripts/container-entrypoint.sh /opt/anobank/bin/entrypoint.sh
COPY scripts/read-runtime-config.mjs /opt/anobank/bin/read-runtime-config.mjs
COPY scripts/start-paperproxy.sh /opt/anobank/bin/start-paperproxy.sh
COPY scripts/start-discord-bot.sh /opt/anobank/bin/start-discord-bot.sh
COPY scripts/container-healthcheck.sh /opt/anobank/bin/healthcheck.sh

COPY --from=plugin-builder /workspace/build/libs/SuperpowerPlugin.jar /opt/anobank/optional-plugins/SuperpowerPlugin.jar

RUN set -eux; \
    groupadd container; \
    useradd --gid container --create-home --home-dir /home/container --shell /bin/bash container; \
    install -d -o container -g container /home/container /home/container/plugins /home/container/data /home/container/logs; \
    chmod 0755 /opt/anobank/bin/*.sh; \
    chown -R root:root /opt/anobank; \
    chmod -R a+rX /opt/anobank

WORKDIR /home/container
USER container

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["/opt/anobank/bin/healthcheck.sh"]

ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["/opt/anobank/bin/entrypoint.sh"]

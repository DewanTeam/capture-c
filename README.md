# ANOBank Runtime

A single Docker image runs:

- **PaperProxy** on the hosting panel's allocated Minecraft TCP port.
- **ANOBank Discord bot** as a separate Node.js process in the same container.

PaperProxy binds directly to `0.0.0.0:$SERVER_PORT`. There is no ANOBank Java Manager, public gateway, Limbo process or custom Minecraft multiplexer in this runtime.

## Runtime layout

```text
Docker container
├── Java 25
│   └── PaperProxy
│       └── 0.0.0.0:$SERVER_PORT
├── Node.js 22
│   └── ANOBank Discord bot
└── supervisord + tini
    ├── starts and monitors PaperProxy
    └── optionally starts and monitors the Discord bot
```

The supervisor only manages process lifecycle. It does not receive Minecraft traffic or rewrite proxy headers.

PaperProxy is downloaded from its upstream GitHub release and checksum-verified during the image build. The current pinned version is `1.2.6-BETA`; it is deliberately not the newer `1.2.7-SNAPSHOT`, which upstream marks as unsuitable for production.

## Build and run

Build locally:

```sh
docker build -t anobank-runtime:local .
```

Run the image with a persistent data directory:

```sh
docker volume create anobank-data

docker run -d \
  --name anobank-runtime \
  --restart unless-stopped \
  -p 25577:25577/tcp \
  -e SERVER_PORT=25577 \
  -e PAPERPROXY_HAPROXY_PROTOCOL=false \
  -e DISCORD_TOKEN=YOUR_BOT_TOKEN \
  -e DISCORD_CLIENT_ID=YOUR_APPLICATION_ID \
  -e DISCORD_GUILD_ID=YOUR_GUILD_ID \
  -v anobank-data:/home/container \
  anobank-runtime:local
```

Replace `25577` with the allocated port. The container requires `SERVER_PORT`; it does not silently fall back to a hard-coded public port.

The first startup creates `/home/container/velocity.toml` from PaperProxy's default configuration. That file, the `plugins/` directory, the bot's `data/` directory and logs live under `/home/container` and should be persisted.

## Pterodactyl-style hosts

Select the image:

```text
ghcr.io/dewanteam/capture-c:latest
```

Set the startup command to:

```sh
/opt/anobank/bin/entrypoint.sh
```

Make sure the allocated Minecraft port is exposed to the container and supplied as `SERVER_PORT`. The image does not require a custom Java egg, but the provider must allow the custom Docker image, its startup command and the required TCP allocation.

The GHCR package is intended to remain **Private**. Configure the hosting provider's private-registry credentials with a token that has `read:packages` access before pulling the image. Do not publish the package publicly unless anonymous pulls are intentionally desired.

## Configuration

All settings below are environment variables. Secrets belong in the hosting panel's environment settings, never in Git.

| Variable | Default | Purpose |
|---|---|---|
| `SERVER_PORT` | Required | Public allocation assigned by the host |
| `PAPERPROXY_BIND_ADDRESS` | `0.0.0.0` | Interface PaperProxy listens on |
| `PAPERPROXY_HAPROXY_PROTOCOL` | `false` | Enable HAProxy PROXY protocol v1/v2 decoding; requires upstream source-IP filtering |
| `JAVA_XMS` | `256M` | PaperProxy initial heap |
| `JAVA_XMX` | `1200M` | PaperProxy maximum heap |
| `ENABLE_DISCORD_BOT` | Auto | Starts the bot when `DISCORD_TOKEN` is set; can be forced to `true` or `false` |
| `DISCORD_TOKEN` | — | Discord bot token |
| `DISCORD_CLIENT_ID` | — | Discord application ID |
| `DISCORD_GUILD_ID` | — | Discord server ID |
| `ANOBANK_DB_PATH` | `/home/container/data/anobank.sqlite` | Persistent SQLite database |
| `MOTD_WORKER_URL` | — | Cloudflare MOTD Worker base URL |
| `MOTD_WORKER_TOKEN` | — | Bot-to-Worker moderation token |
| `MOTD_PUBLISH_TOKEN` | — | Bot-to-Worker publishing token |
| `INSTALL_SUPERPOWER_PLUGIN` | `false` | Copies the optional SuperpowerPlugin JAR into `plugins/` on first installation |

The PaperProxy configuration file is `/home/container/velocity.toml`. On every container start, the image applies the allocated bind address/port and the `PAPERPROXY_HAPROXY_PROTOCOL` setting from the environment.

### TCPShield and direct connections

The default is `PAPERPROXY_HAPROXY_PROTOCOL=false`. This accepts ordinary Minecraft TCP connections, including direct connections to the hosting allocation. For TCPShield traffic, turn TCPShield's external PROXY Protocol v2 option **off** as well; without PROXY metadata, PaperProxy sees the TCPShield edge IP instead of the original player IP.

To preserve original player IPs, you may set `PAPERPROXY_HAPROXY_PROTOCOL=true` and enable TCPShield PROXY Protocol v2. **Only do this when the hosting provider has an ingress firewall (or equivalent upstream ACL) restricting the public allocation to TCPShield's official source CIDRs.** PaperProxy's native decoder parses PROXYv1/v2 but does not authenticate the sender address. Without an upstream allowlist, any direct client could forge the forwarded player IP.

With PROXY mode off, players can use the ordinary direct allocation as a fallback if the TCPShield-protected domain becomes unavailable because of a bandwidth limit. This bypasses TCPShield's DDoS protection, so keep the direct address private and share it only when necessary. With PROXY mode on, headerless direct joins do not work.

This design intentionally removes the custom multiplexer. One listener cannot safely accept both PROXYv2 TCPShield connections and ordinary headerless direct connections at the same time.

### Memory

The default PaperProxy heap is 2 GiB. The Discord bot also consumes memory, and Java needs additional native/metaspace/thread memory outside `-Xmx`.

The default is `JAVA_XMS=256M` and `JAVA_XMX=1200M`, intended as a conservative starting point for a 2 GiB container running both PaperProxy and Node.js. Monitor actual container memory before increasing it. Both programs share the same CPU, RAM and storage limit.

## Discord bot

The existing bot remains in `discord-bot/`. It runs on Node.js 22 and uses SQLite under the persistent data folder.

Required when enabled:

- `DISCORD_TOKEN`
- `DISCORD_CLIENT_ID`
- `DISCORD_GUILD_ID`

The bot uses the existing MOTD suggestion, voting, moderation and Starboard implementation. Its Worker tokens and URL are optional only if the corresponding Worker features are not used.

## Cloudflare MOTD Worker

`motd-worker/` remains a separate Cloudflare Worker. It uses Cloudflare AI and Workers KV bindings, so it is **not** launched as a normal Node process inside this container.

Deploy it separately with Wrangler from `motd-worker/`. Keep its moderation, publish and runtime tokens in Cloudflare secrets and the relevant host environment variables.

## Optional SuperpowerPlugin

The existing `SuperpowerPlugin` source remains a separately buildable Paper/Purpur + PaperProxy plugin. It is not required for the PaperProxy or Discord bot processes.

To seed it into a new persistent `plugins/` folder, set:

```text
INSTALL_SUPERPOWER_PLUGIN=true
```

The image only copies it when the target JAR does not already exist, so an administrator's installed version is preserved.

Build it independently with:

```sh
./gradlew --no-daemon clean build
```

Output: `build/libs/SuperpowerPlugin.jar`.

## CI and image publishing

GitHub Actions:

1. Runs Discord bot and MOTD Worker tests.
2. Builds the optional SuperpowerPlugin with Java 25.
3. Builds and validates the BushSMP resource pack.
4. Builds the Docker image and publishes it to `ghcr.io/dewanteam/capture-c` from `main`.
5. Publishes the optional plugin JAR and resource pack to the rolling GitHub Release.

There is no SFTP deployment and no Manager JAR release.

## Repository layout

- `Dockerfile`, `docker/`, `scripts/`: combined runtime and process supervision.
- `discord-bot/`: Node.js Discord bot.
- `motd-worker/`: separate Cloudflare Worker.
- `src/`: optional SuperpowerPlugin source.
- `scripts/build_bushsmp_pack.py`: resource-pack builder.
- `.github/workflows/deploy.yml`: CI, container publishing and release.

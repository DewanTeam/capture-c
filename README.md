# ANOBank Runtime

A single Docker image runs PaperProxy on the hosting panel's allocated Minecraft TCP port and the ANOBank Discord bot as a separate Node.js process in the same container.

PaperProxy binds to the Falix-provided PORT (or SERVER_PORT on other hosts). There is no ANOBank Java Manager, public gateway, Limbo process or custom Minecraft multiplexer in this runtime.

## Runtime layout

```text
Docker container
├── Java 25: PaperProxy
├── Node.js 22: ANOBank Discord bot
└── supervisord + tini: process lifecycle
```

PaperProxy is downloaded from its upstream GitHub release and checksum-verified during the image build. The pinned version is 1.2.6-BETA.

## Build and run

```sh
docker build -t anobank-runtime:local .
docker volume create anobank-data

docker run -d \
  --name anobank-runtime \
  --restart unless-stopped \
  -p 25577:25577/tcp \
  -e SERVER_PORT=25577 \
  -e DISCORD_TOKEN=YOUR_BOT_TOKEN \
  -v anobank-data:/home/container \
  anobank-runtime:local
```

Replace 25577 with the allocated port. SERVER_PORT is for local Docker or hosts that use that name; Falix supplies its allocation through PORT automatically.

The first startup creates /home/container/config/anobank.json. That file, velocity.toml, plugins/, the bot's SQLite database and logs live under /home/container and should be persisted.

## Falix setup

Use this image:

```text
ghcr.io/dewanteam/capture-c:latest
```

**Select the image's own command. Do not replace it with npm start.** The image command invokes /opt/anobank/bin/entrypoint.sh, which configures and supervises both PaperProxy and the Discord bot.

Falix supplies the allocated port as PORT. Do not create a manual PORT environment variable. The image binds PaperProxy to that allocation.

The GHCR package is intended to remain Private. Configure Falix's private-registry credentials with a token that has read:packages access. Do not put the registry token in application environment variables.

## Configuration file

The image creates /home/container/config/anobank.json on first startup. Edit it through the hosting panel's file manager. These are normal settings, not secrets:

| Config key | Default | Purpose |
|---|---:|---|
| discord.enabled | false | Enable the bot after filling in its IDs and adding DISCORD_TOKEN |
| discord.clientId | empty | Discord application ID |
| discord.guildId | empty | Discord server ID |
| motd.workerUrl | empty | Deployed Cloudflare Worker base URL |
| motd.moderatorRoleIds | [] | Additional moderator role IDs |
| motd.submissionCooldownMs | 3600000 | Cooldown in #motd-suggestions only |
| motd.approvalUpvotes | 5 | Upvotes required before moderator review |
| starboard.threshold | 3 | Reactions needed for Starboard import |
| starboard.emoji | ⭐ | Starboard reaction |
| starboard.sourceChannelIds | existing #chat-chit ID | JSON array of channel ID strings |
| paperproxy.bindAddress | 0.0.0.0 | Listener bind address |
| paperproxy.haproxyProtocol | false | Enable HAProxy PROXY protocol decoding |
| java.xms | 256M | PaperProxy initial heap |
| java.xmx | 1200M | PaperProxy maximum heap |
| plugins.installSuperpowerPlugin | false | Copy optional plugin JAR on first installation |
| database.path | /home/container/data/anobank.sqlite | Persistent SQLite database path |

The Discord bot is disabled by default so PaperProxy can start before the bot has been configured. To enable it, set discord.enabled to true, fill in clientId and guildId, add DISCORD_TOKEN in Falix's secret environment variables, then restart the app.

## Falix environment secrets

Only these values belong in the application's environment:

| Variable | Required? | Purpose |
|---|---|---|
| DISCORD_TOKEN | When discord.enabled=true | Private Discord bot token |
| MOTD_WORKER_TOKEN | When using MOTD moderation | Secret shared with the Cloudflare Worker |
| MOTD_PUBLISH_TOKEN | When using MOTD publishing | Secret shared with the Cloudflare Worker |

Falix injects PORT automatically. GHCR credentials are configured separately in registry sign-in. Discord application/server IDs and all tuning options belong in anobank.json, not environment variables.

The config file is validated at startup. Invalid values stop startup with a specific error instead of silently applying guessed settings. Back up anobank.json before replacing the persistent volume.

## TCPShield and direct connections

The default is paperproxy.haproxyProtocol=false. This accepts ordinary Minecraft TCP connections, including direct connections to the hosting allocation. For TCPShield traffic, turn TCPShield's external PROXY Protocol v2 option off as well; without PROXY metadata, PaperProxy sees the TCPShield edge IP instead of the original player IP.

To preserve original player IPs, set paperproxy.haproxyProtocol=true and enable TCPShield PROXY Protocol v2 only when the host has an ingress firewall restricting the public allocation to TCPShield's official source CIDRs. PaperProxy parses PROXYv1/v2 but does not authenticate the sender address. Without an upstream allowlist, direct clients could forge forwarded player IPs.

With PROXY mode off, the ordinary direct allocation can be used as a fallback if the TCPShield-protected domain becomes unavailable. This bypasses TCPShield's DDoS protection, so keep the direct address private. With PROXY mode on, headerless direct joins do not work.

This design removes the custom multiplexer: one listener cannot safely accept both PROXYv2 and ordinary headerless connections at the same time.

## Memory

The default PaperProxy heap is 256M initial and 1200M maximum. The Discord bot also consumes memory, and Java needs native/metaspace/thread memory outside -Xmx. These are starting values for a 2 GiB container; monitor actual usage before increasing them.

## Discord bot and Cloudflare Worker

Run /anobank setup after enabling the bot and inviting it with the required permissions. The one-hour default cooldown applies only to #motd-suggestions; normal chat is untouched.

The Cloudflare Worker in motd-worker/ is deployed separately with Wrangler. Put its public URL in motd.workerUrl in anobank.json and its moderation/publishing tokens in Falix's secret environment variables. The Worker is not launched inside this container.

## Optional SuperpowerPlugin

Set plugins.installSuperpowerPlugin to true in anobank.json to copy the optional plugin JAR into a new plugins/ folder. An already installed JAR is preserved.

## CI and repository layout

GitHub Actions tests the Discord bot and MOTD Worker, builds the optional SuperpowerPlugin, validates the BushSMP resource pack, and publishes the Docker image and rolling release from main.

- Dockerfile, docker/, scripts/: combined runtime and supervision.
- config/default-anobank.json: first-boot configuration template.
- discord-bot/: Node.js Discord bot.
- motd-worker/: separate Cloudflare Worker.
- src/: optional SuperpowerPlugin source.

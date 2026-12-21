# ANOBank PaperProxy Manager

This is a **separate standalone executable JAR**. The hosting panel runs this process as the container's main process. It is not loaded as a Paper or Velocity plugin.

Build output: `manager/build/libs/ANOBank-PaperProxy-Manager.jar`.

## Runtime topology

- Public listener: the hosting panel's allocated port, read from `SERVER_PORT` first and `server-port` as a fallback.
- PaperProxy: `127.0.0.1:25565`, working directory `/home/container/paperproxy`.
- Limbo: `127.0.0.1:30000`, working directory `/home/container/limbo`; started on demand after PaperProxy failover by default.
- PaperProxy JAR: `/home/container/paperproxy.jar`.
- Limbo JAR: `/home/container/limbo.jar`.
- PaperProxy plugins: `/home/container/paperproxy/plugins/`.

The gateway prefers PaperProxy when its route is enabled and the local port accepts a connection. When PaperProxy is stopped, starting, or unreachable, the gateway requests a Limbo start and waits for its local listener before relaying the player stream. Limbo is not auto-started unless explicitly configured. It is stopped 45 seconds after its last active fallback relay closes; a new fallback connection cancels the pending stop. If TCPShield Proxy Protocol v2 is disabled, set `anobank.manager.gateway.tcpshield-auto-fetch=false` and leave `anobank.manager.gateway.tcpshield-cidrs` empty; the gateway accepts ordinary TCP and the upstream TCPShield edge address is all it can see for proxied connections. If v2 is enabled on the TCPShield backend set, configure `https://tcpshield.com/v4/` as shown above so the manager downloads the current official CIDRs at startup and can verify and consume the incoming v2 header. The download is refreshed each time the manager starts.

## Hosting panel main process

Run the standalone manager from `/home/container`:

```sh
java -jar ANOBank-PaperProxy-Manager.jar
```

The Manager uses the host's existing public allocation automatically. In the TCPShield backend set, point to the container's **public allocation hostname or IP and allocated port** (for example, `hostname:26376` only when that is the assigned allocation). Do not use the internal PaperProxy address `127.0.0.1:25565` as the TCPShield origin. A hostname is acceptable when TCPShield can resolve it.

- Public port: `SERVER_PORT` environment variable first, then vanilla `server-port` from `server.properties`.
- Bind address: vanilla `server-ip` from `server.properties`; if blank, `SERVER_IP`; if both are blank, `0.0.0.0` (all container interfaces).

Do not configure a separate `anobank.manager.gateway.port` or `anobank.manager.gateway.bind`. The panel allocation is the gateway listener. PaperProxy and Limbo continue using their separate internal loopback ports.

The manager never creates, edits, deletes, or rewrites `server.properties`.

## Configuration in server.properties

Add the settings you need to the container's existing `server.properties`. Do not delete the file; the hosting panel may regenerate it.

```properties
# Public listener port/address are read from the host allocation and server.properties.
# SERVER_PORT wins over server-port; server-ip is used for the bind address.
# Do not add an anobank.manager.gateway.port or anobank.manager.gateway.bind setting.

# Manager console log: /home/container/logs/latest.txt.
# Previous runs and 16 MiB rotations are gzipped under logs/archive and deleted after 7 hours.
anobank.manager.log-retention-hours=7

# Internal services.
anobank.manager.gateway.paperproxy-host=127.0.0.1
anobank.manager.gateway.paperproxy-port=25565
anobank.manager.gateway.limbo-host=127.0.0.1
anobank.manager.gateway.limbo-port=30000

# Start PaperProxy automatically; Limbo starts only if the gateway needs failover.
anobank.manager.paperproxy.auto-start=true
anobank.manager.limbo.auto-start=false
anobank.manager.paperproxy.auto-restart=true
anobank.manager.limbo.auto-restart=true

# Heap defaults; PaperProxy's custom paperproxy/start.sh remains authoritative.
anobank.manager.paperproxy.xms=128M
anobank.manager.paperproxy.xmx=768M
anobank.manager.limbo.xms=64M
anobank.manager.limbo.xmx=256M

# Use the branch to install from during development. Change to main after PR #1 is merged.
anobank.manager.companion.branch=feature/superpower-plugin

# Enable this only when TCPShield PROXY Protocol v2 is enabled on the backend set.
# The Manager automatically fetches the official IPv4 CIDRs from https://tcpshield.com/v4/.
anobank.manager.gateway.tcpshield-auto-fetch=true
anobank.manager.gateway.tcpshield-cidrs=
#
# Optional: add manually maintained trusted CIDRs, comma-separated, without quotation marks.
# anobank.manager.gateway.tcpshield-cidrs=198.178.119.0/24,104.234.6.0/25
#
# If TCPShield PROXY Protocol v2 is OFF, disable auto-fetch and leave the CIDR list empty:
# anobank.manager.gateway.tcpshield-auto-fetch=false
# anobank.manager.gateway.tcpshield-cidrs=

```

Equivalent settings can be provided as JVM arguments, for example:

```sh
java -Danobank.manager.companion.branch=main -jar ANOBank-PaperProxy-Manager.jar
```

With TCPShield Proxy Protocol **OFF**, set `anobank.manager.gateway.tcpshield-auto-fetch=false` and leave `anobank.manager.gateway.tcpshield-cidrs=` empty. The gateway accepts ordinary TCP and does not expect a PROXY v2 header. For traffic that passes through TCPShield without v2 metadata, the gateway cannot recover the player's original IP; it sees the TCPShield edge address. Direct-to-gateway clients still have their real socket IP.

If you enable TCPShield PROXY Protocol v2, automatic mode fetches the official IPv4 ranges at startup. The `/v4/` endpoint does not provide IPv6 ranges; add any required IPv6 ranges manually. Trusted peers must send valid PROXYv2 TCP headers; missing or malformed headers are rejected. Untrusted sources attempting to send a PROXY header are also rejected. Do not use guessed or stale ranges.

## PaperProxy configuration

The gateway sends a normalized PROXY v1 header to PaperProxy for ordinary direct clients and verified TCPShield-v2 clients. Therefore PaperProxy's listener must accept PROXY protocol even when TCPShield's own Proxy Protocol toggle is OFF. In `velocity.toml`, keep:

```toml
haproxy-protocol = true
player-info-forwarding-mode = "none"
```

This `haproxy-protocol` setting is only for the local Manager-to-PaperProxy hop. It is not TCPShield's Proxy Protocol setting and it does not enable Velocity modern player-info forwarding. Keep the listener bound to `127.0.0.1:25565` so clients use the public gateway.

## Single-file command journal

The one user-editable command/output file is:

`/home/container/manager-console.txt`

Append commands at the end of the file, each on its own line and beginning with `> `:

```text
> help
> status
> status paperproxy
> status limbo
> start paperproxy
> stop limbo
> restart paperproxy 10
> restart limbo 5
> gateway status
> gateway limbo
> gateway paperproxy
> proxy version
> limbo version
> update companion
```

The manager appends results to that same file as lines beginning with `| [timestamp]`. Refresh the file in the HidenCloud file manager to read the latest output.

A small hidden `.manager-console.cursor` file stores the read offset and prefix hash so restarting the manager does not replay previous commands. It is internal bookkeeping only; do not edit or delete it manually. If the main journal is replaced or truncated, the manager treats existing content as history and does not replay it. Use only the documented allow-listed commands; arbitrary shell execution is not available through the journal.

- `> restart paperproxy [seconds]` sends PaperProxy's `pp restart <seconds>` command when it is already running; default delay is 10 seconds.
- `> stop limbo` sends Limbo's built-in `stop` command and waits for its graceful exit before using process termination as a fallback.
- `> restart limbo [seconds]` sends `stop`, waits for Limbo to exit, then starts it after the requested delay (default 10 seconds).
- `> proxy <command>` and `> limbo <command>` send console commands to the selected process and append any promptly emitted output to the journal.
- `> update companion` explicitly clones the configured GitHub branch, runs `./gradlew clean build`, verifies the universal plugin JAR contains both Paper and Velocity descriptors, backs up the current plugin, and replaces it. It then restarts PaperProxy; if the operation fails after replacement, the manager attempts to restore the backup and restart the previous plugin.

The manager does not automatically pull or build updates at startup. The update command temporarily drains PaperProxy and new connections fall back to Limbo while the build runs.

## Limbo stop command

The manager uses Limbo's built-in `stop` console command. The official LOOHP Limbo source implements it through `Limbo.getInstance().stopServer()`. The manager waits for the process to exit and only terminates it if the graceful stop does not finish.

## TCPShield notes

TCPShield Proxy Protocol v2 is optional. Leave it OFF and keep the trusted CIDR list empty until you decide that original client-IP forwarding through TCPShield is needed. Without v2, the actual client IP is unavailable to the shared gateway for traffic that came through TCPShield. With v2, the gateway authenticates the header source by CIDR; the PROXY header itself is not cryptographic authentication.

Because direct-to-gateway domains are also allowed, do not add a blanket firewall rule that blocks all non-TCPShield clients at this shared listener. The gateway accepts ordinary direct connections without trusting client-supplied PROXY metadata. The separate `player-info-forwarding-mode = "none"` setting remains unchanged.

## Discord control

JDA slash commands are not included in this build. The file journal is the current supported remote control surface. Its command dispatcher is isolated so a future Discord adapter can call the same allow-listed operations instead of introducing another process-control implementation.

## 2 GB host profile

The manager-generated PaperProxy start script now defaults to `-Xms128M -Xmx768M`. It only migrates the previous manager-generated default; administrator-customized `paperproxy/start.sh` files are preserved. Limbo defaults to `-Xms64M -Xmx256M`, starts on demand after failover, and stops 45 seconds after its last active fallback relay closes. These are heap caps, not a guarantee of total process memory: native memory, metaspace, thread stacks, the OS, and the host panel still need headroom. Monitor actual process RSS and adjust conservatively.

Set `anobank.manager.limbo.auto-start=true` only if you deliberately want Limbo running continuously.

## Limits

- This manager is intended to be the HidenCloud main process and should run only once for this container.
- It expects PaperProxy's service jar and Limbo jar at the paths listed above.
- The manager has no web panel or arbitrary shell executor.
- The manager/PROXY gateway has been compiled and reviewed, but must be tested on the actual HidenCloud port assignment and PaperProxy version before production use.

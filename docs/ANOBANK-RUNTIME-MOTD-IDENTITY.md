# Historical ANOBank runtime, moderation, and player identity decisions

> **Historical architecture note:** The runtime and Limbo lifecycle section below describes the retired ANOBank Manager design. It is not the current deployment guide. The current Docker runtime runs PaperProxy and the Node.js Discord bot directly; it does not use the Manager or Limbo. Follow the repository [README](../README.md) for current deployment instructions.

## Historical Manager runtime layout (superseded)

Keep ANOBank Manager as the host process and PaperProxy/Limbo as separately managed processes for now. PaperProxy and Limbo are not currently lifecycle-safe libraries: they own console loops, shutdown hooks, and process-exit paths. A classloader boundary does not catch `System.exit`, and a bytecode guard alone does not replace their startup/shutdown APIs.

This revision keeps PaperProxy as the auto-start service, starts Limbo only when the gateway actually needs the failover backend, stops it 45 seconds after the last fallback connection closes, and lowers the manager-generated default heap caps. The generated PaperProxy script uses 128 MB initial / 768 MB maximum heap; Limbo uses 64 MB / 256 MB. Existing custom `paperproxy/start.sh` files are preserved. These are heap settings only; native memory and OS use must still be monitored.

A future single-JVM design should wait until both upstream projects expose explicit `start(HostContext)`, `stop()`, and termination-future APIs that never call `System.exit`, never own the host console, and do not register their own JVM shutdown hooks. Do not publish third-party source into this public repository.

## MOTD suggestions

The Cloudflare Worker under `motd-worker/` is only the AI moderation/rewrite API. A separate Discord bot must own channel IDs, per-user submission cooldowns, voting, Starboard mirroring, review controls, and the final MOTD update. Normal chat channels have no MOTD submission cooldown and must not be sent to the model.

AI output is a suggestion. Keep the original, cleaned text, votes, moderator state, and author metadata. A human moderator must approve any text before it becomes a public MOTD. Model confidence/probability should not be invented, and model output cannot guarantee compliance with Minecraft's guidelines.

## Player identity and bans

Do not use an unsigned plugin message as a trusted identity source. A backend must accept forwarded address/identity data only when it can authenticate the proxy as sender and bind the data to the exact login session.

For a backend that is proxy-only, evaluate PaperGuard's signed forwarding mode and its backend plugin. It intentionally rejects direct backend connections, so it does not fit a backend where direct-to-backend joins are meant to remain available.

For a backend that permits direct joins and must keep `player-info-forwarding-mode = "none"`, implement a SuperpowerPlugin bridge only after the message protocol is designed: per-server shared secret, HMAC over a canonical payload, timestamp/nonce, player UUID/name, original address, backend target, and session binding. The backend must verify MAC + timestamp + nonce, consume each nonce once, and discard stale or mismatched messages. The forwarded IP should be stored separately from Bukkit's socket address. Do not treat IP as a permanent player identity: cracked/offline usernames can change, and IP bans can affect shared households. A network ban database keyed by authenticated network-account/session identity is more reliable than username-only bans.

TCPShield Proxy Protocol v2 is a separate, optional way to transport the real client address from the TCPShield edge to the gateway. With it OFF, the gateway cannot recover the original address for traffic arriving through TCPShield. This has no relationship to Velocity's `modern` forwarding mode. The backend forwarding preference remains `none`.

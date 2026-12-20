# ANOBank MOTD Guard

A Cloudflare Worker that moderates MOTD candidates, rewrites unsafe-but-salvageable suggestions, stores the human-approved live MOTD, and serves it to PaperProxy. It never processes ordinary Minecraft/Discord chat.

## Flow

1. The Discord bot enforces a per-user cooldown only in `#motd-suggestions`.
2. The bot sends only MOTD submissions or Starboard candidates to `POST /v1/motd/moderate`.
3. Llama Guard 3 classifies the text. Safe text is returned unchanged. Unsafe text is offered to GLM-4.7 Flash for a neutral rewrite and then classified again.
4. Unclear content, failed rewrites and AI errors return `review`; no raw unreviewed content is shown publicly.
5. A moderator approves a candidate in the private Discord review channel.
6. `POST /v1/motd/publish` performs a final safety classification and writes the approved text to Workers KV. If the check fails, the live MOTD does not change.
7. PaperProxy's SuperpowerPlugin polls `GET /v1/motd/current` and replaces the server-list MOTD using a cached value. No network request is made during a Minecraft ping.

## Deploy

From this directory, authenticate with Wrangler and deploy:

```sh
npx wrangler login
npx wrangler secret put MOTD_WORKER_TOKEN
npx wrangler secret put MOTD_PUBLISH_TOKEN
npx wrangler secret put MOTD_RUNTIME_TOKEN
npx wrangler deploy
```

Wrangler automatically provisions the `MOTD_STORE` KV namespace on first deploy and writes its ID to `wrangler.toml`. Review the diff and commit the generated ID after deploying.

Use separate long random values for all three tokens. The Discord bot receives the moderation and publishing tokens; the PaperProxy process receives only the runtime token. Never put these values in Git.

## API

- `GET /health`: unauthenticated health check.
- `POST /v1/motd/moderate`: requires `MOTD_WORKER_TOKEN`; JSON `{"text":"..." }`.
- `POST /v1/motd/publish`: requires `MOTD_PUBLISH_TOKEN`; JSON `{"text":"...","approvedBy":"discord-user-id"}`. The final text is classified again before it is saved.
- `GET /v1/motd/current`: requires `MOTD_RUNTIME_TOKEN`; returns current MOTD as plain text or HTTP 204 when no MOTD has been published.

## Runtime environment

Set these on the PaperProxy process (or on ANOBank Manager so its child process inherits them):

- `ANOBANK_MOTD_CURRENT_URL=https://<worker-host>/v1/motd/current`
- `ANOBANK_MOTD_RUNTIME_TOKEN=<runtime-token>`

The proxy plugin caches the last valid response, so temporary Worker outages do not blank the displayed MOTD. It polls at startup and every 30 seconds. Without a valid token/URL, the configured PaperProxy MOTD remains unchanged.

## Important

The Worker is a filtering aid, not a guarantee that Mojang will approve any particular MOTD. Human review remains mandatory.

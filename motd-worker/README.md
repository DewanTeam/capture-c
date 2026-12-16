# ANOBank MOTD Guard

A Cloudflare Worker API for moderating and rephrasing **MOTD suggestions only**. It is not a Discord bot and does not read Discord messages or post to channels. The Discord bot should call this API only after a player submits a suggestion in the dedicated MOTD channel.

## Flow

1. The Discord bot enforces the per-user submission cooldown in the MOTD suggestion channel.
2. The bot sends the submitted text to `POST /v1/motd/moderate`.
3. Llama Guard 3 classifies the text.
4. Safe text is returned unchanged. Unsafe text is offered to GLM-4.7 Flash for a neutral rewrite, then classified again.
5. Every result requires a human moderator approval before it can become the live MOTD. If the model errors, returns an unclear result, or cannot produce a safe rewrite, the Worker returns `review` and no text.

Regular chat channels such as `#chit-chat` must not call this Worker and must not inherit the MOTD-submission cooldown.

## Deploy

Install Wrangler and authenticate to your Cloudflare account.

```sh
cd motd-worker
npx wrangler secret put MOTD_WORKER_TOKEN
npx wrangler deploy
```

The secret must be a long random token. Store the same token in the Discord bot's environment as `MOTD_WORKER_TOKEN`; never commit it. The Worker has an AI binding named `AI` in `wrangler.toml`.

## API

`GET /health` returns a health response.

`POST /v1/motd/moderate` requires:

```http
Authorization: Bearer <MOTD_WORKER_TOKEN>
Content-Type: application/json
```

Request:

```json
{ "text": "Player-submitted MOTD suggestion" }
```

Possible decisions are `allow` (original considered safe), `rewrite` (rewritten candidate passed a second classification), and `review` (unclear, rewrite failed its re-check, or inference unavailable). All decisions return `requiresHumanApproval: true`.

## Discord-side behavior to implement

- Dedicated `#motd-suggestions` channel, separate from ordinary chat.
- Per-user submission cooldown only in that channel. Do not apply it to `#chit-chat`.
- Track one vote per Discord user per suggestion using reactions.
- When a configurable vote threshold is reached, mirror the suggestion to `#starboard` and mark it eligible for moderator review. A Starboard post must not directly overwrite the server MOTD.
- Keep the original text, cleaned candidate, submitter ID, source message ID, vote count, and moderation state. Never discard the original.
- Store Discord bot credentials as environment secrets, not in source control.

The Worker does not promise that Mojang will approve a given MOTD. It is a filtering aid, not a substitute for moderation and the Minecraft Usage Guidelines.

## Resource use and privacy

The Worker runs on Cloudflare and consumes no RAM on the Minecraft host. It makes one classification call for safe messages and up to three calls for an unsafe suggestion. Submit MOTD candidates only, not every message in general chat. The Worker does not log or persist the submitted text. Configure provider-side limits and keep the bot's per-user cooldown.

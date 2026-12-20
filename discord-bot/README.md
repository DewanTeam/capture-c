# ANOBank Bot

Discord-side MOTD suggestions, community voting, Starboard mirroring and moderator publishing for the ANOBank Minecraft network.

## What it does

- `/anobank setup` creates `#motd-suggestions`, `#starboard`, and a private `#motd-review` under an ANOBank category.
- The one-hour default submission cooldown applies only to messages in `#motd-suggestions`. It does not apply to `#chit-chat` or other normal chat.
- MOTD suggestions are removed from the public channel before the text is sent to the moderation Worker. Original text is stored in the bot's private SQLite database; only a safe candidate is shown publicly.
- Players can upvote/downvote. Reaching the configured upvote threshold moves the item into the private moderator queue.
- Starboard reactions in the configured source channels are checked after the star threshold. A safe or rewritten candidate is mirrored to `#starboard` and automatically becomes a separate MOTD vote card.
- Uncertain/unsafe-to-rewrite content is kept out of public embeds and sent to the private moderator queue.
- Only a moderator can approve/reject. Publishing is re-classified by the Worker before it updates the live MOTD.
- All cooldowns, votes and suggestion state survive a bot restart via SQLite.

## Setup

Use Node.js 22.13 or newer.

1. Create a Discord application and bot, invite it to the target guild with `bot` and `applications.commands` scopes.
2. In the Developer Portal, enable the privileged **Message Content Intent**. The bot needs it to read submitted MOTDs and source messages for Starboard. Also enable Server Members only if your guild's bot configuration requires role resolution.
3. Give the bot View Channels, Send Messages, Read Message History, Embed Links, Manage Messages, Manage Channels and Use Application Commands. Manage Channels is required only for `/anobank setup`.
4. Copy `.env.example` to `.env`, fill in the Discord token, application ID, guild ID and Worker tokens. Do not commit `.env`.
5. Configure Cloudflare Worker secrets and deploy `../motd-worker` (see that directory's README).
6. Install and run:

```sh
npm install
npm test
npm start
```

7. Run `/anobank setup` in the target guild.

## Configuration

- `MOTD_SUBMISSION_COOLDOWN_MS`: default 3,600,000 (60 minutes), used only for direct player submissions.
- `MOTD_APPROVAL_UPVOTES`: default 5 votes before moderator review.
- `STARBOARD_THRESHOLD`: default 3 ⭐ reactions.
- `STARBOARD_SOURCE_CHANNEL_IDS`: comma-separated message-source channels; defaults to the known `#chat-chit` channel.
- `STARBOARD_EMOJI`: default ⭐.
- `MODERATOR_ROLE_IDS`: additional roles that can approve/reject. Discord administrators and members with Manage Server are also allowed.
- `ANOBANK_DB_PATH`: persistent SQLite file path.

## Security and limits

- No bot token or Worker token belongs in source control.
- Ordinary chat is not sent to AI, modified, deleted, or rate-limited by this bot.
- Only MOTD submissions and qualifying Starboard candidates are moderated.
- The bot is fail-closed if the Worker is unavailable.
- AI is not a guarantee of Mojang policy compliance. A human moderator must approve each live MOTD.
- Keep the SQLite database and backups private: it includes original player-submitted text and Discord IDs.

# ANOBank Bot

Discord-side MOTD suggestions, community voting, Starboard mirroring and moderator publishing for the ANOBank Minecraft network.

## Setup

Use Node.js 22.13 or newer.

1. Create a Discord application and bot, then invite it with the bot and applications.commands scopes.
2. Enable the privileged Message Content Intent in the Developer Portal.
3. Give the bot View Channels, Send Messages, Read Message History, Embed Links, Manage Messages, Manage Channels and Use Application Commands. Manage Channels is required only for /anobank setup.
4. Edit /home/container/config/anobank.json (created automatically on first container start). Fill in discord.clientId and discord.guildId, then set discord.enabled to true.
5. Supply DISCORD_TOKEN through the process environment. Do not put tokens in the JSON config or commit them.
6. Set motd.workerUrl in the JSON config and supply MOTD_WORKER_TOKEN and MOTD_PUBLISH_TOKEN through the environment after deploying the Worker.
7. Run /anobank setup in the target guild.

## Configuration file

The runtime reads /home/container/config/anobank.json. It stores all non-secret settings: Discord IDs and enabled state, moderator role IDs, MOTD URL/cooldown/upvote count, Starboard threshold/emoji/source channels, database path, PaperProxy settings, Java memory and optional plugin installation.

## Environment secrets

- DISCORD_TOKEN: required when discord.enabled=true.
- MOTD_WORKER_TOKEN: secret for moderation requests to the Cloudflare Worker.
- MOTD_PUBLISH_TOKEN: secret for publishing an approved MOTD.

## Safety and operation

- No bot token or Worker token belongs in source control or the JSON config.
- Ordinary chat is not sent to AI, modified, deleted or rate-limited by this bot.
- Only MOTD submissions and qualifying Starboard candidates are moderated.
- The bot fails closed if the Worker is unavailable. A human moderator must approve each live MOTD.
- Keep SQLite and backups private: they include original player-submitted text and Discord IDs.

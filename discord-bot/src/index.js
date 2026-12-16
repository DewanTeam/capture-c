import "dotenv/config";
import crypto from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Partials,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder
} from "discord.js";
import { Store } from "./store.js";
import { ModerationClient } from "./moderation.js";

const required = ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID"];
for (const name of required) {
  if (!process.env[name]) throw new Error(`Missing required environment variable: ${name}`);
}
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const DB_PATH = process.env.ANOBANK_DB_PATH || "./data/anobank.sqlite";
const COOLDOWN_MS = boundedInt(process.env.MOTD_SUBMISSION_COOLDOWN_MS, 3_600_000, 0, 30 * 86_400_000);
const APPROVAL_UPVOTES = boundedInt(process.env.MOTD_APPROVAL_UPVOTES, 5, 1, 1000);
const STARBOARD_THRESHOLD = boundedInt(process.env.STARBOARD_THRESHOLD, 3, 1, 1000);
const STARBOARD_EMOJI = process.env.STARBOARD_EMOJI || "⭐";
const SOURCE_CHANNEL_IDS = new Set(
  (process.env.STARBOARD_SOURCE_CHANNEL_IDS || "1129744809259712616")
    .split(",").map(value => value.trim()).filter(Boolean)
);
const MODERATOR_ROLE_IDS = new Set(
  (process.env.MODERATOR_ROLE_IDS || "").split(",").map(value => value.trim()).filter(Boolean)
);

function boundedInt(raw, fallback, min, max) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

const store = new Store(DB_PATH);
const moderation = new ModerationClient({
  baseUrl: process.env.MOTD_WORKER_URL,
  moderationToken: process.env.MOTD_WORKER_TOKEN,
  publishToken: process.env.MOTD_PUBLISH_TOKEN
});
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

const commands = [
  new SlashCommandBuilder()
    .setName("anobank")
    .setDescription("Configure ANOBank community features")
    .addSubcommand(command => command.setName("setup").setDescription("Create the MOTD, Starboard and moderator channels"))
    .addSubcommand(command => command.setName("status").setDescription("Show ANOBank bot configuration"))
    .setDMPermission(false)
    .toJSON()
];

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationGuildCommands(process.env.DISCORD_CLIENT_ID, GUILD_ID), { body: commands });
}

function isModerator(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const roleIds = interaction.member?.roles?.cache?.keys?.() ?? [];
  for (const roleId of roleIds) if (MODERATOR_ROLE_IDS.has(roleId)) return true;
  return false;
}

async function setupChannels(guild) {
  const existingCategory = guild.channels.cache.find(
    channel => channel.type === ChannelType.GuildCategory && channel.name === "ANOBank"
  );
  const category = existingCategory || await guild.channels.create({
    name: "ANOBank",
    type: ChannelType.GuildCategory,
    reason: "ANOBank bot setup"
  });

  const ensureText = async (name, privateChannel = false) => {
    const existing = guild.channels.cache.find(
      channel => channel.parentId === category.id && channel.type === ChannelType.GuildText && channel.name === name
    );
    if (existing) return existing;
    const permissionOverwrites = [];
    if (privateChannel) {
      permissionOverwrites.push({
        id: guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel]
      });
      for (const role of guild.roles.cache.values()) {
        if (role.id !== guild.roles.everyone.id &&
            (role.permissions.has(PermissionFlagsBits.Administrator) || role.permissions.has(PermissionFlagsBits.ManageGuild))) {
          permissionOverwrites.push({
            id: role.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
          });
        }
      }
    }
    return guild.channels.create({
      name,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites,
      reason: "ANOBank bot setup"
    });
  };

  const suggestions = await ensureText("motd-suggestions");
  const starboard = await ensureText("starboard");
  const review = await ensureText("motd-review", true);

  store.setSetting(guild.id, "category", category.id);
  store.setSetting(guild.id, "suggestions", suggestions.id);
  store.setSetting(guild.id, "starboard", starboard.id);
  store.setSetting(guild.id, "review", review.id);
  store.setSetting(guild.id, "starboard.threshold", STARBOARD_THRESHOLD);
  store.setSetting(guild.id, "motd.threshold", APPROVAL_UPVOTES);
  store.setSetting(guild.id, "starboard.emoji", STARBOARD_EMOJI);
  store.setSetting(guild.id, "starboard.sources", [...SOURCE_CHANNEL_IDS].join(","));
  return { category, suggestions, starboard, review };
}

function channelId(guildId, key) {
  return store.getSetting(guildId, key);
}

async function getTextChannel(guild, key) {
  const id = channelId(guild.id, key);
  if (!id) throw new Error(`ANOBank is not configured. Run /anobank setup first (${key}).`);
  const channel = await guild.channels.fetch(id);
  if (!channel?.isTextBased() || !channel.send) throw new Error(`Configured ${key} channel is unavailable.`);
  return channel;
}

function suggestionEmbed(suggestion, title = "MOTD suggestion") {
  const description = suggestion.candidate_text || "This submission needs moderator review and is not shown publicly.";
  return new EmbedBuilder()
    .setColor(suggestion.status === "review" ? 0xD97706 : 0x2563EB)
    .setTitle(title)
    .setDescription(description.slice(0, 4000))
    .addFields(
      { name: "Votes", value: `▲ ${suggestion.upvotes}  ·  ▼ ${suggestion.downvotes}`, inline: true },
      { name: "State", value: suggestion.status, inline: true },
      { name: "Suggestion ID", value: suggestion.id, inline: true }
    )
    .setFooter({ text: "AI moderation is a filter, not a compliance guarantee. Moderator approval is required." })
    .setTimestamp(new Date(suggestion.created_at));
}

function voteRow(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`motd:vote:${id}:1`).setLabel("Upvote").setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`motd:vote:${id}:-1`).setLabel("Downvote").setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  );
}

function moderationRow(id, disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`motd:approve:${id}`).setLabel("Approve & publish").setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`motd:reject:${id}`).setLabel("Reject").setStyle(ButtonStyle.Danger).setDisabled(disabled)
  );
}

async function createSuggestionCard(guild, suggestion) {
  if (suggestion.status === "review") {
    await sendPrivateReview(guild, suggestion, "AI could not safely approve a public candidate.");
    return null;
  }
  const target = await getTextChannel(guild, "suggestions");
  const message = await target.send({
    embeds: [suggestionEmbed(suggestion)],
    components: [voteRow(suggestion.id)]
  });
  store.setMessageId(suggestion.id, "suggestion_message_id", message.id);
  return message;
}

async function sendPrivateReview(guild, suggestion, note) {
  const target = await getTextChannel(guild, "review");
  const embed = new EmbedBuilder()
    .setColor(0xD97706)
    .setTitle("MOTD requires moderator review")
    .setDescription(note)
    .addFields(
      { name: "Original submission (private)", value: suggestion.original_text.slice(0, 1024) },
      { name: "Candidate", value: (suggestion.candidate_text || "No safe candidate produced. Moderator must edit or reject.").slice(0, 1024) },
      { name: "Submitter ID", value: suggestion.submitter_id, inline: true },
      { name: "Source", value: suggestion.source_type, inline: true },
      { name: "Suggestion ID", value: suggestion.id, inline: true }
    )
    .setFooter({ text: "Do not publish unreviewed text. Approve only the displayed candidate." })
    .setTimestamp(new Date(suggestion.created_at));
  const message = await target.send({
    embeds: [embed],
    components: suggestion.candidate_text ? [moderationRow(suggestion.id)] : []
  });
  store.setMessageId(suggestion.id, "review_message_id", message.id);
  return message;
}

async function addCandidate(guild, input, result) {
  const id = crypto.randomUUID();
  const state = result.decision === "allow" || result.decision === "rewrite" ? "voting" : "review";
  const suggestion = store.createSuggestion({
    id,
    guildId: guild.id,
    submitterId: input.submitterId,
    sourceType: input.sourceType,
    sourceChannelId: input.sourceChannelId,
    sourceMessageId: input.sourceMessageId,
    originalText: input.originalText,
    candidateText: state === "voting" ? result.text : null,
    status: state
  });
  await createSuggestionCard(guild, suggestion);
  return store.getSuggestion(id);
}

async function notifyReviewFailure(guild, text) {
  try {
    const review = await getTextChannel(guild, "review");
    await review.send({ content: text.slice(0, 1800) });
  } catch (error) {
    console.error("Could not notify moderators:", error.message);
  }
}

async function onSuggestionMessage(message) {
  if (message.author.bot || message.webhookId) return;
  const text = message.content.trim();
  await message.delete().catch(() => null);

  if (!text || text.length > 280) {
    const reply = await message.channel.send("MOTD suggestions must be text between 1 and 280 characters.");
    setTimeout(() => reply.delete().catch(() => null), 12_000).unref?.();
    return;
  }

  const last = store.getCooldown(message.guildId, message.author.id);
  const remaining = last === null ? 0 : COOLDOWN_MS - (Date.now() - last);
  if (remaining > 0) {
    const minutes = Math.ceil(remaining / 60_000);
    const reply = await message.channel.send(`You can submit another MOTD suggestion in about ${minutes} minute(s).`);
    setTimeout(() => reply.delete().catch(() => null), 12_000).unref?.();
    return;
  }

  store.recordCooldown(message.guildId, message.author.id);
  try {
    const result = await moderation.moderate(text);
    const suggestion = await addCandidate(message.guild, {
      submitterId: message.author.id,
      sourceType: "player",
      sourceChannelId: message.channelId,
      sourceMessageId: message.id,
      originalText: text
    }, result);
    if (suggestion.status === "review") {
      const reply = await message.channel.send("Your suggestion has been sent to moderators for private review.");
      setTimeout(() => reply.delete().catch(() => null), 12_000).unref?.();
    }
  } catch (error) {
    await notifyReviewFailure(message.guild, `MOTD moderation service unavailable. No candidate was published. Submitter: ${message.author.id}. Error: ${error.message}`);
    const reply = await message.channel.send("MOTD review is temporarily unavailable. Please try again later.");
    setTimeout(() => reply.delete().catch(() => null), 12_000).unref?.();
  }
}

async function onStarboardReaction(reaction, user) {
  if (user.bot) return;
  const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!message?.guild || !SOURCE_CHANNEL_IDS.has(message.channelId)) return;
  if (reaction.emoji.name !== STARBOARD_EMOJI || reaction.count < STARBOARD_THRESHOLD) return;
  if (message.author?.bot || !message.content?.trim()) return;
  if (store.getSuggestionBySource(message.guildId, "starboard", message.id)) return;

  const originalText = message.content.trim().slice(0, 280);
  const safeUrl = `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}`;
  try {
    const result = await moderation.moderate(originalText);
    const suggestion = await addCandidate(message.guild, {
      submitterId: message.author.id,
      sourceType: "starboard",
      sourceChannelId: message.channelId,
      sourceMessageId: message.id,
      originalText
    }, result);

    if (suggestion.status === "voting") {
      const board = await getTextChannel(message.guild, "starboard");
      const boardMessage = await board.send({
        embeds: [
          new EmbedBuilder()
            .setColor(0xF59E0B)
            .setTitle("Starboard")
            .setDescription(suggestion.candidate_text)
            .addFields(
              { name: "Reactions", value: String(reaction.count), inline: true },
              { name: "MOTD suggestion", value: `Created automatically · ${suggestion.id}`, inline: true }
            )
            .addFields({ name: "Original message", value: `[Jump to message](${safeUrl})` })
            .setTimestamp(new Date())
        ]
      });
      store.setMessageId(suggestion.id, "starboard_message_id", boardMessage.id);
    }
  } catch (error) {
    await notifyReviewFailure(message.guild, `Starboard item ${safeUrl} could not be moderated. It was not mirrored or proposed as an MOTD. Error: ${error.message}`);
  }
}

async function reviewVote(guild, suggestion) {
  if (!suggestion || suggestion.status !== "voting") return;
  if (suggestion.upvotes < APPROVAL_UPVOTES) return;
  const updated = store.setStatus(suggestion.id, "awaiting_moderator");
  await updateSuggestionCard(guild, updated, true);
  await sendPrivateReview(guild, updated, `Community vote threshold reached (${updated.upvotes}/${APPROVAL_UPVOTES} upvotes). Moderator approval is required.`);
}

async function updateSuggestionCard(guild, suggestion, disabled) {
  if (!suggestion.suggestion_message_id) return;
  const channel = await getTextChannel(guild, "suggestions");
  const message = await channel.messages.fetch(suggestion.suggestion_message_id).catch(() => null);
  if (!message) return;
  await message.edit({
    embeds: [suggestionEmbed(suggestion)],
    components: [voteRow(suggestion.id, disabled || suggestion.status !== "voting")]
  }).catch(() => null);
}

async function handleButton(interaction) {
  const [, action, id, value] = interaction.customId.split(":");
  const suggestion = store.getSuggestion(id);
  if (!suggestion || suggestion.guild_id !== interaction.guildId) {
    await interaction.reply({ content: "That suggestion does not exist.", ephemeral: true });
    return;
  }

  if (action === "vote") {
    const vote = Number(value);
    const result = store.vote(id, interaction.user.id, vote);
    if (!result.changed) {
      await interaction.reply({ content: result.suggestion?.status === "voting" ? "Your vote is already recorded." : "Voting is closed.", ephemeral: true });
      return;
    }
    await interaction.reply({ content: `Vote recorded. ▲ ${result.suggestion.upvotes} · ▼ ${result.suggestion.downvotes}`, ephemeral: true });
    await updateSuggestionCard(interaction.guild, result.suggestion, false);
    await reviewVote(interaction.guild, result.suggestion);
    return;
  }

  if (action === "approve" || action === "reject") {
    if (!isModerator(interaction)) {
      await interaction.reply({ content: "Moderator permission is required.", ephemeral: true });
      return;
    }
    if (suggestion.status === "published" || suggestion.status === "rejected") {
      await interaction.reply({ content: "This suggestion has already been handled.", ephemeral: true });
      return;
    }
    if (action === "reject") {
      store.setStatus(id, "rejected");
      await interaction.update({ embeds: [new EmbedBuilder().setColor(0x6B7280).setTitle("MOTD suggestion rejected").setDescription(id)], components: [] });
      await updateSuggestionCard(interaction.guild, store.getSuggestion(id), true);
      return;
    }
    if (!suggestion.candidate_text) {
      await interaction.reply({ content: "There is no safe candidate to publish. Edit/rewrite it manually and resubmit for moderation.", ephemeral: true });
      return;
    }
    await interaction.deferUpdate();
    try {
      const result = await moderation.publish(suggestion.candidate_text, interaction.user.id);
      store.setStatus(id, "published", { publishedAt: Date.now() });
      await interaction.message.edit({
        embeds: [new EmbedBuilder().setColor(0x16A34A).setTitle("MOTD published").setDescription(result.text || suggestion.candidate_text).addFields({ name: "Approved by", value: interaction.user.tag })],
        components: []
      });
      await updateSuggestionCard(interaction.guild, store.getSuggestion(id), true);
    } catch (error) {
      await interaction.followUp({ content: `Publishing failed closed; the live MOTD was not changed. ${error.message}`, ephemeral: true });
    }
  }
}

client.on("messageCreate", async message => {
  try {
    if (!message.guild || message.author.bot) return;
    const suggestionsId = channelId(message.guildId, "suggestions");
    if (message.channelId === suggestionsId) await onSuggestionMessage(message);
  } catch (error) {
    console.error("messageCreate handler failed:", error);
  }
});

client.on("messageReactionAdd", async (reaction, user) => {
  try {
    if (reaction.partial) reaction = await reaction.fetch();
    await onStarboardReaction(reaction, user);
  } catch (error) {
    console.error("Starboard handler failed:", error);
  }
});

client.on("interactionCreate", async interaction => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === "anobank") {
      if (interaction.options.getSubcommand() === "setup") {
        if (!interaction.memberPermissions.has(PermissionFlagsBits.ManageChannels)) {
          await interaction.reply({ content: "Manage Channels permission is required for setup.", ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        const channels = await setupChannels(interaction.guild);
        await interaction.editReply(
          `ANOBank channels ready: ${channels.suggestions}, ${channels.starboard}, ${channels.review}.\nOnly #motd-suggestions has a submission cooldown; normal chat is untouched.`
        );
      } else {
        await interaction.reply({
          content: `MOTD channel: <#${channelId(interaction.guildId, "suggestions") || "0"}>\nStarboard: <#${channelId(interaction.guildId, "starboard") || "0"}>\nModerator review: private channel\nCooldown: ${Math.round(COOLDOWN_MS / 60_000)} minutes\nUpvotes to moderator queue: ${APPROVAL_UPVOTES}\nStarboard threshold: ${STARBOARD_THRESHOLD}`,
          ephemeral: true
        });
      }
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith("motd:")) {
      await handleButton(interaction);
    }
  } catch (error) {
    console.error("Interaction failed:", error);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: "ANOBank could not complete that action. Check the bot logs.", ephemeral: true }).catch(() => null);
    }
  }
});

client.once("ready", async readyClient => {
  console.log(`ANOBank Bot logged in as ${readyClient.user.tag}`);
  try {
    await registerCommands();
    console.log("Registered /anobank setup and /anobank status.");
  } catch (error) {
    console.error("Command registration failed:", error);
  }
});

async function shutdown() {
  client.destroy();
  store.close();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

client.login(process.env.DISCORD_TOKEN).catch(error => {
  console.error("Discord login failed:", error);
  process.exitCode = 1;
});

import { readFileSync } from "node:fs";
import { isIP } from "node:net";

function section(value, name) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(name + " must be a JSON object.");
  }
  return value;
}

function stringValue(value, fallback, name) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || /[\u0000\t\r\n]/.test(value)) {
    throw new Error(name + " must be a string without tabs or line breaks.");
  }
  return value;
}

function booleanValue(value, fallback, name) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error(name + " must be true or false.");
  return value;
}

function integerValue(value, fallback, min, max, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + " must be an integer from " + min + " to " + max + ".");
  }
  return value;
}

function stringArray(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
    throw new Error(name + " must be an array of non-empty strings.");
  }
  return [...new Set(value.map(item => item.trim()))];
}

function memoryValue(value, fallback, name) {
  const result = stringValue(value, fallback, name);
  if (!/^[1-9]\d*[KMG]$/i.test(result)) {
    throw new Error(name + " must be a JVM memory value such as 256M or 2G.");
  }
  return result.toUpperCase();
}

export function normalizeConfig(raw) {
  const root = section(raw, "config");
  const discord = section(root.discord, "discord");
  const database = section(root.database, "database");
  const motd = section(root.motd, "motd");
  const starboard = section(root.starboard, "starboard");
  const paperproxy = section(root.paperproxy, "paperproxy");
  const java = section(root.java, "java");
  const plugins = section(root.plugins, "plugins");

  const bindAddress = stringValue(paperproxy.bindAddress, "0.0.0.0", "paperproxy.bindAddress");
  if (!isIP(bindAddress)) throw new Error("paperproxy.bindAddress must be an IPv4 or IPv6 address.");

  const workerUrl = stringValue(motd.workerUrl, "", "motd.workerUrl").replace(/\/+$/, "");
  if (workerUrl && !/^https?:\/\/[^/]+/i.test(workerUrl)) {
    throw new Error("motd.workerUrl must be an http:// or https:// URL.");
  }

  const databasePath = stringValue(
    database.path,
    "/home/container/data/anobank.sqlite",
    "database.path"
  );
  if (!databasePath.trim()) throw new Error("database.path cannot be empty.");

  const normalized = {
    discord: {
      enabled: booleanValue(discord.enabled, false, "discord.enabled"),
      clientId: stringValue(discord.clientId, "", "discord.clientId").trim(),
      guildId: stringValue(discord.guildId, "", "discord.guildId").trim()
    },
    database: { path: databasePath },
    motd: {
      workerUrl,
      moderatorRoleIds: stringArray(motd.moderatorRoleIds, [], "motd.moderatorRoleIds"),
      submissionCooldownMs: integerValue(
        motd.submissionCooldownMs, 3_600_000, 0, 30 * 86_400_000,
        "motd.submissionCooldownMs"
      ),
      approvalUpvotes: integerValue(motd.approvalUpvotes, 5, 1, 1000, "motd.approvalUpvotes")
    },
    starboard: {
      threshold: integerValue(starboard.threshold, 3, 1, 1000, "starboard.threshold"),
      emoji: stringValue(starboard.emoji, "⭐", "starboard.emoji"),
      sourceChannelIds: stringArray(
        starboard.sourceChannelIds,
        ["1129744809259712616"],
        "starboard.sourceChannelIds"
      )
    },
    paperproxy: {
      bindAddress,
      haproxyProtocol: booleanValue(
        paperproxy.haproxyProtocol, false, "paperproxy.haproxyProtocol"
      )
    },
    java: {
      xms: memoryValue(java.xms, "256M", "java.xms"),
      xmx: memoryValue(java.xmx, "1200M", "java.xmx")
    },
    plugins: {
      installSuperpowerPlugin: booleanValue(
        plugins.installSuperpowerPlugin, false, "plugins.installSuperpowerPlugin"
      )
    }
  };

  if (!normalized.starboard.emoji.trim()) {
    throw new Error("starboard.emoji cannot be empty.");
  }
  if (normalized.discord.enabled) {
    if (!normalized.discord.clientId) {
      throw new Error("discord.clientId is required when discord.enabled is true.");
    }
    if (!normalized.discord.guildId) {
      throw new Error("discord.guildId is required when discord.enabled is true.");
    }
  }
  return normalized;
}

export function loadConfig(
  filePath = process.env.ANOBANK_CONFIG_FILE || "/home/container/config/anobank.json"
) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error("Could not read " + filePath + ": " + error.message);
  }
  return normalizeConfig(parsed);
}

#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { normalizeConfig } from "../discord-bot/src/config.js";

const filePath = process.argv[2];
if (!filePath) {
  console.error("[anobank] Config file path was not provided.");
  process.exit(64);
}

try {
  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  const config = normalizeConfig(raw);

  if (config.discord.enabled && !process.env.DISCORD_TOKEN) {
    throw new Error("DISCORD_TOKEN is required when discord.enabled is true.");
  }

  const values = [
    config.paperproxy.bindAddress,
    String(config.paperproxy.haproxyProtocol),
    config.java.xms,
    config.java.xmx,
    String(config.discord.enabled),
    String(config.plugins.installSuperpowerPlugin),
    config.database.path
  ];
  if (values.some(value => /[\0\t\r\n]/.test(value))) {
    throw new Error("Config values cannot contain tabs or line breaks.");
  }
  process.stdout.write(values.join("\t") + "\n");
} catch (error) {
  console.error("[anobank] Invalid config: " + error.message);
  process.exit(78);
}

import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig } from "../src/config.js";

test("normalizes defaults for omitted optional settings", () => {
  const config = normalizeConfig({});
  assert.equal(config.discord.enabled, false);
  assert.equal(config.paperproxy.bindAddress, "0.0.0.0");
  assert.equal(config.paperproxy.haproxyProtocol, false);
  assert.equal(config.java.xms, "256M");
  assert.equal(config.java.xmx, "1200M");
  assert.equal(config.motd.submissionCooldownMs, 3_600_000);
  assert.equal(config.motd.approvalUpvotes, 5);
  assert.equal(config.starboard.threshold, 3);
  assert.equal(config.plugins.installSuperpowerPlugin, false);
});

test("keeps configurable Discord IDs and role IDs as strings", () => {
  const config = normalizeConfig({
    discord: { enabled: true, clientId: "123456789012345678", guildId: "234567890123456789" },
    motd: { moderatorRoleIds: ["345678901234567890"] }
  });
  assert.equal(config.discord.clientId, "123456789012345678");
  assert.equal(config.discord.guildId, "234567890123456789");
  assert.deepEqual(config.motd.moderatorRoleIds, ["345678901234567890"]);
});

test("rejects invalid settings instead of silently starting with guessed values", () => {
  assert.throws(() => normalizeConfig({ paperproxy: { haproxyProtocol: "yes" } }), /true or false/);
  assert.throws(() => normalizeConfig({ java: { xmx: "a lot" } }), /JVM memory value/);
  assert.throws(() => normalizeConfig({ starboard: { threshold: 0 } }), /integer from 1 to 1000/);
  assert.throws(() => normalizeConfig({ discord: { enabled: true } }), /discord.clientId is required/);
});

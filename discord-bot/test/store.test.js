import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";

test("a user can change their vote without counting twice", () => {
  const store = new Store(":memory:");
  store.createSuggestion({
    id: "s1", guildId: "g1", submitterId: "u0", sourceType: "player",
    sourceChannelId: "c1", sourceMessageId: "m1", originalText: "hello",
    candidateText: "hello", status: "voting", createdAt: 100
  });
  const first = store.vote("s1", "u1", 1, 101);
  assert.equal(first.suggestion.upvotes, 1);
  const changed = store.vote("s1", "u1", -1, 102);
  assert.equal(changed.suggestion.upvotes, 0);
  assert.equal(changed.suggestion.downvotes, 1);
  const duplicate = store.vote("s1", "u1", -1, 103);
  assert.equal(duplicate.changed, false);
  store.close();
});

test("cooldowns are scoped to guild and user", () => {
  const store = new Store(":memory:");
  assert.equal(store.getCooldown("g1", "u1"), null);
  store.recordCooldown("g1", "u1", 1234);
  assert.equal(store.getCooldown("g1", "u1"), 1234);
  assert.equal(store.getCooldown("g1", "u2"), null);
  assert.equal(store.getCooldown("g2", "u1"), null);
  store.close();
});

test("a source message is only imported once", () => {
  const store = new Store(":memory:");
  store.createSuggestion({
    id: "s1", guildId: "g1", submitterId: "u1", sourceType: "starboard",
    sourceChannelId: "c1", sourceMessageId: "m1", originalText: "hello",
    candidateText: "hello", status: "voting"
  });
  assert.equal(store.getSuggestionBySource("g1", "starboard", "m1").id, "s1");
  store.close();
});

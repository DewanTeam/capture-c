import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export class Store {
  constructor(filename = ":memory:") {
    if (filename !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS settings (
        guild_id TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (guild_id, name)
      );
      CREATE TABLE IF NOT EXISTS cooldowns (
        guild_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        last_submission_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS suggestions (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        submitter_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_channel_id TEXT NOT NULL,
        source_message_id TEXT NOT NULL,
        original_text TEXT NOT NULL,
        candidate_text TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        upvotes INTEGER NOT NULL DEFAULT 0,
        downvotes INTEGER NOT NULL DEFAULT 0,
        suggestion_message_id TEXT,
        review_message_id TEXT,
        starboard_message_id TEXT,
        published_at INTEGER,
        UNIQUE (guild_id, source_type, source_message_id)
      );
      CREATE TABLE IF NOT EXISTS votes (
        suggestion_id TEXT NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (suggestion_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_suggestions_status ON suggestions(guild_id, status);
    `);
  }

  getSetting(guildId, name, fallback = null) {
    const row = this.db.prepare("SELECT value FROM settings WHERE guild_id = ? AND name = ?").get(guildId, name);
    return row?.value ?? fallback;
  }

  setSetting(guildId, name, value) {
    this.db.prepare(`
      INSERT INTO settings(guild_id, name, value) VALUES (?, ?, ?)
      ON CONFLICT(guild_id, name) DO UPDATE SET value = excluded.value
    `).run(guildId, name, String(value));
  }

  getCooldown(guildId, userId) {
    return this.db.prepare(
      "SELECT last_submission_at FROM cooldowns WHERE guild_id = ? AND user_id = ?"
    ).get(guildId, userId)?.last_submission_at ?? null;
  }

  recordCooldown(guildId, userId, timestamp = Date.now()) {
    this.db.prepare(`
      INSERT INTO cooldowns(guild_id, user_id, last_submission_at) VALUES (?, ?, ?)
      ON CONFLICT(guild_id, user_id) DO UPDATE SET last_submission_at = excluded.last_submission_at
    `).run(guildId, userId, timestamp);
  }

  createSuggestion(input) {
    const now = input.createdAt ?? Date.now();
    this.db.prepare(`
      INSERT INTO suggestions(
        id, guild_id, submitter_id, source_type, source_channel_id, source_message_id,
        original_text, candidate_text, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id, input.guildId, input.submitterId, input.sourceType, input.sourceChannelId,
      input.sourceMessageId, input.originalText, input.candidateText ?? null,
      input.status ?? "voting", now
    );
    return this.getSuggestion(input.id);
  }

  getSuggestion(id) {
    return this.db.prepare("SELECT * FROM suggestions WHERE id = ?").get(id) ?? null;
  }

  getSuggestionBySource(guildId, sourceType, sourceMessageId) {
    return this.db.prepare(`
      SELECT * FROM suggestions WHERE guild_id = ? AND source_type = ? AND source_message_id = ?
    `).get(guildId, sourceType, sourceMessageId) ?? null;
  }

  vote(id, userId, value, timestamp = Date.now()) {
    if (value !== 1 && value !== -1) throw new TypeError("Vote must be 1 or -1.");
    const suggestion = this.getSuggestion(id);
    if (!suggestion) return { changed: false, suggestion: null };
    if (suggestion.status !== "voting") return { changed: false, suggestion };

    const prior = this.db.prepare(
      "SELECT vote FROM votes WHERE suggestion_id = ? AND user_id = ?"
    ).get(id, userId);
    if (prior?.vote === value) return { changed: false, suggestion };

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO votes(suggestion_id, user_id, vote, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(suggestion_id, user_id) DO UPDATE SET vote = excluded.vote, created_at = excluded.created_at
      `).run(id, userId, value, timestamp);
      const totals = this.db.prepare(`
        SELECT
          SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END) AS upvotes,
          SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END) AS downvotes
        FROM votes WHERE suggestion_id = ?
      `).get(id);
      this.db.prepare("UPDATE suggestions SET upvotes = ?, downvotes = ? WHERE id = ?")
        .run(Number(totals.upvotes ?? 0), Number(totals.downvotes ?? 0), id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { changed: true, suggestion: this.getSuggestion(id) };
  }

  setStatus(id, status, extra = {}) {
    const current = this.getSuggestion(id);
    if (!current) return null;
    const candidateText = extra.candidateText === undefined ? current.candidate_text : extra.candidateText;
    const publishedAt = extra.publishedAt === undefined ? current.published_at : extra.publishedAt;
    this.db.prepare(`
      UPDATE suggestions SET status = ?, candidate_text = ?, published_at = ? WHERE id = ?
    `).run(status, candidateText, publishedAt, id);
    return this.getSuggestion(id);
  }

  setStatusIfCurrent(id, expectedStatuses, status, extra = {}) {
    if (!Array.isArray(expectedStatuses) || expectedStatuses.length === 0) {
      throw new TypeError("At least one expected status is required.");
    }
    const expected = [...new Set(expectedStatuses)];
    const current = this.getSuggestion(id);
    if (!current) return null;
    const candidateText = extra.candidateText === undefined ? current.candidate_text : extra.candidateText;
    const publishedAt = extra.publishedAt === undefined ? current.published_at : extra.publishedAt;
    const placeholders = expected.map(() => "?").join(", ");
    const result = this.db.prepare(`
      UPDATE suggestions
      SET status = ?, candidate_text = ?, published_at = ?
      WHERE id = ? AND status IN (${placeholders})
    `).run(status, candidateText, publishedAt, id, ...expected);
    if (result.changes !== 1) return null;
    return this.getSuggestion(id);
  }

  setMessageId(id, field, messageId) {
    const columns = new Set(["suggestion_message_id", "review_message_id", "starboard_message_id"]);
    if (!columns.has(field)) throw new TypeError("Unsupported message ID field.");
    this.db.prepare(`UPDATE suggestions SET ${field} = ? WHERE id = ?`).run(messageId, id);
  }

  close() {
    this.db.close();
  }
}

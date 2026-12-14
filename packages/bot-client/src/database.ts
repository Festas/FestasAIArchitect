import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export interface PlayerMemory {
  playerUuid: string;
  playerName: string;
  summary: string;
  recentInteractions: Array<{ role: "player" | "bot"; text: string; at: string }>;
}

export interface BudgetLimits {
  dailyBudgetMicrousd: number;
  dailyTokenBudget: number;
}

export interface UsageReservation {
  id: string;
  reservedMicrousd: number;
  reservedTokens: number;
}

export interface PlayerSuggestion {
  id: string;
  playerUuid: string;
  playerName: string;
  text: string;
  status: "pending" | "considered" | "rejected";
  createdAt: string;
}

export class BotDatabase {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    const resolved = path === ":memory:" ? path : resolve(path);
    if (resolved !== ":memory:") mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolved);
    const schemaVersion = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (schemaVersion.user_version > 2) {
      this.db.close();
      throw new Error("SQLite database schema is newer than this bot supports");
    }
    this.migrateLegacySchema();
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS player_memories (
        player_uuid TEXT PRIMARY KEY,
        player_name TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        recent_interactions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recent_interactions_json)),
        updated_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS player_suggestions (
        id TEXT PRIMARY KEY,
        player_uuid TEXT NOT NULL,
        player_name TEXT NOT NULL,
        text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 1000),
        status TEXT NOT NULL CHECK(status IN ('pending', 'considered', 'rejected')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS player_suggestions_status_created
        ON player_suggestions(status, created_at);
      CREATE TABLE IF NOT EXISTS llm_usage_ledger (
        id TEXT PRIMARY KEY,
        utc_day TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        price_table_version TEXT NOT NULL,
        reserved_microusd INTEGER NOT NULL CHECK(reserved_microusd >= 0),
        actual_microusd INTEGER,
        reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens >= 0),
        actual_tokens INTEGER,
        state TEXT NOT NULL CHECK(state IN ('reserved', 'settled', 'unknown'))
      );
      CREATE INDEX IF NOT EXISTS llm_usage_ledger_day ON llm_usage_ledger(utc_day, state);
    `);
    this.copyLegacyMemories();
    this.db.exec("PRAGMA user_version = 2");
    if (resolved !== ":memory:") chmodSync(dirname(resolved), 0o700);
    if (resolved !== ":memory:") chmodSync(resolved, 0o600);
  }

  private migrateLegacySchema(): void {
    const hasTable = (name: string): boolean => Boolean(this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(name));
    const columns = (name: string): Set<string> => new Set(
      (this.db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>).map((column) => column.name)
    );

    if (hasTable("player_suggestions") && !columns("player_suggestions").has("player_name")) {
      this.db.exec("ALTER TABLE player_suggestions ADD COLUMN player_name TEXT NOT NULL DEFAULT ''");
    }
    if (!hasTable("llm_usage_ledger") && hasTable("llm_usage")) {
      this.db.exec("ALTER TABLE llm_usage RENAME TO llm_usage_ledger");
    }
    if (hasTable("llm_usage_ledger") && !columns("llm_usage_ledger").has("price_table_version")) {
      this.db.exec("ALTER TABLE llm_usage_ledger ADD COLUMN price_table_version TEXT NOT NULL DEFAULT 'legacy-unversioned'");
    }
  }

  private copyLegacyMemories(): void {
    const legacy = this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversation_memory'"
    ).get();
    if (!legacy) return;
    const rows = this.db.prepare(
      "SELECT player_uuid, summary, expires_at FROM conversation_memory"
    ).all() as Array<{ player_uuid: string; summary: string; expires_at: string }>;
    const now = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO player_memories
        (player_uuid, player_name, summary, recent_interactions_json, updated_at, expires_at)
      VALUES (?, '', ?, '[]', ?, ?)
    `);
    for (const row of rows) insert.run(row.player_uuid, row.summary, now, row.expires_at);
  }

  getMemory(playerUuid: string, now = new Date()): PlayerMemory {
    const nowIso = now.toISOString();
    this.db.prepare("DELETE FROM player_memories WHERE expires_at <= ?").run(nowIso);
    const row = this.db.prepare(`
      SELECT player_uuid, player_name, summary, recent_interactions_json
      FROM player_memories WHERE player_uuid = ?
    `).get(playerUuid) as {
      player_uuid: string;
      player_name: string;
      summary: string;
      recent_interactions_json: string;
    } | undefined;
    return row
      ? {
          playerUuid: row.player_uuid,
          playerName: row.player_name,
          summary: row.summary,
          recentInteractions: JSON.parse(row.recent_interactions_json) as PlayerMemory["recentInteractions"]
        }
      : { playerUuid, playerName: "", summary: "", recentInteractions: [] };
  }

  recordInteraction(
    playerUuid: string,
    playerName: string,
    role: "player" | "bot",
    text: string,
    now = new Date()
  ): void {
    const memory = this.getMemory(playerUuid, now);
    const interactions = [
      ...memory.recentInteractions,
      { role, text: text.slice(0, 500), at: now.toISOString() }
    ].slice(-8);
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db.prepare(`
      INSERT INTO player_memories (player_uuid, player_name, summary, recent_interactions_json, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(player_uuid) DO UPDATE SET
        player_name = excluded.player_name,
        recent_interactions_json = excluded.recent_interactions_json,
        updated_at = excluded.updated_at,
        expires_at = excluded.expires_at
    `).run(playerUuid, playerName.slice(0, 64), memory.summary, JSON.stringify(interactions), now.toISOString(), expiresAt);
  }

  saveSuggestion(playerUuid: string, playerName: string, text: string, now = new Date()): string {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO player_suggestions (id, player_uuid, player_name, text, status, created_at)
      VALUES (?, ?, ?, ?, 'pending', ?)
    `).run(id, playerUuid, playerName.slice(0, 64), text.trim().slice(0, 1000), now.toISOString());
    return id;
  }

  listSuggestions(playerUuid: string): PlayerSuggestion[] {
    const rows = this.db.prepare(`
      SELECT id, player_uuid, player_name, text, status, created_at
      FROM player_suggestions WHERE player_uuid = ? ORDER BY created_at
    `).all(playerUuid) as Array<{
      id: string;
      player_uuid: string;
      player_name: string;
      text: string;
      status: PlayerSuggestion["status"];
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      playerUuid: row.player_uuid,
      playerName: row.player_name,
      text: row.text,
      status: row.status,
      createdAt: row.created_at
    }));
  }

  deletePlayerData(playerUuid: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM player_memories WHERE player_uuid = ?").run(playerUuid);
      this.db.prepare("DELETE FROM player_suggestions WHERE player_uuid = ?").run(playerUuid);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  reserveUsage(
    provider: string,
    model: string,
    priceTableVersion: string,
    reservedMicrousd: number,
    reservedTokens: number,
    limits: BudgetLimits,
    now = new Date()
  ): UsageReservation | undefined {
    if (!Number.isSafeInteger(reservedMicrousd) || reservedMicrousd < 0 ||
        !Number.isSafeInteger(reservedTokens) || reservedTokens <= 0) return undefined;
    const utcDay = now.toISOString().slice(0, 10);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const totals = this.db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_microusd ELSE reserved_microusd END), 0) AS cost,
          COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_tokens ELSE reserved_tokens END), 0) AS tokens
        FROM llm_usage_ledger WHERE utc_day = ?
      `).get(utcDay) as { cost: number; tokens: number };
      if (totals.cost + reservedMicrousd > limits.dailyBudgetMicrousd ||
          totals.tokens + reservedTokens > limits.dailyTokenBudget) {
        this.db.exec("ROLLBACK");
        return undefined;
      }
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO llm_usage_ledger
          (id, utc_day, provider, model, price_table_version, reserved_microusd, reserved_tokens, state)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'reserved')
      `).run(id, utcDay, provider, model, priceTableVersion, reservedMicrousd, reservedTokens);
      this.db.exec("COMMIT");
      return { id, reservedMicrousd, reservedTokens };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  settleUsage(id: string, actualMicrousd: number, actualTokens: number): boolean {
    const result = this.db.prepare(`
      UPDATE llm_usage_ledger
      SET actual_microusd = ?, actual_tokens = ?, state = 'settled'
      WHERE id = ? AND state = 'reserved' AND ? >= 0 AND ? >= 0
    `).run(actualMicrousd, actualTokens, id, actualMicrousd, actualTokens);
    return Number(result.changes) === 1;
  }

  markUsageUnknown(id: string): void {
    this.db.prepare(`
      UPDATE llm_usage_ledger SET state = 'unknown' WHERE id = ? AND state = 'reserved'
    `).run(id);
  }

  close(): void {
    this.db.close();
  }
}

export function estimateMicrousd(inputTokens: number, outputTokens: number, inputRate: number, outputRate: number): number {
  return Math.ceil(inputTokens * inputRate + outputTokens * outputRate);
}

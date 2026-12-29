// Saved conversations, so that one can be resumed (#33). They are kept in .patina/session.db, which Git ignores.
// They hold the conversation and tool results, never a key or token: the loop has none to give them.
import { Database } from "bun:sqlite";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Message, Usage } from "./model.ts";

export const SESSION_FILE = join(".patina", "session.db");

/** The layout of the file. Raise it, with a way to bring older files up to date, whenever the tables change. */
const SCHEMA = 1;

/** What the loop keeps between turns. */
export type SessionState = {
  usage: Usage;
  /** What the last reply with a known cost cost, to judge whether another fits under a cost limit. */
  lastCostUsd?: number;
  /** The same for the reviewer, whose requests can cost far more than a reply in the conversation. */
  lastReviewCostUsd?: number;
  /** Some reply's cost couldn't be told, so `usage.costUsd` is less than the whole. */
  costUnknown?: boolean;
};

export type SessionInfo = { id: number; createdAt: string; model: string; messages: number };

function refuseLink(path: string) {
  try {
    if (lstatSync(path).isSymbolicLink())
      throw new Error(`${path} is a link to somewhere else. Replace it with the real file or folder.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export class SessionStore {
  readonly #db: Database;

  constructor(project: string) {
    const folder = join(project, ".patina");
    refuseLink(folder);
    mkdirSync(folder, { recursive: true });
    const path = join(project, SESSION_FILE);
    // SQLite also writes the two files beside it.
    for (const file of [path, `${path}-wal`, `${path}-shm`]) refuseLink(file);
    this.#db = new Database(path, { create: true, strict: true });
    const { user_version: version } = this.#db.query("PRAGMA user_version").get() as { user_version: number };
    if (version > SCHEMA) {
      // Closed first, or Windows keeps the file locked.
      this.#db.close();
      throw new Error(`${path} was written by a newer Patina. Update Patina, or move the file aside to start afresh.`);
    }
    this.#db.run("PRAGMA journal_mode = WAL");
    this.#db.run(`PRAGMA user_version = ${SCHEMA}`);
    this.#db.run(
      "CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL)",
    );
    this.#db.run(
      "CREATE TABLE IF NOT EXISTS messages (session_id INTEGER NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (session_id, seq))",
    );
  }

  create(model: string, now = new Date()): number {
    const state: SessionState = { usage: { inputTokens: 0, outputTokens: 0 } };
    const row = this.#db
      .query("INSERT INTO sessions (created_at, model, state) VALUES (?, ?, ?) RETURNING id")
      .get(now.toISOString(), model, JSON.stringify(state)) as { id: number };
    return row.id;
  }

  /** The newest session with something in it, if there is one. Opening a chat and leaving it again saves an empty one. */
  latest(): number | undefined {
    return (
      (this.#db.query("SELECT MAX(session_id) AS id FROM messages").get() as { id: number | null }).id ?? undefined
    );
  }

  list(): SessionInfo[] {
    return this.#db
      .query(
        "SELECT s.id AS id, s.created_at AS createdAt, s.model AS model, COUNT(m.seq) AS messages " +
          "FROM sessions s LEFT JOIN messages m ON m.session_id = s.id GROUP BY s.id ORDER BY s.id",
      )
      .all() as SessionInfo[];
  }

  /** What each session began with, to name it by in a list. */
  beginnings(): Map<number, string> {
    const rows = this.#db.query("SELECT session_id AS id, body FROM messages WHERE seq = 0").all() as {
      id: number;
      body: string;
    }[];
    return new Map(rows.map((it) => [it.id, (JSON.parse(it.body) as Message).text]));
  }

  /** The session's messages and state. Throws a clear error for a session that doesn't exist. */
  load(id: number): { messages: Message[]; state: SessionState } {
    const row = this.#db.query("SELECT state FROM sessions WHERE id = ?").get(id) as { state: string } | null;
    if (!row) throw new Error(`There is no session ${id}. List the sessions to see which exist.`);
    const messages = (
      this.#db.query("SELECT body FROM messages WHERE session_id = ? ORDER BY seq").all(id) as { body: string }[]
    ).map((it) => JSON.parse(it.body) as Message);
    return { messages, state: JSON.parse(row.state) as SessionState };
  }

  /** Adds messages after those already kept, and saves the state with them in one step. */
  append(id: number, messages: Message[], state: SessionState) {
    this.#db.transaction(() => {
      const { next } = this.#db
        .query("SELECT COALESCE(MAX(seq) + 1, 0) AS next FROM messages WHERE session_id = ?")
        .get(id) as { next: number };
      const insert = this.#db.query("INSERT INTO messages (session_id, seq, body) VALUES (?, ?, ?)");
      for (const [index, message] of messages.entries()) insert.run(id, next + index, JSON.stringify(message));
      this.#db.query("UPDATE sessions SET state = ? WHERE id = ?").run(JSON.stringify(state), id);
    })();
  }

  close() {
    this.#db.close();
  }
}

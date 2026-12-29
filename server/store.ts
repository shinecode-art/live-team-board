import { DatabaseSync } from "node:sqlite";
import type { Card } from "../shared/board.ts";

/** How many change numbers are kept per board. */
export const REMEMBERED = 1000;

/** One row per board. Writes finish before they return, so a confirmed change is a saved change. */
export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY, cards TEXT NOT NULL, changed TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS changes (n INTEGER PRIMARY KEY, board TEXT NOT NULL, id TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS changes_board ON changes (board, n);
  `);
  const insert = db.prepare("INSERT INTO boards VALUES (?, '[]', ?)");
  const select = db.prepare("SELECT cards FROM boards WHERE id = ?");
  const update = db.prepare("UPDATE boards SET cards = ?, changed = ? WHERE id = ?");
  const remember = db.prepare("INSERT INTO changes (board, id) VALUES (?, ?)");
  const forget = db.prepare(
    "DELETE FROM changes WHERE board = ? AND n <= (SELECT n FROM changes WHERE board = ? ORDER BY n DESC LIMIT 1 OFFSET ?)");
  const recent = db.prepare("SELECT id FROM changes WHERE board = ? ORDER BY n");
  const now = () => new Date().toISOString();
  return {
    create: (id: string) => void insert.run(id, now()),
    load(id: string): Card[] | null {
      const row = select.get(id);
      return row ? (JSON.parse(row.cards as string) as Card[]) : null;
    },
    /** The numbers of recent changes, oldest first. */
    changes: (id: string) => recent.all(id).map((row) => row.id as string),
    /** Saves the cards and the number of the change together, so neither is ever kept without the other. */
    save(id: string, cards: Card[], change: string) {
      db.exec("BEGIN");
      try {
        update.run(JSON.stringify(cards), now(), id);
        remember.run(id, change);
        forget.run(id, id, REMEMBERED);
        db.exec("COMMIT");
      } catch (problem) {
        db.exec("ROLLBACK");
        throw problem;
      }
    },
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;

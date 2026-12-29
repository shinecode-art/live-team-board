import { DatabaseSync } from "node:sqlite";
import type { Card } from "../shared/board.ts";

/** One row per board. Writes finish before they return, so a confirmed change is a saved change. */
export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY, cards TEXT NOT NULL, changed TEXT NOT NULL) STRICT;
  `);
  const insert = db.prepare("INSERT INTO boards VALUES (?, '[]', ?)");
  const select = db.prepare("SELECT cards FROM boards WHERE id = ?");
  const update = db.prepare("UPDATE boards SET cards = ?, changed = ? WHERE id = ?");
  const now = () => new Date().toISOString();
  return {
    create: (id: string) => void insert.run(id, now()),
    load(id: string): Card[] | null {
      const row = select.get(id);
      return row ? (JSON.parse(row.cards as string) as Card[]) : null;
    },
    save: (id: string, cards: Card[]) => void update.run(JSON.stringify(cards), now(), id),
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;

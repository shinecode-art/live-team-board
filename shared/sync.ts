// Keeps a browser in step with the server.
//
// `confirmed` is what the server has said. `pending` is what this person did that the server hasn't answered yet.
// The screen shows confirmed with pending replayed on top, so changes feel instant and still end in the server's order.

import { apply, type Card, type Op, type ServerMessage } from "./board.ts";

export type Pending = { id: string; op: Op };
export type Sync = { confirmed: Card[]; pending: Pending[] };

const applied = (cards: Card[], op: Op): Card[] => {
  const next = apply(cards, op);
  return typeof next === "string" ? cards : next;
};

export const view = (s: Sync): Card[] => s.pending.reduce((cards, p) => applied(cards, p.op), s.confirmed);

export function receive(s: Sync, message: ServerMessage): Sync {
  if (message.type === "welcome") return { ...s, confirmed: message.cards };
  if (message.type === "people") return s;
  const pending = s.pending.filter((p) => p.id !== message.id);
  // An ack is for a change the server already had, so `confirmed` includes it
  return { pending, confirmed: message.type === "op" ? applied(s.confirmed, message.op) : s.confirmed };
}

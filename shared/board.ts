// The rules of a board. The server and the browser both run this file, so they always agree.

export const COLUMNS = ["todo", "doing", "done"] as const;
export type Column = (typeof COLUMNS)[number];
export const COLUMN_NAMES: Record<Column, string> = { todo: "To do", doing: "Doing", done: "Done" };

export const MAX_TEXT = 500;
export const MAX_NAME = 30;
export const MAX_CARDS = 200;

export type Card = { id: string; text: string; column: Column };

/** `before` is the card to land in front of. Null, or a card that has since gone, means the end of the column. */
export type Op =
  | { type: "add"; card: Card; before: string | null }
  | { type: "edit"; id: string; text: string; was: string }
  | { type: "move"; id: string; column: Column; before: string | null }
  | { type: "delete"; id: string };

export type Failure = "missing" | "changed" | "full";
export type Person = { id: string; name: string };

export type ClientMessage = { type: "hello"; name: string } | { type: "op"; id: string; op: Op };
export type ServerMessage =
  | { type: "welcome"; you: string; cards: Card[]; people: Person[] }
  | { type: "op"; id: string; op: Op; by: Person }
  | { type: "ack"; id: string }
  | { type: "reject"; id: string; reason: Failure }
  | { type: "people"; people: Person[] };

/** Codes the server closes a connection with. */
export const CLOSED = { missing: 4004, full: 4008, tooFast: 4029 } as const;

function insert(cards: Card[], card: Card, before: string | null): Card[] {
  const at = cards.findIndex((c) => c.id === before && c.column === card.column);
  return at < 0 ? [...cards, card] : cards.toSpliced(at, 0, card);
}

/** Returns the new cards, or the reason it can't be done. Repeating an operation is harmless. */
export function apply(cards: Card[], op: Op): Card[] | Failure {
  if (op.type === "add") {
    if (cards.some((c) => c.id === op.card.id)) return cards;
    return cards.length >= MAX_CARDS ? "full" : insert(cards, op.card, op.before);
  }
  const card = cards.find((c) => c.id === op.id);
  if (op.type === "delete") return card ? cards.filter((c) => c !== card) : cards;
  if (!card) return "missing";
  if (op.type === "move") {
    if (op.before === op.id) return cards;
    return insert(cards.filter((c) => c !== card), { ...card, column: op.column }, op.before);
  }
  if (card.text === op.text) return cards;
  if (card.text !== op.was) return "changed";
  return cards.map((c) => (c === card ? { ...c, text: op.text } : c));
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{8,40}$/.test(v);
const isColumn = (v: unknown): v is Column => COLUMNS.includes(v as Column);
const isText = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT && v === v.trim() && v !== "";

function readOp(v: unknown): Op | null {
  if (!isObject(v)) return null;
  const before = v.before === null || isId(v.before) ? v.before : undefined;
  if (v.type === "add" && isObject(v.card) && before !== undefined) {
    const { id, text, column } = v.card;
    return isId(id) && isText(text) && isColumn(column) ? { type: "add", card: { id, text, column }, before } : null;
  }
  if (!isId(v.id)) return null;
  if (v.type === "delete") return { type: "delete", id: v.id };
  if (v.type === "edit" && isText(v.text) && isText(v.was)) return { type: "edit", id: v.id, text: v.text, was: v.was };
  if (v.type === "move" && isColumn(v.column) && before !== undefined) return { type: "move", id: v.id, column: v.column, before };
  return null;
}

/** Rebuilds a message from known fields only, so nothing unexpected is stored or passed on. */
export function readMessage(raw: string): ClientMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(v)) return null;
  if (v.type === "hello" && typeof v.name === "string") {
    const name = v.name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
    return name ? { type: "hello", name } : null;
  }
  if (v.type === "op" && isId(v.id)) {
    const op = readOp(v.op);
    return op && { type: "op", id: v.id, op };
  }
  return null;
}

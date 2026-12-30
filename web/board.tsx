import { useEffect, useMemo, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent } from "react";
import { COLUMN_NAMES, COLUMNS, MAX_TEXT, type Card, type Column, type Op } from "../shared/board.ts";
import { LiveBoard, newId } from "./live.ts";

type Act = (op: Op) => void;
type Deleted = { card: Card; before: string | null };

/** Marks a drag as this card's, so other things dragged over the board are left alone. */
const dragType = (id: string) => `application/x-card-${id}`;

/** Enter saves, Shift+Enter starts a new line, Escape cancels. */
const keys = (save: () => void, cancel: () => void) => (e: KeyboardEvent) => {
  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
    e.preventDefault();
    save();
  }
  if (e.key === "Escape") cancel();
};

function CardView({ card, list, act, onDelete, onDrag }: {
  card: Card; list: Card[]; act: Act; onDelete: (d: Deleted) => void; onDrag: (id: string | null) => void;
}) {
  // `was` is the text when editing began, so the server can tell if someone else changed it meanwhile
  const [edit, setEdit] = useState<{ text: string; was: string } | null>(null);
  const at = list.indexOf(card);
  const move = (column: Column, before: string | null) => act({ type: "move", id: card.id, column, before });

  function save() {
    const text = edit?.text.trim();
    if (edit && text && text !== edit.was) act({ type: "edit", id: card.id, text, was: edit.was });
    setEdit(null);
  }

  if (edit) {
    return (
      <li className="card editing" data-id={card.id}>
        <textarea aria-label="Card text" autoFocus rows={3} maxLength={MAX_TEXT} value={edit.text}
          onChange={(e) => setEdit({ ...edit, text: e.target.value })} onKeyDown={keys(save, () => setEdit(null))} />
        {edit.was !== card.text && <p className="warn">This card has changed to: “{card.text}”</p>}
        <div className="row">
          <button className="primary" onClick={save}>Save</button>
          <button onClick={() => setEdit(null)}>Cancel</button>
        </div>
      </li>
    );
  }
  return (
    <li className="card" draggable data-id={card.id}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", card.text);
        e.dataTransfer.setData(dragType(card.id), card.id);
        onDrag(card.id);
      }}
      onDragEnd={() => onDrag(null)}>
      <p>{card.text}</p>
      <div className="row tools">
        <select aria-label="Column" value={card.column} onChange={(e) => move(e.target.value as Column, null)}>
          {COLUMNS.map((c) => <option key={c} value={c}>{COLUMN_NAMES[c]}</option>)}
        </select>
        <button aria-label="Move up" disabled={at === 0} onClick={() => move(card.column, list[at - 1]!.id)}>↑</button>
        <button aria-label="Move down" disabled={at === list.length - 1} onClick={() => move(card.column, list[at + 2]?.id ?? null)}>↓</button>
        <button onClick={() => setEdit({ text: card.text, was: card.text })}>Edit</button>
        <button onClick={() => {
          act({ type: "delete", id: card.id });
          onDelete({ card, before: list[at + 1]?.id ?? null });
        }}>Delete</button>
      </div>
    </li>
  );
}

function ColumnView({ column, cards, act, dragged, onDrag, onDelete }: {
  column: Column; cards: Card[]; act: Act; dragged: string | null; onDrag: (id: string | null) => void; onDelete: (d: Deleted) => void;
}) {
  const [text, setText] = useState("");
  // The card a dropped one would land in front of. Undefined when nothing is over this column.
  const [target, setTarget] = useState<string | null | undefined>();

  function add() {
    const clean = text.trim();
    if (!clean) return;
    act({ type: "add", card: { id: newId(), text: clean, column }, before: null });
    setText("");
  }
  function over(e: DragEvent<HTMLElement>) {
    // `dragged` can be out of date: no dragend comes if someone else moves or deletes the card meanwhile
    if (!dragged || !e.dataTransfer.types.includes(dragType(dragged))) return;
    e.preventDefault();
    const below = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-id]")]
      .find((el) => el.dataset.id !== dragged && e.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2);
    setTarget(below?.dataset.id ?? null);
  }
  function drop(e: DragEvent) {
    if (!dragged || target === undefined) return;
    e.preventDefault();
    const at = cards.findIndex((c) => c.id === dragged);
    const moved = at < 0 || target !== (cards[at + 1]?.id ?? null);
    if (moved) act({ type: "move", id: dragged, column, before: target });
    setTarget(undefined);
    onDrag(null);
  }

  return (
    <section className={`column ${column}${target === undefined ? "" : " over"}`} aria-labelledby={`title-${column}`}
      onDragOver={over} onDrop={drop}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setTarget(undefined)}>
      <h2 id={`title-${column}`}>{COLUMN_NAMES[column]} <span>{cards.length}</span></h2>
      <ul>
        {cards.map((card) => (
          <CardView key={card.id} card={card} list={cards} act={act} onDrag={onDrag} onDelete={onDelete} />
        ))}
      </ul>
      <form onSubmit={(e) => { e.preventDefault(); add(); }}>
        <textarea aria-label={`New card in ${COLUMN_NAMES[column]}`} placeholder="Add a card" rows={1} maxLength={MAX_TEXT}
          value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keys(add, () => setText(""))} />
        {text.trim() && <button className="primary">Add</button>}
      </form>
    </section>
  );
}

export default function Board({ id, name }: { id: string; name: string }) {
  const live = useMemo(() => new LiveBoard(id, name), [id, name]);
  useEffect(() => {
    live.start();
    return live.stop;
  }, [live]);
  const { status, cards, waiting, you, people, activity, problem } = useSyncExternalStore(live.subscribe, live.snapshot);
  const [dragged, setDragged] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<Deleted | null>(null);
  const [copied, setCopied] = useState("");

  const unsent = waiting > 0;
  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [unsent]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied("Link copied");
    } catch {
      setCopied("Copy the address from your browser’s address bar");
    }
    setTimeout(() => setCopied(""), 4000);
  }

  if (status === "missing" || (status === "full" && !cards)) {
    return (
      <main className="intro">
        <h1>{status === "full" ? "This board is full" : "Board not found"}</h1>
        <p>{status === "full" ? "Too many people are here right now. Please try again later." : "Check the link, or start a new board."}</p>
        <a href="/">Create a new board</a>
      </main>
    );
  }
  if (!cards) return <main className="intro"><p role="status">Connecting…</p></main>;

  return (
    <main className="board">
      <header>
        <h1>Live team board</h1>
        <ul className="people" aria-label="People here">
          {people.map((p) => <li key={p.id}>{p.name}{p.id === you && " (you)"}</li>)}
        </ul>
        <button onClick={copy}>Copy link</button>
        <span role="status" className="copied">{copied}</span>
      </header>

      {status !== "live" && (
        <p className="bar warn" role="status">
          You’re offline. Keep working and leave this page open. {waiting ? `${waiting} ${waiting === 1 ? "change" : "changes"} will be sent` : "Changes will be sent"} when you reconnect.
        </p>
      )}
      {problem && <p className="bar bad" role="alert">{problem} <button onClick={live.dismiss}>Close</button></p>}
      {deleted && (
        <p className="bar" role="status">
          Card deleted.{" "}
          <button onClick={() => {
            // A new id, because the old one may still be on its way to being deleted elsewhere
            live.act({ type: "add", card: { ...deleted.card, id: newId() }, before: deleted.before });
            setDeleted(null);
          }}>Undo</button>{" "}
          <button onClick={() => setDeleted(null)}>Close</button>
        </p>
      )}

      <div className="columns">
        {COLUMNS.map((column) => (
          <ColumnView key={column} column={column} cards={cards.filter((c) => c.column === column)} act={live.act}
            dragged={dragged} onDrag={setDragged} onDelete={setDeleted} />
        ))}
      </div>
      <p className="activity" aria-live="polite">{activity || "Changes by others will show here."}</p>
      <p className="note">Anyone with the link can see and change this board, so don’t put private details here.</p>
    </main>
  );
}

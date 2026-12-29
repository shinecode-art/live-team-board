import { StrictMode, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { MAX_NAME } from "../shared/board.ts";
import Board from "./board.tsx";
import "./styles.css";

const NAME = "live-team-board-name";
const boardId = /^\/b\/([\w-]+)$/.exec(location.pathname)?.[1];

function readName() {
  try {
    return localStorage.getItem(NAME) ?? "";
  } catch {
    return ""; // storage can be switched off
  }
}

function Home() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function create() {
    setBusy(true);
    setProblem("");
    try {
      const response = await fetch("/api/boards", { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      location.assign(`/b/${data.id}`);
    } catch (e) {
      setProblem(e instanceof SyntaxError || e instanceof TypeError ? "The server could not be reached. Please try again." : (e as Error).message);
      setBusy(false);
    }
  }
  return (
    <main className="intro">
      <h1>Live team board</h1>
      <p>A task board your team shares by link. Everyone sees each change as it happens.</p>
      <button className="primary" onClick={create} disabled={busy}>
        {busy ? "Creating…" : "Create a board"}
      </button>
      {problem && <p role="alert">{problem}</p>}
    </main>
  );
}

function Join({ onJoin }: { onJoin: (name: string) => void }) {
  const [name, setName] = useState(readName);
  function join(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    try {
      localStorage.setItem(NAME, clean);
    } catch {
      // It just won't be remembered
    }
    onJoin(clean);
  }
  return (
    <main className="intro">
      <h1>Join the board</h1>
      <p>Your name shows others who is here and who changed what.</p>
      <form onSubmit={join}>
        <label htmlFor="name">Your name</label>
        <input id="name" value={name} maxLength={MAX_NAME} autoFocus autoComplete="nickname" onChange={(e) => setName(e.target.value)} />
        <button className="primary" disabled={!name.trim()}>
          Join
        </button>
      </form>
    </main>
  );
}

function App() {
  const [name, setName] = useState("");
  if (!boardId) return <Home />;
  return name ? <Board id={boardId} name={name} /> : <Join onJoin={setName} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

import { useEffect, useState } from "react";
import type { BoardState } from "../../../server/types.ts";
import { ASKED_KEY, askAfterBlock, defaultNoteProject, NOTE_MAX, noteProjects } from "../notes.ts";
import { postJson, useWriteNote, type WriteNote } from "./Write.tsx";

/**
 * Step 11a (28/11): free notes « j'ai fait X ». One line at the end of the project journal,
 * `- <today> — fait : <text> (board)`, so it shows in « Fait aujourd'hui » and the agents read it.
 */

function NoteResult({ note }: { note: WriteNote }) {
  if (!note) return null;
  return <p className={`wnote${note.ok ? "" : " err"}`} role="status">{note.text}</p>;
}

/** Project (native select, works with a finger), text, « Noter ». `fixed`: the project is given, no select. */
export function NoteForm({ state, project, fixed, onWritten, onResult }: { state: BoardState; project?: string | null; fixed?: boolean; onWritten?: () => void; onResult?: (n: WriteNote) => void }) {
  const list = noteProjects(state.projects);
  const [chosen, setChosen] = useState<string>(project ?? defaultNoteProject(state) ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useWriteNote();
  // The chosen project left the list (closed, journal gone): back to the default.
  useEffect(() => {
    if (!fixed && chosen && !list.some((c) => c.name === chosen)) setChosen(defaultNoteProject(state) ?? "");
  }, [list.map((c) => c.name).join("|")]);
  if (!list.length) return <p className="tnone">Aucun projet avec un journal : les notes vont dans « Journal &lt;projet&gt;.md ».</p>;
  const submit = async () => {
    if (!chosen || !text.trim()) return;
    setBusy(true);
    const r = await postJson("/api/notes", { project: chosen, text });
    setBusy(false);
    const n = r.ok ? { ok: true, text: `${chosen} : ${r.text}` } : r;
    (onResult ?? setNote)(n);
    if (r.ok) {
      setText("");
      onWritten?.();
    }
  };
  return (
    <form
      className="noteform"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!fixed && (
        <label className="nproj">
          <span className="sr">Projet de la note</span>
          <select value={chosen} disabled={busy} onChange={(e) => setChosen(e.target.value)}>
            {list.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="ntext">
        <span className="sr">Ce que tu as fait{chosen ? ` sur ${chosen}` : ""}</span>
        <input type="text" value={text} maxLength={NOTE_MAX} placeholder="J'ai fait…" disabled={busy} onChange={(e) => setText(e.target.value)} />
      </label>
      <button className="btn small" type="submit" disabled={busy || !chosen || !text.trim()}>
        {busy ? "Écriture…" : "Noter"}
      </button>
      {!onResult && <NoteResult note={note} />}
    </form>
  );
}

const readAsked = () => {
  try {
    return localStorage.getItem(ASKED_KEY);
  } catch {
    return null;
  }
};

/** Faire without a block: « Qu'as-tu fait sur X ? » after the last block of today, until noted or skipped. */
export function NoteAfterBlock({ state, now }: { state: BoardState; now: Date }) {
  const last = state.concentration?.intent.last ?? null;
  const [asked, setAsked] = useState<string | null>(readAsked);
  const [note, setNote] = useWriteNote();
  const close = () => {
    if (!last) return;
    try {
      localStorage.setItem(ASKED_KEY, last.end);
    } catch {
      // Private mode: the question comes back on reload, nothing else breaks.
    }
    setAsked(last.end);
  };
  if (!last || !askAfterBlock(last, now, asked, state.projects)) return <NoteResult note={note} />;
  return (
    <section className="band band-noteask" id="tb-note">
      <div className="band-head">
        <h2>Qu'as-tu fait sur {last.project} ?</h2>
        <p>Une ligne dans le journal du projet · elle s'affiche dans Bilan › Fait aujourd'hui</p>
      </div>
      <NoteForm state={state} project={last.project} fixed onWritten={close} onResult={setNote} />
      <button type="button" className="link" onClick={close}>
        Passer
      </button>
    </section>
  );
}

/** Step 11b: lengths offered to declare time away from the Mac after the fact (minutes). */
const AWAY_LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];

/**
 * Step 11b: « + Temps hors Mac » (Bilan): a block forgotten, or the Mac out of reach. Project, length, today or
 * yesterday; the minutes go to the project (kind « away » of the day file), nothing in the vault.
 */
export function AwayForm({ state }: { state: BoardState }) {
  const list = state.projects.filter((c) => c.column !== "closed").sort((a, b) => Number(b.column === "focus") - Number(a.column === "focus") || a.name.localeCompare(b.name, "fr"));
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState("");
  const [length, setLength] = useState(60);
  const [day, setDay] = useState<"today" | "yesterday">("today");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useWriteNote();
  const chosen = list.some((c) => c.name === project) ? project : (defaultNoteProject(state) && list.some((c) => c.name === defaultNoteProject(state)) ? defaultNoteProject(state)! : (list[0]?.name ?? ""));
  if (!list.length) return null;
  if (!open)
    return (
      <>
        <button type="button" className="link awayopen" onClick={() => setOpen(true)}>
          + Temps hors Mac
        </button>
        <NoteResult note={note} />
      </>
    );
  const submit = async () => {
    setBusy(true);
    const r = await postJson("/api/time/away", { project: chosen, minutes: length, day });
    setBusy(false);
    setNote(r);
    if (r.ok) setOpen(false);
  };
  return (
    <form
      className="noteform awayform"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="nproj">
        <span className="sr">Projet</span>
        <select value={chosen} disabled={busy} onChange={(e) => setProject(e.target.value)}>
          {list.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr">Durée</span>
        <select value={length} disabled={busy} onChange={(e) => setLength(Number(e.target.value))}>
          {AWAY_LENGTHS.map((m) => (
            <option key={m} value={m}>
              {m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ""}`}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr">Jour</span>
        <select value={day} disabled={busy} onChange={(e) => setDay(e.target.value as "today" | "yesterday")}>
          <option value="today">aujourd'hui</option>
          <option value="yesterday">hier</option>
        </select>
      </label>
      <button className="btn small" type="submit" disabled={busy || !chosen}>
        {busy ? "Écriture…" : "Ajouter"}
      </button>
      <button className="btn small ghost" type="button" disabled={busy} onClick={() => setOpen(false)}>
        Annuler
      </button>
      <NoteResult note={note} />
    </form>
  );
}

import { useState } from "react";
import type { ProjectCard, ProjectTask } from "../../../server/types.ts";
import { plain, postJson, type WriteNote } from "./Write.tsx";

/**
 * Plan step 2 (8b): tasks of the entry note (`## Tâches`), order = priority.
 * Each action writes one line of the note (« Fait » also adds a line at the end of the project journal),
 * with the guards of the vault writes (refused when the note changed since the page read it).
 */

type Row = "view" | "wait" | "edit";

function TaskRow({ t, first, last, p, busy, run }: { t: ProjectTask; first: boolean; last: boolean; p: ProjectCard; busy: boolean; run: (body: object) => Promise<boolean> }) {
  const [row, setRow] = useState<Row>("view");
  const [value, setValue] = useState("");
  const locked = t.multiline;
  const title = locked ? "Tâche sur plusieurs lignes : à modifier dans Obsidian" : undefined;
  const submit = async () => {
    const ok = await run(row === "wait" ? { action: "wait", line: t.line, reason: value } : { action: "edit", line: t.line, text: value });
    if (ok) setRow("view");
  };
  return (
    <li className={t.waiting !== null ? "twait" : ""}>
      <p className="ttext">
        {plain(t.text)}
        {t.waiting !== null && <span className="tchip">{t.waiting ? `attend · ${t.waiting}` : "en attente"}</span>}
      </p>
      {row === "view" ? (
        <div className="tact" title={title}>
          <button type="button" className="tbtn ok" disabled={busy || locked || !p.journal} title={p.journal ? "Fait : la tâche passe au journal du projet" : "Pas de journal du projet : à cocher dans Obsidian"} onClick={() => void run({ action: "done", line: t.line })}>
            ✓<span className="sr"> Fait</span>
          </button>
          {t.waiting === null ? (
            <button type="button" className="tbtn" disabled={busy || locked} title="Mettre en attente" onClick={() => (setValue(""), setRow("wait"))}>
              ⏸<span className="sr"> Mettre en attente</span>
            </button>
          ) : (
            <button type="button" className="tbtn" disabled={busy || locked} title="Reprendre" onClick={() => void run({ action: "resume", line: t.line })}>
              ▶<span className="sr"> Reprendre</span>
            </button>
          )}
          <button type="button" className="tbtn" disabled={busy || locked || first} title="Monter" onClick={() => void run({ action: "up", line: t.line })}>
            ↑<span className="sr"> Monter</span>
          </button>
          <button type="button" className="tbtn" disabled={busy || locked || last} title="Descendre" onClick={() => void run({ action: "down", line: t.line })}>
            ↓<span className="sr"> Descendre</span>
          </button>
          <button type="button" className="tbtn" disabled={busy || locked} title="Modifier le texte" onClick={() => (setValue(t.text), setRow("edit"))}>
            ✎<span className="sr"> Modifier</span>
          </button>
        </div>
      ) : (
        <form
          className="tform"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            type="text"
            autoFocus
            value={value}
            maxLength={400}
            aria-label={row === "wait" ? "Raison ou personne attendue" : "Texte de la tâche"}
            placeholder={row === "wait" ? "Qui ou quoi ? (facultatif)" : ""}
            onChange={(e) => setValue(e.target.value)}
          />
          <button className="btn small" type="submit" disabled={busy || (row === "edit" && !value.trim())}>
            {row === "wait" ? "En attente" : "Enregistrer"}
          </button>
          <button className="btn small ghost" type="button" disabled={busy} onClick={() => setRow("view")}>
            Annuler
          </button>
        </form>
      )}
    </li>
  );
}

/** POST /api/tasks for one project, with the note shown above the list. */
export function useTaskRun(p: ProjectCard, onResult: (n: WriteNote) => void) {
  const [busy, setBusy] = useState(false);
  const run = async (body: object) => {
    setBusy(true);
    const r = await postJson("/api/tasks", { project: p.name, entryRev: p.entryRev, ...body });
    setBusy(false);
    onResult(r.ok ? { ok: true, text: `${p.name} : ${r.text}` } : r);
    return r.ok;
  };
  return { busy, run };
}

/** The add form (« en tête » puts the task first: it becomes the next action). */
function AddTask({ p, busy, run, wide }: { p: ProjectCard; busy: boolean; run: (body: object) => Promise<boolean>; wide?: boolean }) {
  const [text, setText] = useState("");
  const [top, setTop] = useState(false);
  return (
    <form
      className={wide ? "ftask-add" : "tform add"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run({ action: "add", text, top })) setText("");
      }}
    >
      <input type="text" value={text} maxLength={400} placeholder={wide ? "Ajouter une tâche à ce projet" : "Nouvelle tâche"} aria-label={`Nouvelle tâche pour ${p.name}`} onChange={(e) => setText(e.target.value)} />
      <label className="top">
        <input type="checkbox" checked={top} onChange={(e) => setTop(e.target.checked)} /> en tête
      </label>
      <button className={wide ? "link" : "btn small"} type="submit" disabled={busy || !text.trim()}>
        {busy ? "Écriture…" : "Ajouter"}
      </button>
    </form>
  );
}

/**
 * Step 9e, Faire: one task per line in large type, « Fait » on the right; the other actions of 8b
 * (attente, reprendre, monter, descendre, modifier) behind a « ⋯ » button, opened by a tap (the phone has no hover).
 */
function BigTaskRow({ t, n, first, last, p, busy, run }: { t: ProjectTask; n: number; first: boolean; last: boolean; p: ProjectCard; busy: boolean; run: (body: object) => Promise<boolean> }) {
  const [row, setRow] = useState<Row | "menu">("view");
  const [value, setValue] = useState("");
  const locked = t.multiline;
  const submit = async () => {
    const ok = await run(row === "wait" ? { action: "wait", line: t.line, reason: value } : { action: "edit", line: t.line, text: value });
    if (ok) setRow("view");
  };
  const act = async (body: object) => {
    if (await run(body)) setRow("view");
  };
  return (
    <li className={t.waiting !== null ? "twait" : ""}>
      <div className="ftask-line">
        <span className="ftask-nb">{n}</span>
        <p className="ftask-tx">
          {plain(t.text)}
          {t.waiting !== null && <span className="tchip">{t.waiting ? `attend · ${t.waiting}` : "en attente"}</span>}
          {locked && <span className="tchip">plusieurs lignes : dans Obsidian</span>}
        </p>
        <button type="button" className="btn small" disabled={busy || locked || !p.journal} title={p.journal ? "La tâche passe au journal du projet" : "Pas de journal du projet : à cocher dans Obsidian"} onClick={() => void run({ action: "done", line: t.line })}>
          Fait
        </button>
        <button type="button" className="tbtn" disabled={busy || locked} aria-expanded={row !== "view"} aria-label={`Autres actions : ${plain(t.text)}`} onClick={() => setRow(row === "view" ? "menu" : "view")}>
          ⋯
        </button>
      </div>
      {row === "menu" && (
        <div className="ftask-menu">
          {t.waiting === null ? (
            <button type="button" className="link" disabled={busy} onClick={() => (setValue(""), setRow("wait"))}>
              Mettre en attente
            </button>
          ) : (
            <button type="button" className="link" disabled={busy} onClick={() => void act({ action: "resume", line: t.line })}>
              Reprendre
            </button>
          )}
          <button type="button" className="link" disabled={busy || first} onClick={() => void act({ action: "up", line: t.line })}>
            ↑ Monter
          </button>
          <button type="button" className="link" disabled={busy || last} onClick={() => void act({ action: "down", line: t.line })}>
            ↓ Descendre
          </button>
          <button type="button" className="link" disabled={busy} onClick={() => (setValue(t.text), setRow("edit"))}>
            Modifier
          </button>
        </div>
      )}
      {(row === "wait" || row === "edit") && (
        <form
          className="tform ftask-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            type="text"
            autoFocus
            value={value}
            maxLength={400}
            aria-label={row === "wait" ? "Raison ou personne attendue" : "Texte de la tâche"}
            placeholder={row === "wait" ? "Qui ou quoi ? (facultatif)" : ""}
            onChange={(e) => setValue(e.target.value)}
          />
          <button className="btn small" type="submit" disabled={busy || (row === "edit" && !value.trim())}>
            {row === "wait" ? "En attente" : "Enregistrer"}
          </button>
          <button className="btn small ghost" type="button" disabled={busy} onClick={() => setRow("view")}>
            Annuler
          </button>
        </form>
      )}
    </li>
  );
}

/** Faire (step 9e): the tasks of the project of the moment, numbered, in large type. */
export function TaskList({ p, onResult }: { p: ProjectCard; onResult: (n: WriteNote) => void }) {
  const { busy, run } = useTaskRun(p, onResult);
  if (!p.entryRev) return <p className="tnone">Note d'entrée du projet non lue.</p>;
  if (!p.tasks) return <p className="tnone">Tâches : note pas encore au format du 13/11 (pas de section « Tâches »).</p>;
  const tasks = p.tasks;
  return (
    <>
      {tasks.length ? (
        <ol className="ftasks">
          {tasks.map((t, i) => (
            <BigTaskRow key={`${t.line}:${t.text}:${t.waiting}`} t={t} n={i + 1} first={i === 0} last={i === tasks.length - 1} p={p} busy={busy} run={run} />
          ))}
        </ol>
      ) : (
        <p className="tnone">Aucune tâche ouverte.</p>
      )}
      <AddTask p={p} busy={busy} run={run} wide />
      {!p.journal && <p className="tnone">Pas de journal du projet : « Fait » se coche dans Obsidian.</p>}
    </>
  );
}

/** `startOpen`: the list is open at first (Faire); in the kanban it starts folded. */
export function Tasks({ p, onResult, startOpen = false }: { p: ProjectCard; onResult: (n: WriteNote) => void; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const { busy, run } = useTaskRun(p, onResult);
  if (!p.entryRev) return null;
  if (!p.tasks) return <p className="tnone">Tâches : note pas encore au format du 13/11</p>;
  const tasks = p.tasks;
  const waiting = tasks.filter((t) => t.waiting !== null).length;
  const next = tasks.find((t) => t.waiting === null);
  return (
    <details className="tasks" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <span className="h">Tâches</span> <span className="n">{tasks.length}</span>
        {waiting > 0 && <span className="w">{waiting} en attente</span>}
        {!open && next && <span className="first">{plain(next.text)}</span>}
      </summary>
      {tasks.length ? (
        <ol>
          {tasks.map((t, i) => (
            <TaskRow key={`${t.line}:${t.text}:${t.waiting}`} t={t} first={i === 0} last={i === tasks.length - 1} p={p} busy={busy} run={run} />
          ))}
        </ol>
      ) : (
        <p className="tnone">Aucune tâche ouverte.</p>
      )}
      <AddTask p={p} busy={busy} run={run} />
      {!p.journal && <p className="tnone">Pas de journal du projet : « Fait » se coche dans Obsidian.</p>}
    </details>
  );
}

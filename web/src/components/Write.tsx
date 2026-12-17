import { useEffect, useState } from "react";
import type { KanbanColumn, ProjectCard, Proposal, ProposalChanges } from "../../../server/types.ts";
import { composeProposal, displayText, fieldsOf, FIELD_LABEL, FIELD_ORDER, parseProposal, proposalAge, proposalProject, rankProposals, type FieldKey } from "../../../server/proposalparse.ts";

/** Plan step 2 (8a): writes in the vault from the page (cards and Manager proposals). */

export type WriteNote = { ok: boolean; text: string } | null;

export async function postJson(url: string, body: unknown): Promise<{ ok: boolean; text: string }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    return { ok: res.ok && !!data?.ok, text: data?.message ?? (res.ok ? "Fait." : "Le serveur a refusé.") };
  } catch {
    return { ok: false, text: "Serveur injoignable." };
  }
}

/** Last write result, cleared after a while. */
export function useWriteNote(): [WriteNote, (n: WriteNote) => void] {
  const [note, setNote] = useState<WriteNote>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), note.ok ? 5_000 : 12_000);
    return () => clearTimeout(t);
  }, [note]);
  return [note, setNote];
}

export const COLUMN_LABEL: Record<KanbanColumn, string> = { focus: "Focus", active: "En cours", waiting: "En attente", paused: "En pause", closed: "Clos" };
const ORDER: KanbanColumn[] = ["focus", "active", "waiting", "paused", "closed"];

export function moveCard(p: ProjectCard, to: KanbanColumn) {
  return postJson("/api/projects/move", { project: p.name, to, entryRev: p.entryRev, etatRev: p.etatRev });
}

/** "Déplacer" menu of a card: native select, works the same with a finger on the phone. */
export function MoveSelect({ p, onResult }: { p: ProjectCard; onResult: (n: WriteNote) => void }) {
  const [busy, setBusy] = useState(false);
  const targets = ORDER.filter((c) => c !== p.column && (c !== "focus" || (p.tracked && p.statut !== "clos")));
  const go = async (to: KanbanColumn) => {
    setBusy(true);
    const r = await moveCard(p, to);
    setBusy(false);
    onResult(r.ok ? { ok: true, text: `${p.name} → ${COLUMN_LABEL[to]}. ${r.text}` } : r);
  };
  return (
    <label className="move">
      <span className="sr">Déplacer {p.name}</span>
      <select
        value=""
        disabled={busy}
        onChange={(e) => {
          const to = e.target.value as KanbanColumn;
          e.target.value = "";
          if (to) void go(to);
        }}
      >
        <option value="">{busy ? "Écriture…" : "Déplacer…"}</option>
        {targets.map((c) => (
          <option key={c} value={c}>
            {COLUMN_LABEL[c]}
          </option>
        ))}
      </select>
    </label>
  );
}

export const plain = (s: string) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1");

/** What validating will write, in French. */
function changesLabel(c: ProposalChanges | null, tasks = false): string {
  if (!c) return "Écrira : rien d'autre, la case est cochée.";
  const e = c.etat;
  const parts: string[] = [];
  if (e.etape || e.etapes) parts.push(`étape ${e.etape ?? "?"}${e.etapes ? ` sur ${e.etapes}` : ""}${e.etape_nom ? ` « ${e.etape_nom} »` : ""}`);
  else if (e.etape_nom) parts.push(`nom d'étape « ${e.etape_nom} »`);
  // 8d: with a `## Tâches` section, the next action is the first task, so it is added at the top.
  if (e.next_action) parts.push(`prochaine action « ${e.next_action} »${tasks ? " (tâche en tête)" : ""}`);
  if (e.deadline) parts.push(`échéance ${e.deadline.split("-").reverse().join("/")}`);
  if (e.attente_de) parts.push(`attend « ${e.attente_de} »`);
  if (e.focus) parts.push(e.focus === "true" ? "en Focus" : "hors Focus");
  if (c.statut) parts.push(`statut ${c.statut}`);
  return `Écrira : ${parts.join(" · ")}`;
}

type Mode = "view" | "edit" | "dismiss";

/** Short age label of a proposal, from its date. */
function ageLabel(day: string | null, now: Date): string | null {
  const age = proposalAge(day, now);
  if (age === null) return null;
  return age <= 0 ? "aujourd'hui" : age === 1 ? "hier" : `il y a ${age} jours`;
}

function ProposalItem({ p, projects, withTasks, onResult, old }: { p: Proposal; projects: Set<string>; withTasks: Set<string>; onResult: (n: WriteNote) => void; old?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>("view");
  // « Modifier »: the sentence, then the fields the proposal writes, in small boxes.
  const [sentence, setSentence] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const post = async (url: string, body: unknown) => {
    setBusy(true);
    const r = await postJson(url, body);
    setBusy(false);
    onResult(r);
    if (r.ok) setMode("view");
  };
  const from = ageLabel(p.day, new Date());
  // The saved version = the sentence + a comment rebuilt from the boxes: what is corrected is what is applied.
  const version = composeProposal(sentence, fields);
  const named = proposalProject(version);
  const draftProject = named && projects.has(named) ? named : p.project;
  const draftChanges = draftProject ? parseProposal(version) : null;
  const openEdit = () => {
    setSentence(displayText(p.text));
    setFields(fieldsOf(p.changes));
    setMode("edit");
  };
  // A field with a box is one the proposal writes; an empty box drops it.
  const boxes = FIELD_ORDER.filter((k) => k in fields);
  return (
    <li className={`${p.changes ? "applies" : ""}${mode !== "view" ? " open" : ""}${old ? " old" : ""}`}>
      <p className="ptext">{plain(displayText(p.text))}</p>
      <p className="pmeta">
        <span>{changesLabel(p.changes, !!p.project && withTasks.has(p.project))}</span>
        {from && <span className="from">{from}</span>}
      </p>
      {mode === "view" && (
        <div className="pact">
          <button className="btn small" type="button" disabled={busy} onClick={() => void post("/api/proposals/validate", { id: p.id, rev: p.rev })}>
            {busy ? "Écriture…" : "Valider"}
          </button>
          <button className="btn small ghost" type="button" disabled={busy} onClick={openEdit}>
            Modifier
          </button>
          <button className="btn small ghost" type="button" disabled={busy} onClick={() => (setReason(""), setMode("dismiss"))}>
            Écarter
          </button>
        </div>
      )}
      {mode === "edit" && (
        <form
          className="pform"
          onSubmit={(e) => {
            e.preventDefault();
            void post("/api/proposals/validate", { id: p.id, rev: p.rev, text: version });
          }}
        >
          <label>
            <span className="sr">Ta version de la proposition</span>
            <textarea value={sentence} rows={3} maxLength={1000} onChange={(e) => setSentence(e.target.value)} />
          </label>
          {boxes.length > 0 && (
            <div className="pfields">
              {boxes.map((k: FieldKey) => (
                <label key={k}>
                  <span className="lbl">{FIELD_LABEL[k]}</span>
                  <input type="text" value={fields[k]} maxLength={300} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} />
                </label>
              ))}
            </div>
          )}
          <p className={`pmeta${draftChanges ? " applies" : ""}`}>
            <span>{changesLabel(draftChanges, !!draftProject && withTasks.has(draftProject))}</span>
            <span>La version du Manager reste dans le fichier, cochée « remplacée ».</span>
          </p>
          <div className="pact">
            <button className="btn small" type="submit" disabled={busy || !sentence.trim() || version === p.text}>
              {busy ? "Écriture…" : "Valider ma version"}
            </button>
            <button className="btn small ghost" type="button" disabled={busy} onClick={() => setMode("view")}>
              Annuler
            </button>
          </div>
        </form>
      )}
      {mode === "dismiss" && (
        <form
          className="pform"
          onSubmit={(e) => {
            e.preventDefault();
            void post("/api/proposals/dismiss", { id: p.id, rev: p.rev, reason });
          }}
        >
          <label>
            <span className="lbl">Pourquoi ? (facultatif, lu par le Manager)</span>
            <input type="text" value={reason} maxLength={300} placeholder="Plus d'actualité, découpage faux…" onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="pact">
            <button className="btn small warn" type="submit" disabled={busy}>
              {busy ? "Écriture…" : "Écarter"}
            </button>
            <button className="btn small ghost" type="button" disabled={busy} onClick={() => setMode("view")}>
              Annuler
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/**
 * Manager proposals (Superviseur/propositions.md and the last two briefs). 10a: at most 3 shown (Focus first,
 * then those that write something, then the newest), the others behind « + N autres », and those older than
 * 7 days behind « N anciennes masquées · voir » (nothing is written to hide them).
 */
export function Proposals({
  proposals,
  filter,
  nature,
  focus = new Set(),
  withTasks = new Set(),
  onResult,
}: {
  proposals: Proposal[];
  filter: "all" | "client" | "perso";
  nature: Map<string, string | null>;
  focus?: Set<string>;
  withTasks?: Set<string>;
  onResult: (n: WriteNote) => void;
}) {
  const [showMore, setShowMore] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const kept = proposals.filter((p) => filter === "all" || !p.project || (nature.get(p.project) ?? "perso") === filter);
  const { shown, more, expired } = rankProposals(kept, focus, new Date());
  if (!shown.length && !expired.length) return null;
  const projects = new Set(nature.keys());
  const open = [...shown, ...(showMore ? more : [])];
  const applies = open.filter((p) => p.changes).length;
  const item = (p: Proposal, old = false) => <ProposalItem key={p.id + p.rev} p={p} projects={projects} withTasks={withTasks} onResult={onResult} old={old} />;
  return (
    <details className="proposals" open={applies > 0 || (!shown.length && showOld)}>
      <summary>
        <span className="h">Propositions du Manager</span> <span className="n">{shown.length + more.length}</span>
        {applies > 0 && <span className="hint">{applies} applicable{applies > 1 ? "s" : ""} tout de suite</span>}
      </summary>
      {!shown.length && <p className="pmeta pnone">Aucune proposition récente.</p>}
      <ul>{open.map((p) => item(p))}</ul>
      {more.length > 0 && (
        <button className="btn small ghost pmore" type="button" onClick={() => setShowMore(!showMore)}>
          {showMore ? "Moins" : `+ ${more.length} autre${more.length > 1 ? "s" : ""}`}
        </button>
      )}
      {expired.length > 0 && (
        <>
          <button className="btn small ghost pmore" type="button" onClick={() => setShowOld(!showOld)}>
            {showOld ? "Masquer les anciennes" : `${expired.length} ancienne${expired.length > 1 ? "s" : ""} masquée${expired.length > 1 ? "s" : ""} · voir`}
          </button>
          {showOld && <ul className="pold">{expired.map((p) => item(p, true))}</ul>}
        </>
      )}
    </details>
  );
}

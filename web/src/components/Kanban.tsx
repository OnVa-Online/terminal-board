import { useState, type ReactNode } from "react";
import type React from "react";
import type { AgendaEvent, AgendaState, BillingDoc, BillingState, DriveState, KanbanColumn, ProjectCard, Terminal, TokenCost, UsageState, WeekTime, WipState } from "../../../server/types.ts";
import { COLUMN_LABEL, MoveSelect, moveCard, useWriteNote, type WriteNote } from "./Write.tsx";
import { Tasks } from "./Tasks.tsx";
import { NewProject } from "./Create.tsx";
import { toneOf, type Tone } from "./TerminalCard.tsx";
import { billingLine, dayLabel, eventTime, isOpenDoc } from "./Office.tsx";
import { minutes, since, usd } from "../format.ts";

export type Extra = {
  week: { minutes: number; today: number } | null;
  drive: DriveState["byProject"][number] | null;
  /** Step 5: next agenda event of the project, open quotes and invoices. */
  event: AgendaEvent | null;
  docs: BillingDoc[];
  /** Step 6: Focus project without activity for `dormantDays`. */
  dormant: WipState["dormant"][number] | null;
  /** Step 7: AI cost of the project at API rates. */
  usage: { today: TokenCost; week: TokenCost } | null;
};

/** Next event and open quotes / invoices of the project (step 5). */
function OfficeLines({ extra, now }: { extra: Extra; now: Date }) {
  const { event, docs } = extra;
  if (!event && !docs.length) return null;
  return (
    <div className="office">
      {event && (
        <p className="ev">
          {dayLabel(event.day, now)} · {eventTime(event)} · {event.title}
        </p>
      )}
      {docs.map((d) => {
        const l = billingLine(d);
        return (
          <p key={d.number} className={`doc${l.late ? " late" : ""}`}>
            {l.text}
          </p>
        );
      })}
    </div>
  );
}

/** Time this week and latest Drive file of the project (step 4). */
function OffLine({ extra, now }: { extra: Extra; now: Date }) {
  const { week, drive, usage } = extra;
  if (!week && !drive && !usage) return null;
  return (
    <p className="off">
      {week && (
        <span>
          Semaine <b>{minutes(week.minutes)}</b>
          {week.today > 0 && ` · aujourd'hui ${minutes(week.today)}`}
        </span>
      )}
      {usage && (
        <span title="Claude Code et Codex au tarif de l'API, ce que tu paierais sans abonnement">
          IA semaine <b>≈ {usd(usage.week.cost)}</b>
          {usage.today.tokens > 0 && ` · aujourd'hui ≈ ${usd(usage.today.cost)}`}
        </span>
      )}
      {drive && (
        <span>
          Drive · {drive.last.app} {since(drive.last.at, now)}
          {drive.files > 1 && ` · ${drive.files} fichiers`}
        </span>
      )}
    </p>
  );
}

type Filter = "all" | "client" | "perso";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Tous" },
  { id: "client", label: "Clients" },
  { id: "perso", label: "Perso" },
];

const pad = (n: number) => String(n).padStart(2, "0");

export function deadlineInfo(day: string, now: Date): { text: string; cls: string } {
  const [y, m, d] = day.split("-").map(Number);
  const due = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((due.getTime() - today.getTime()) / 86_400_000);
  const short = `${pad(d)}/${pad(m)}`;
  if (days < 0) return { text: `Échéance ${short} dépassée`, cls: "late" };
  if (days === 0) return { text: `Échéance aujourd'hui (${short})`, cls: "late" };
  if (days === 1) return { text: `Échéance demain (${short})`, cls: "soon" };
  if (days <= 7) return { text: `Échéance dans ${days} jours (${short})`, cls: "soon" };
  return { text: `Échéance ${short}`, cls: "" };
}

const TONE_ORDER: Tone[] = ["wait", "busy", "idle", "unknown"];
const TONE_WORD: Record<Tone, [string, string]> = {
  wait: ["t'attend", "t'attendent"],
  busy: ["travaille", "travaillent"],
  idle: ["au repos", "au repos"],
  unknown: ["état inconnu", "état inconnu"],
};

/** Live sessions of the project, counted by state; terminals without an agent are counted apart. */
function Live({ terminals }: { terminals: Terminal[] }) {
  const agents = terminals.filter((t) => t.agent !== "none");
  const others = terminals.length - agents.length;
  if (!terminals.length) return null;
  const counts = new Map<Tone, number>();
  for (const t of agents) counts.set(toneOf(t), (counts.get(toneOf(t)) ?? 0) + 1);
  return (
    <div className="live">
      {TONE_ORDER.filter((k) => counts.get(k)).map((k) => {
        const n = counts.get(k)!;
        return (
          <span key={k} className={k}>
            <i className={`ico ${k}`} />
            {n} {TONE_WORD[k][n > 1 ? 1 : 0]}
          </span>
        );
      })}
      {others > 0 && <span>{others} terminal{others > 1 ? "aux" : ""}</span>}
    </div>
  );
}

function kindLabel(p: ProjectCard): string {
  const parts: string[] = [p.nature ?? "perso"];
  if (p.statut && p.statut !== "actif") parts.push(p.statut);
  return parts.join(" · ");
}

export function ProjectTile({ p, terminals, now, compact, extra, onResult, big, actions }: { p: ProjectCard; terminals: Terminal[]; now: Date; compact: boolean; extra: Extra; onResult: (n: WriteNote) => void; big?: boolean; actions?: ReactNode }) {
  const waits = terminals.some((t) => t.agent !== "none" && toneOf(t) === "wait");
  const cls = ["pcard", p.column === "focus" ? "focus" : "", waits ? "has-wait" : "", big ? "big" : ""].filter(Boolean).join(" ");
  const dl = p.deadline && p.column !== "closed" ? deadlineInfo(p.deadline, now) : null;
  return (
    <article className={cls} data-project={p.name}>
      <div
        className="row"
        draggable
        title="Glisser sur une colonne pour déplacer"
        onDragStart={(e) => {
          e.dataTransfer.setData("text/x-tb-project", p.name);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        <p className="ptitle">{p.name}</p>
        <span className={`kind ${p.nature ?? "perso"}`}>{kindLabel(p)}</span>
      </div>
      {!compact && p.nextAction && <p className="next">{p.nextAction}</p>}
      {compact && p.nextAction && p.column === "paused" && <p className="next">{p.nextAction}</p>}
      {dl && <p className={`deadline ${dl.cls}`}>{dl.text}</p>}
      {extra.dormant && (
        <p className="dormant">
          {extra.dormant.days === null ? "Aucune activité relevée" : `Rien depuis ${extra.dormant.days} jours`} · pause ?
        </p>
      )}
      {!compact && p.waitingFor && <p className="waitfor">{p.waitingFor}</p>}
      {!compact && p.step && (
        <>
          <div className="bar" aria-hidden="true">
            <i style={{ width: `${Math.min(100, Math.round((p.step.current / p.step.total) * 100))}%` }} />
          </div>
          <p className="step">
            Étape {p.step.current} sur {p.step.total}
            {p.step.name ? ` · ${p.step.name}` : ""}
          </p>
        </>
      )}
      {!compact && <Tasks p={p} onResult={onResult} />}
      {!compact && <OfficeLines extra={extra} now={now} />}
      {!compact && <OffLine extra={extra} now={now} />}
      {actions && <div className="pactions">{actions}</div>}
      <div className="pfoot">
        <Live terminals={terminals} />
        <MoveSelect p={p} onResult={onResult} />
      </div>
    </article>
  );
}

const COLUMNS: { id: KanbanColumn; title: string }[] = [
  { id: "focus", title: "Focus" },
  { id: "active", title: "En cours" },
  { id: "waiting", title: "En attente" },
];

export type KanbanProps = {
  projects: ProjectCard[];
  terminals: Terminal[];
  /** Home folder of the Mac (`~/…` paths of the new project form). */
  home?: string | null;
  now: Date;
  week: WeekTime | null;
  drive: DriveState | null;
  agenda: AgendaState | null;
  billing: BillingState | null;
  wip: WipState | null;
  usage: UsageState | null;
};

/** What the cards show beside the project itself: time, Drive, next event, open documents, dormant flag, AI cost. */
export function useExtras({ terminals, now, week, drive, agenda, billing, wip, usage }: KanbanProps) {
  const byProject = new Map<string, Terminal[]>();
  for (const t of terminals) if (t.project) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
  // week / drive are null with a server older than step 4.
  const weekBy = new Map((week?.byProject ?? []).map((w) => [w.project, w]));
  const driveBy = new Map((drive?.byProject ?? []).map((d) => [d.project, d]));
  // agenda / billing are null with a server older than step 5.
  const eventBy = new Map<string, AgendaEvent>();
  for (const e of agenda?.events ?? []) {
    if (!e.project || eventBy.has(e.project)) continue;
    if (!e.allDay && e.end && new Date(e.end) <= now) continue;
    eventBy.set(e.project, e);
  }
  const docsBy = new Map<string, BillingDoc[]>();
  for (const d of billing?.docs ?? []) if (d.project && isOpenDoc(d)) docsBy.set(d.project, [...(docsBy.get(d.project) ?? []), d]);
  const dormantBy = new Map((wip?.dormant ?? []).map((d) => [d.project, d]));
  const usageBy = new Map((usage?.byProject ?? []).filter((u) => u.project && u.week.tokens > 0).map((u) => [u.project!, u]));
  return {
    terminalsOf: (name: string) => byProject.get(name) ?? [],
    extraOf: (name: string): Extra => ({ week: weekBy.get(name) ?? null, drive: driveBy.get(name) ?? null, event: eventBy.get(name) ?? null, docs: docsBy.get(name) ?? [], dormant: dormantBy.get(name) ?? null, usage: usageBy.get(name) ?? null }),
  };
}

/** Desktop drag and drop: a card dropped on a column writes the vault like the "Déplacer" menu. */
function useDrop(projects: ProjectCard[], onResult: (n: WriteNote) => void) {
  const [over, setOver] = useState<KanbanColumn | null>(null);
  return (col: KanbanColumn) => ({
    className: over === col ? "pcards drop" : "pcards",
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("text/x-tb-project")) return;
      e.preventDefault();
      setOver(col);
    },
    onDragLeave: () => setOver((o) => (o === col ? null : o)),
    onDrop: async (e: React.DragEvent) => {
      e.preventDefault();
      setOver(null);
      const p = projects.find((x) => x.name === e.dataTransfer.getData("text/x-tb-project"));
      if (!p || p.column === col) return;
      const r = await moveCard(p, col);
      onResult(r.ok ? { ok: true, text: `${p.name} → ${COLUMN_LABEL[col]}. ${r.text}` } : r);
    },
  });
}

export function Kanban(props: KanbanProps) {
  const { projects, now, wip } = props;
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useWriteNote();
  const drop = useDrop(projects, setNote);
  const shown = projects.filter((p) => filter === "all" || (p.nature ?? "perso") === filter);
  const col = (id: KanbanColumn) => shown.filter((p) => p.column === id);
  const { terminalsOf, extraOf } = useExtras(props);
  const over = wip && wip.count > wip.limit;
  const tile = (p: ProjectCard, compact = false) => <ProjectTile key={p.name} p={p} terminals={terminalsOf(p.name)} now={now} compact={compact} extra={extraOf(p.name)} onResult={setNote} />;
  const open = shown.filter((p) => p.column !== "paused" && p.column !== "closed").length;

  return (
    <section className="band band-projects" id="projets">
      <div className="band-head">
        <h2>Projets</h2>
        <span className="n">{open}</span>
        <p>Notes du vault et du Manager · le board y écrit</p>
        <div className="filters" role="group" aria-label="Filtre">
          {FILTERS.map((f) => (
            <button key={f.id} className="chip" type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        <button className="btn small newp" type="button" aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
          + Nouveau projet
        </button>
      </div>
      {creating && <NewProject projects={projects} terminals={props.terminals} home={props.home ?? null} onResult={setNote} onClose={() => setCreating(false)} />}
      {note && (
        <p className={`wnote${note.ok ? "" : " err"}`} role="status">
          {note.text}
        </p>
      )}
      {!projects.length ? (
        <p className="empty">Aucun projet lu dans le vault.</p>
      ) : (
        <div className="board">
          {COLUMNS.map((c) => {
            const list = col(c.id);
            const limited = c.id === "focus" && wip;
            return (
              <div className={`kcol${limited && over ? " over" : ""}`} key={c.id}>
                <h3>
                  {c.title}{" "}
                  <span className="n">{limited ? `${wip.count} / ${wip.limit}` : list.length}</span>
                </h3>
                {limited && over && (
                  <p className="over-note" role="status">
                    {wip.count} projets en Focus pour {wip.limit} places : sors-en un (Déplacer…).
                  </p>
                )}
                <div {...drop(c.id)}>{list.length ? list.map((p) => tile(p)) : <p className="empty">Aucun projet.</p>}</div>
              </div>
            );
          })}
          <div className="kcol compact">
            <h3>
              En pause <span className="n">{col("paused").length}</span>
            </h3>
            <div {...drop("paused")}>{col("paused").length ? col("paused").map((p) => tile(p, true)) : <p className="empty">Aucun projet.</p>}</div>
            <h3 className="sub">
              Clos <span className="n">{col("closed").length}</span>
            </h3>
            <div {...drop("closed")}>{col("closed").length ? col("closed").map((p) => tile(p, true)) : <p className="empty">Aucun projet.</p>}</div>
          </div>
        </div>
      )}
      <p className="knote">
        Colonnes : focus de la note d'état du Manager, puis le statut de la note d'entrée (vide = actif). Déplacer une carte (menu, ou glisser sur l'ordinateur) écrit ces champs dans le vault ; les tâches sont la section « Tâches » de la note d'entrée (l'ordre fait la priorité, « Fait » la passe au journal du projet). Chaque écriture a son commit [board] et sa ligne dans Superviseur/journal-board.md ; refusée si la note a changé depuis. Les sessions en direct sont rattachées par le projet du terminal.
        {wip ? ` Focus : ${wip.limit} places ; « pause ? » après ${wip.dormantDays} jours sans activité (temps compté, Drive, session, last_touched du Manager).` : ""}
      </p>
    </section>
  );
}

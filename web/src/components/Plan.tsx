import { useEffect, useState } from "react";
import type { AgendaEvent, BoardState, ProjectCard, Terminal } from "../../../server/types.ts";
import { Planning } from "./Day.tsx";
import { Chooser, startBlock } from "./Concentration.tsx";
import { deadlineInfo, Kanban, useExtras, type Extra } from "./Kanban.tsx";
import { BriefAnswer } from "./Create.tsx";
import { plain, Proposals, useWriteNote } from "./Write.tsx";
import { isExpired } from "../../../server/proposalparse.ts";
import { focusTasks, hashNeedsKanban, kanbanRest, sessionLine } from "../compact.ts";
import { addDays, dayKey } from "../dayplan.ts";
import { hhmm, minutes } from "../format.ts";

/** The Manager: the brief question (answer written by 8c) then the proposals (validate, edit, dismiss). */
function Manager({ state }: { state: BoardState }) {
  const [note, setNote] = useWriteNote();
  const projects = state.projects;
  const brief = state.brief ?? null;
  // 10a: proposals older than a week are hidden behind « anciennes masquées » and not counted.
  const all = state.proposals ?? [];
  const now = new Date();
  const proposals = all.filter((p) => !isExpired(p, now));
  if (!brief && !all.length) return null;
  return (
    <section className="band band-manager" id="tb-manager">
      <div className="band-head">
        <h2>Le Manager</h2>
        <p>
          {brief ? "1 question" : "pas de question"} · {proposals.length} proposition{proposals.length > 1 ? "s" : ""}
        </p>
      </div>
      {note && (
        <p className={`wnote${note.ok ? "" : " err"}`} role="status">
          {note.text}
        </p>
      )}
      {/* Step 9e: the question on the left, the proposals on the right (one column on the phone, or when one is missing). */}
      <div className={`mgr${brief && all.length ? "" : " one"}`}>
        <BriefAnswer key={brief ? brief.day : "none"} brief={brief} projects={projects} onResult={setNote} />
        <Proposals
          proposals={all}
          filter="all"
          focus={new Set(projects.filter((p) => p.column === "focus").map((p) => p.name))}
          nature={new Map(projects.map((p) => [p.name, p.nature]))}
          withTasks={new Set(projects.filter((p) => p.tasks).map((p) => p.name))}
          onResult={setNote}
        />
      </div>
    </section>
  );
}

/** « Lancer un bloc 25 / 50 min / 90 »: the middle length stands out, as in the mockup. */
function Launch({ p, durations, onStarted }: { p: ProjectCard; durations: number[]; onStarted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 11b: « Hors Mac », the block counts from its start and end, even away from the Mac.
  const [away, setAway] = useState(false);
  const go = async (m: number | null) => {
    setBusy(true);
    const e = await startBlock(p.name, m, away);
    setBusy(false);
    setErr(e);
    if (!e) onStarted();
  };
  const mid = durations[Math.floor(durations.length / 2)];
  return (
    <div className="pc-launch">
      <span className="fsub">Lancer un bloc{away ? " hors Mac" : ""}</span>
      {durations.map((m) =>
        m === mid ? (
          <button key={m} type="button" className="btn small teal" disabled={busy} aria-label={`Lancer un bloc de ${m} minutes sur ${p.name}`} onClick={() => go(m)}>
            {m} min
          </button>
        ) : (
          <button key={m} type="button" className="link" disabled={busy} aria-label={`Lancer un bloc de ${m} minutes sur ${p.name}`} onClick={() => go(m)}>
            {m}
          </button>
        ),
      )}
      {away && (
        <button type="button" className="link" disabled={busy} aria-label={`Lancer un bloc hors Mac sans durée sur ${p.name}`} onClick={() => go(null)}>
          sans durée
        </button>
      )}
      <label className="awaybox">
        <input type="checkbox" checked={away} onChange={(e) => setAway(e.target.checked)} /> Hors Mac
      </label>
      {err && <span className="err">{err}</span>}
    </div>
  );
}

/** « mar. 09:00 », « auj. 10:00 »: the next appointment of a card, short. */
function eventShort(e: AgendaEvent, now: Date): string {
  const day = e.day === dayKey(now) ? "auj." : e.day === dayKey(addDays(now, 1)) ? "dem." : new Date(e.start).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
  return e.allDay ? `${day} · journée` : `${day} ${hhmm(new Date(e.start))}`;
}

/**
 * Step 9e, a compact Focus card (`.pc` of the mockup): black band with the nature and the week's time, the name in large,
 * « Prochaine » and the two next tasks, one line for the session and the next appointment, then the block buttons.
 * The task actions stay in Faire and in the kanban.
 */
function FocusCard({ p, terminals, extra, now, durations, onStarted }: { p: ProjectCard; terminals: Terminal[]; extra: Extra; now: Date; durations: number[]; onStarted: () => void }) {
  const { next, rest } = focusTasks(p);
  const live = sessionLine(terminals);
  const dl = p.deadline ? deadlineInfo(p.deadline, now) : null;
  const nature = p.nature ?? "perso";
  return (
    <article className={`pc${live?.tone === "wait" ? " has-wait" : ""}`} data-project={p.name}>
      <div className="pc-band">
        <span>
          <i className={`pc-dot ${nature}`} aria-hidden="true" />
          {nature}
          {p.statut && p.statut !== "actif" ? ` · ${p.statut}` : ""}
        </span>
        <span>{minutes(extra.week?.minutes ?? 0)} sem.</span>
      </div>
      <div className="pc-body">
        <h3>{p.name}</h3>
        {next ? (
          <p className="pc-next">
            <span className="who">Prochaine</span>
            {plain(next)}
          </p>
        ) : (
          <p className="empty">Pas de prochaine action.</p>
        )}
        {rest.length > 0 && (
          <ol className="pc-tl">
            {rest.map((t, i) => (
              <li key={i}>{plain(t)}</li>
            ))}
          </ol>
        )}
        {(live || extra.event || extra.dormant || (dl && dl.cls)) && (
          <p className="pc-meta">
            {live && (
              <span className={`pc-live ${live.tone}`}>
                <i className={`ico ${live.tone}`} aria-hidden="true" />
                {live.text}
              </span>
            )}
            {extra.event && <span>RDV · {eventShort(extra.event, now)}</span>}
            {dl && dl.cls && <span className={`deadline ${dl.cls}`}>{dl.text}</span>}
            {extra.dormant && <span className="dormant">{extra.dormant.days === null ? "aucune activité" : `rien depuis ${extra.dormant.days} j`} · pause ?</span>}
          </p>
        )}
        <Launch p={p} durations={durations} onStarted={onStarted} />
      </div>
    </article>
  );
}

/**
 * Focus in large (3 places), as compact cards with their block buttons (POST /api/intent). A project outside Focus
 * (or « jusqu'au soir ») can still be chosen below. `rest`: the folded kanban under the cards (Planifier only).
 */
export function FocusBig({ state, now, onStarted, here, rest }: { state: BoardState; now: Date; onStarted: () => void; here?: boolean; rest?: React.ReactNode }) {
  const { projects, concentration } = state;
  const { terminalsOf, extraOf } = useExtras({
    projects,
    terminals: state.terminals,
    now,
    week: state.week ?? null,
    drive: state.drive ?? null,
    agenda: state.agenda ?? null,
    billing: state.billing ?? null,
    wip: concentration?.wip ?? null,
    usage: state.usage ?? null,
  });
  const focus = projects.filter((p) => p.column === "focus");
  const wip = concentration?.wip;
  const durations = concentration?.intent.durations ?? [25, 50, 90];
  const [other, setOther] = useState(false);
  return (
    <section className="band band-focus-big">
      <div className="band-head">
        <h2>Focus</h2>
        <span className="n">{wip ? `${wip.count} / ${wip.limit}` : focus.length}</span>
        <p>{here ? "Lance un bloc : il s'affiche ici" : "Choisis le projet du moment · lancer un bloc ouvre Faire"}</p>
      </div>
      {wip && wip.count > wip.limit && (
        <p className="over-note" role="status">
          {wip.count} projets en Focus pour {wip.limit} places : sors-en un (Déplacer… dans le kanban).
        </p>
      )}
      {focus.length ? (
        <div className="pc-grid">
          {focus.map((p) => (
            <FocusCard key={p.name} p={p} terminals={terminalsOf(p.name)} extra={extraOf(p.name)} now={now} durations={durations} onStarted={onStarted} />
          ))}
        </div>
      ) : (
        <p className="empty">Aucun projet en Focus : déplace une carte du kanban.</p>
      )}
      {concentration && (
        <div className="other-block">
          <button type="button" className="link" aria-expanded={other} onClick={() => setOther((v) => !v)}>
            {other ? "Fermer" : "Un autre projet, hors Focus, ou jusqu'au soir…"}
          </button>
          {other && <Chooser projects={projects} intent={concentration.intent} onDone={() => setOther(false)} onStarted={onStarted} />}
        </div>
      )}
      {rest}
    </section>
  );
}

const KANBAN_KEY = "tb-kanban-open";

/** A long `attente_de` is cut on the folded line; the whole text is in the title and in the kanban. */
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/** Folded or unfolded kanban, kept per browser (optional: without storage it starts folded). */
function useKanbanOpen(): [boolean, (v: boolean, keep?: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(KANBAN_KEY) === "1";
    } catch {
      return false;
    }
  });
  /** `keep: false`: opened by a link, not remembered as the choice of the user. */
  const set = (v: boolean, keep = true) => {
    setOpen(v);
    if (!keep) return;
    try {
      if (v) localStorage.setItem(KANBAN_KEY, "1");
      else localStorage.removeItem(KANBAN_KEY);
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  };
  return [open, set];
}

/** « Le reste du kanban »: one line per column, and the button that unfolds the whole kanban. */
function KanbanRest({ projects, open, setOpen }: { projects: ProjectCard[]; open: boolean; setOpen: (v: boolean) => void }) {
  const rows = kanbanRest(projects);
  return (
    <div className="krest">
      <div className="krest-head">
        <p className="fsub">Le reste du kanban</p>
        <button type="button" className="link" aria-expanded={open} aria-controls="projets" onClick={() => setOpen(!open)}>
          {open ? "Replier le kanban" : "Ouvrir le kanban"}
        </button>
      </div>
      {!open &&
        (rows.length ? (
          <ul className="krest-rows">
            {rows.map((r) => (
              <li key={r.column}>
                <b>{r.title}</b>
                <span>
                  {r.items.map((it, i) => (
                    <span key={it.name}>
                      {i > 0 && " · "}
                      {it.name}
                      {it.note && <span className="t" title={plain(it.note)}> (attend · {clip(plain(it.note), 48)})</span>}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Rien d'autre en cours, en attente ou en pause.</p>
        ))}
    </div>
  );
}

/** Planifier: the Manager, the day line and the week band, Focus in compact cards, the kanban folded (step 9e) or whole. */
export function Plan({ state, now, onStarted }: { state: BoardState; now: Date; onStarted: () => void }) {
  const [open, setOpen] = useKanbanOpen();
  // A link to a card outside Focus (`#projet/<name>`, 8d) unfolds the kanban; useHashTarget then finds the card.
  const projects = state.projects;
  useEffect(() => {
    const check = () => {
      if (hashNeedsKanban(location.hash, projects)) setOpen(true, false);
    };
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.length]);
  return (
    <>
      <Manager state={state} />
      {state.agenda && <Planning state={state} now={now} />}
      <FocusBig state={state} now={now} onStarted={onStarted} rest={<KanbanRest projects={projects} open={open} setOpen={setOpen} />} />
      {open && <Kanban
        projects={state.projects}
        terminals={state.terminals}
        home={state.home}
        now={now}
        week={state.week ?? null}
        drive={state.drive ?? null}
        agenda={state.agenda ?? null}
        billing={state.billing ?? null}
        wip={state.concentration?.wip ?? null}
        usage={state.usage ?? null}
      />}
    </>
  );
}

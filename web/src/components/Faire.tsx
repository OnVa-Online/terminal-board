import { useState } from "react";
import { AGENT_LABEL, type BoardState, type DriveFile, type ProjectCard, type Terminal } from "../../../server/types.ts";
import { endBlock, NotifyLine } from "./Concentration.tsx";
import { FocusBig } from "./Plan.tsx";
import { TaskList } from "./Tasks.tsx";
import { toneOf, useFocus, type Tone } from "./TerminalCard.tsx";
import { dayLabel, eventTime } from "./Office.tsx";
import { costLine } from "./Usage.tsx";
import { useWriteNote } from "./Write.tsx";
import { ReminderBand } from "./Reminders.tsx";
import { NoteAfterBlock } from "./Notes.tsx";
import { dayKey, elsewhere, managerReminder } from "../dayplan.ts";
import { hhmm, minutes, since, usd, when } from "../format.ts";
import type { View } from "../views.ts";

/** « Manager : 1 question · 6 propositions → Planifier ». One quiet line; nothing when there is nothing to remind. */
export function ManagerLine({ state, now }: { state: BoardState; now: Date }) {
  const r = managerReminder(state.brief ?? null, state.proposals ?? [], now);
  if (!r) return null;
  const parts = [r.question ? "1 question" : null, r.proposals ? `${r.proposals} proposition${r.proposals > 1 ? "s" : ""}` : null].filter(Boolean);
  return (
    <p className="manager-line">
      <span className="lbl">Manager</span> {parts.join(" · ")}
      {r.briefDate && <span className="from"> · brief du {r.briefDate}</span>}{" "}
      <a href={r.href}>→ Planifier</a>
    </p>
  );
}

const sameProject = (f: DriveFile, p: ProjectCard) => f.project === p.name;

const STATE_WORD: Record<Tone, string> = { wait: "t'attend", busy: "travaille", idle: "au repos", unknown: "état inconnu" };

/** A session of the project, on one line: state icon, agent and state, « Aller au terminal ». */
function SessionRow({ t, now, frozen }: { t: Terminal; now: Date; frozen: boolean }) {
  const { focus, error, pending } = useFocus(t.id);
  const tone = toneOf(t);
  const at = when(t.since, now);
  return (
    <li className={tone === "wait" ? "wait" : ""}>
      <span className="fsession">
        <i className={`ico ${tone}`} aria-hidden="true" />
        <span>
          {AGENT_LABEL[t.agent]} {STATE_WORD[tone]}
          {at && <span className="t"> · {at}</span>}
          {error && <span className="err"> · {error}</span>}
        </span>
      </span>
      <button type="button" className="link" onClick={focus} disabled={pending || frozen}>
        {pending ? "…" : "Aller au terminal"}
      </button>
    </li>
  );
}

/** « Ailleurs » pill whose project has a session waiting: « Aller au terminal » on its first waiting session. */
function GoWaiting({ id, frozen }: { id: string; frozen: boolean }) {
  const { focus, pending } = useFocus(id);
  return (
    <button type="button" className="link" onClick={focus} disabled={pending || frozen}>
      {pending ? "…" : "Aller au terminal"}
    </button>
  );
}

/**
 * Step 9e, the hero of Faire: the project of the moment in very large type, a thick gauge, the minutes of the block
 * in large figures, today's time and AI cost in small, « Changer de projet » and « Terminer le bloc ».
 */
function Hero({ state, now, onOpen }: { state: BoardState; now: Date; onOpen: (v: View) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const c = state.concentration!;
  const cur = c.intent.current!;
  const start = new Date(cur.startedAt);
  const elapsed = Math.max(0, Math.floor((now.getTime() - start.getTime()) / 60_000));
  const total = cur.endsAt ? Date.parse(cur.endsAt) - start.getTime() : 0;
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round(((now.getTime() - start.getTime()) / total) * 100))) : null;
  const left = cur.endsAt ? Math.max(0, Math.ceil((Date.parse(cur.endsAt) - now.getTime()) / 60_000)) : null;
  const week = state.week?.byProject.find((w) => w.project === cur.project) ?? null;
  const usage = state.usage?.byProject.find((u) => u.project === cur.project) ?? null;
  const all = state.usage?.scannedAt ? state.usage.today : null;
  return (
    <section className={`hero${cur.drift ? " drifting" : ""}${cur.away ? " away" : ""}`}>
      <p className="fsub">
        {cur.away ? "Hors Mac" : "Projet du moment"} · {cur.planned ? `bloc de ${cur.planned} min` : cur.away ? "sans durée" : "jusqu'au soir"} lancé à {hhmm(start)}
        {cur.endsAt && left !== null && ` · fin à ${hhmm(new Date(cur.endsAt))}, reste ${minutes(left)}`}
        {!cur.inFocus && <span className="tag warn">hors Focus</span>}
      </p>
      <h2>{cur.project}</h2>
      {pct !== null && (
        <div className="hmeter" role="progressbar" aria-label={`${elapsed} minutes sur ${cur.planned}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
      {cur.drift && (
        <p className="drift" role="status">
          Dérive : tu es sur <b>{cur.drift.project}</b> depuis {minutes(cur.drift.minutes)}.
        </p>
      )}
      <div className="hstats">
        <span className="k">
          {elapsed}
          <small>{cur.planned ? `/ ${cur.planned} min` : "min"}</small>
        </span>
        {!cur.away && (
          <span className="k">
            {cur.on}
            <small>sur le projet</small>
          </span>
        )}
        {!cur.away && (
          <span className="k">
            {cur.off}
            <small>ailleurs</small>
          </span>
        )}
        {!cur.away && cur.none > 0 && (
          <span className="k">
            {cur.none}
            <small>hors projet</small>
          </span>
        )}
        <div className="acts">
          <button type="button" className="link" onClick={() => onOpen("planifier")}>
            Changer de projet
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const e = await endBlock();
              setErr(e);
              if (!e) onOpen("bilan");
            }}
          >
            Terminer le bloc
          </button>
        </div>
      </div>
      <p className="hmeta">
        <span>
          Aujourd'hui sur ce projet <b>{minutes(week?.today ?? 0)}</b>
        </span>
        <span title="Claude Code et Codex au tarif de l'API, ce que tu paierais sans abonnement">
          IA du jour {usage && usage.today.tokens > 0 ? <b>{costLine(usage.today)}</b> : "rien sur ce projet"}
          {all && all.tokens > 0 && <> · en tout ≈ {usd(all.cost)}</>}
        </span>
        <span>{cur.away ? "Compté à la fin : la durée du bloc, moins le temps mesuré au Mac pendant ce temps" : `Dérive après ${c.intent.driftMinutes} min de suite ailleurs`}</span>
        {err && <span className="err">{err}</span>}
      </p>
      <NotifyLine />
    </section>
  );
}

/** Below the hero: the tasks on the left; sessions, Drive documents and next appointment on the right; « Ailleurs ». */
function Work({ state, now, frozen }: { state: BoardState; now: Date; frozen: boolean }) {
  const [note, onResult] = useWriteNote();
  const cur = state.concentration!.intent.current!;
  const p = state.projects.find((x) => x.name === cur.project) ?? null;
  const terminals = state.terminals.filter((t) => t.project === cur.project);
  const sessions = terminals.filter((t) => t.agent !== "none");
  const today = dayKey(now);
  const event = (state.agenda?.events ?? []).find((e) => e.project === cur.project && (e.allDay ? e.day >= today : !e.end || new Date(e.end) > now)) ?? null;
  const docs = [...(state.drive?.open ?? []).filter((f) => p && sameProject(f, p)).map((f) => ({ f, open: true })), ...(state.drive?.recent ?? []).filter((f) => p && sameProject(f, p)).map((f) => ({ f, open: false }))];
  const others = elsewhere(cur.project, state.terminals, state.agenda?.events ?? [], now);
  return (
    <section className="band band-work">
      {note && (
        <p className={`wnote${note.ok ? "" : " err"}`} role="status">
          {note.text}
        </p>
      )}
      <div className="work">
        <div className="fbox">
          <p className="fsub">Tâches · l'ordre fait la priorité</p>
          {p ? <TaskList p={p} onResult={onResult} /> : <p className="empty">Projet du moment introuvable dans le kanban du vault.</p>}
        </div>
        <div className="side">
          <div className="fbox">
            <p className="fsub">Sessions de ce projet</p>
            {sessions.length ? (
              <ul className="list">
                {sessions.map((t) => (
                  <SessionRow key={t.id} t={t} now={now} frozen={frozen} />
                ))}
              </ul>
            ) : (
              <p className="empty">Aucune session ouverte sur ce projet.</p>
            )}
            {terminals.length > sessions.length && (
              <p className="off">
                {terminals.length - sessions.length} autre{terminals.length - sessions.length > 1 ? "s" : ""} {terminals.length - sessions.length > 1 ? "terminaux" : "terminal"} sans agent
              </p>
            )}
          </div>
          <div className="fbox">
            <p className="fsub">Documents · Drive</p>
            {docs.length ? (
              <ul className="list">
                {docs.map(({ f, open }, i) => (
                  <li key={`${f.folder}${f.name}${i}`}>
                    <span>
                      {f.name} <span className="t">{f.app}</span>
                    </span>
                    <span className="t">{open ? "ouvert" : since(f.at, now)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">Aucun fichier du Drive récent pour ce projet.</p>
            )}
          </div>
          <div className="fbox">
            <p className="fsub">Prochain rendez-vous</p>
            {event ? (
              <p className="faire-ev">
                {event.title}
                <br />
                <span className="t">
                  {dayLabel(event.day, now)} · {eventTime(event)}
                </span>
              </p>
            ) : (
              <p className="empty">{state.agenda?.ok ? `Aucun rendez-vous lié au projet d'ici ${state.agenda.days} jours.` : "Agenda non lu."}</p>
            )}
          </div>
        </div>
      </div>
      {others.length > 0 && (
        <>
          <p className="fsub else-title">Ailleurs</p>
          <div className="else-pills">
            {others.map((o) => {
              const waitId = o.waiting ? state.terminals.find((t) => t.project === o.project && t.agent !== "none" && toneOf(t) === "wait")?.id : undefined;
              return (
                <div key={o.project} className={`else-pill${o.waiting ? " wait" : ""}`}>
                  {o.waiting > 0 ? <i className="ico wait" aria-hidden="true" /> : o.busy > 0 ? <i className="ico busy" aria-hidden="true" /> : null}
                  <b>{o.project}</b>
                  <span className="t">
                    {[
                      o.waiting > 0 ? (o.waiting > 1 ? `${o.waiting} sessions t'attendent` : "t'attend") : null,
                      o.busy > 0 ? (o.busy > 1 ? `${o.busy} sessions travaillent` : "travaille") : null,
                      o.event ? `rendez-vous ${eventTime(o.event)}${new Date(o.event.start) > now ? "" : " (en cours)"}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {waitId && <GoWaiting id={waitId} frozen={frozen} />}
                </div>
              );
            })}
          </div>
        </>
      )}
      <ManagerLine state={state} now={now} />
    </section>
  );
}

/**
 * Faire (plan step 9b): the project of the moment in large, with its tasks (Fait, attente…), its sessions,
 * its Drive documents, its next appointment, its time and AI cost of the day; the other projects reduced to a line
 * when they have something; the Manager's reminder. Without a block: the Focus projects with their block buttons.
 */
export function Faire({ state, now, frozen, onOpen }: { state: BoardState; now: Date; home: string | null; frozen: boolean; onOpen: (v: View) => void }) {
  const c = state.concentration;
  const cur = c?.intent.current ?? null;
  if (c && cur) {
    return (
      <>
        <Hero state={state} now={now} onOpen={onOpen} />
        <Work state={state} now={now} frozen={frozen} />
      </>
    );
  }
  return (
    <>
      <NoteAfterBlock state={state} now={now} />
      <ReminderBand state={state} now={now} />
      <section className="band band-faire">
        <div className="band-head">
          <h2>Faire</h2>
          <p>Aucun projet du moment · lance un bloc depuis un projet en Focus</p>
        </div>
        {!c && <p className="empty">Concentration non lue.</p>}
        <ManagerLine state={state} now={now} />
      </section>
      {c && <FocusBig state={state} now={now} onStarted={() => undefined} here />}
    </>
  );
}

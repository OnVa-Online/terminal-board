import { useState } from "react";
import { AwayForm, NoteForm } from "./Notes.tsx";
import { PERIODS, USAGE_AGENTS, USAGE_LABEL, type AgentCost, type BilanState, type BoardState, type Period, type ProjectCard } from "../../../server/types.ts";
import { Week } from "./Desk.tsx";
import { AGENDA_ERROR, Billing, billingLine, EventRow } from "./Office.tsx";
import { Switches } from "./Concentration.tsx";
import { ManagerLine } from "./Faire.tsx";
import { COLUMN_LABEL, moveCard, plain, useWriteNote } from "./Write.tsx";
import { addDays, dayKey } from "../dayplan.ts";
import { dayBars, driftCount, firstOf, focusCandidates, focusMoves, PERIOD_LABEL, periodTitle, projectRows, toEur } from "../bilan.ts";
import { hhmm, minutes, tokens, usd } from "../format.ts";

const short = (day: string | null) => (day ? day.split("-").reverse().slice(0, 2).join("/") : "");

/** "≈ 158 €", "≈ 4,37 €". */
function eurText(n: number | null): string {
  if (n === null) return "—";
  if (n > 0 && n < 0.01) return "< 0,01 €";
  return `≈ ${n.toLocaleString("fr-FR", { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 })} €`;
}

/** Tokens and $ cells, with the split per agent when asked (a tap, not a tooltip: the phone has none). */
function UsageCells({ c, eur, agents }: { c: AgentCost | null; eur: BilanState["eur"]; agents: boolean }) {
  if (!c || !c.all.tokens) {
    return (
      <>
        <td className="num dim">—</td>
        <td className="num dim">—</td>
        <td className="num dim">—</td>
      </>
    );
  }
  const split = (f: (x: AgentCost["all"]) => string) =>
    agents && (
      <small className="agents">
        {USAGE_AGENTS.filter((a) => c[a].tokens > 0).map((a) => (
          <span key={a}>
            {USAGE_LABEL[a]} {f(c[a])}
          </span>
        ))}
      </small>
    );
  return (
    <>
      <td className="num">
        {tokens(c.all.tokens)}
        {c.all.unpriced > 0 && <small className="dim"> dont {tokens(c.all.unpriced)} sans tarif</small>}
        {split((x) => tokens(x.tokens))}
      </td>
      <td className="num">
        ≈ {usd(c.all.cost)}
        {split((x) => usd(x.cost))}
      </td>
      <td className="num">{eurText(toEur(c.all.cost, eur))}</td>
    </>
  );
}

function AgentsToggle({ on, set }: { on: boolean; set: (v: boolean) => void }) {
  return (
    <button className="chip" type="button" aria-pressed={on} onClick={() => set(!on)}>
      Détail par agent
    </button>
  );
}

/** Time and tokens over today, the week, the month and everything (plan step 9c). */
function Totals({ b, agents, setAgents }: { b: BilanState; agents: boolean; setAgents: (v: boolean) => void }) {
  const since = firstOf(b.time.since, ...USAGE_AGENTS.map((a) => b.usage.since[a]));
  return (
    <div className="week bilan-table">
      <div className="week-head">
        <h3>Temps et tokens</h3>
        <div className="filters">
          <AgentsToggle on={agents} set={setAgents} />
        </div>
      </div>
      <div className="tscroll">
        <table className="btable">
          <thead>
            <tr>
              <th />
              <th className="num">Temps compté</th>
              <th className="num">Tokens</th>
              <th className="num">$ (tarif API)</th>
              <th className="num">€</th>
            </tr>
          </thead>
          <tbody>
            {PERIODS.map((p) => (
              <tr key={p} className={p === "total" ? "total" : ""}>
                <th scope="row">
                  {periodTitle(p, since).title}
                  {periodTitle(p, since).sub && <small className="dim">{periodTitle(p, since).sub}</small>}
                </th>
                <td className="num">{minutes(b.time.totals[p])}</td>
                <UsageCells c={b.usage.totals[p]} eur={b.eur} agents={agents} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <UsageNote b={b} />
    </div>
  );
}

function UsageNote({ b }: { b: BilanState }) {
  const u = b.usage;
  const sinceParts = [b.time.since && `temps depuis le ${short(b.time.since)}`, ...USAGE_AGENTS.map((a) => u.since[a] && `${USAGE_LABEL[a]} depuis le ${short(u.since[a]!)}`)].filter(Boolean);
  return (
    <p className="knote">
      {u.history === "running" && "Reprise de l'historique des tokens en cours : le mois et le total vont grossir. "}
      {u.history === "error" && "Historique des tokens non relu (nouvel essai dans une heure). "}
      {sinceParts.length > 0 && `Total : ${sinceParts.join(", ")}. `}
      Claude Code efface ses sessions après 30 jours ; les totaux par jour restent (~/.terminal-board/usage/). Temps estimé (clavier ou souris, app au premier plan).
      Coût au tarif standard de l'API, sans abonnement (config/prices.json)
      {b.eur ? `, euros au taux fixe du ${short(b.eur.date)} (1 $ = ${b.eur.perUsd.toLocaleString("fr-FR")} €)` : ", pas de taux en euros dans config/prices.json"}.
      {u.unpriced.length > 0 && ` Sans tarif public : ${u.unpriced.join(", ")}.`}
    </p>
  );
}

/** The same table per project, for one period. */
function ByProject({ b, cards, agents }: { b: BilanState; cards: ProjectCard[]; agents: boolean }) {
  const [period, setPeriod] = useState<Period>("week");
  const rows = projectRows(b, period);
  const nature = new Map(cards.map((c) => [c.name, c.nature]));
  return (
    <div className="week bilan-table">
      <div className="week-head">
        <h3>Par projet</h3>
        <div className="filters" role="group" aria-label="Période">
          {PERIODS.map((p) => (
            <button key={p} className="chip" type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}>
              {PERIOD_LABEL[p]}
            </button>
          ))}
        </div>
      </div>
      {rows.length ? (
        <div className="tscroll">
          <table className="btable">
            <thead>
              <tr>
                <th>Projet</th>
                <th className="num">Temps</th>
                <th className="num">Tokens</th>
                <th className="num">$</th>
                <th className="num">€</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.project ?? "-"}>
                  <th scope="row" className={`pname ${r.project === null ? "none" : nature.get(r.project) === "client" ? "client" : "perso"}`}>
                    {r.project ?? "Hors projet"}
                  </th>
                  <td className="num">{r.minutes ? minutes(r.minutes) : "—"}</td>
                  <UsageCells c={r.usage} eur={b.eur} agents={agents} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="empty">Rien de compté sur cette période.</p>
      )}
    </div>
  );
}

/** `- <today> — fait : …` of the project journals: the board's « Fait » and the agents'. */
function DoneToday({ b, state }: { b: BilanState; state: BoardState }) {
  return (
    <div className="fbox">
      <p className="fsub">Fait aujourd'hui · journaux des projets</p>
      {/* Step 11a: free note « j'ai fait X », one line at the end of the project journal. */}
      <NoteForm state={state} />
      {b.done.length ? (
        <ul className="list">
          {b.done.map((d, i) => (
            <li key={i}>
              <span>
                <b>{d.project}</b> · {plain(d.text)}
              </span>
              {d.by && <span className="t">{d.by}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Rien de noté « fait » aujourd'hui dans les journaux des projets.</p>
      )}
    </div>
  );
}

/** Step 9e: time per project today, the part spent in a « projet du moment » block in solid, the rest lighter. */
function DayBars({ state }: { state: BoardState }) {
  const bars = dayBars(state.bilan, state.concentration?.intent.current ?? null);
  const max = Math.max(1, ...bars.map((x) => x.minutes));
  const nature = new Map(state.projects.map((p) => [p.name, p.nature]));
  return (
    <div className="fbox">
      <p className="fsub">Temps par projet aujourd'hui</p>
      {bars.length ? (
        <>
          <ul className="dbars">
            {bars.map((x) => (
              <li key={x.project ?? "-"} className={x.project === null ? "none" : nature.get(x.project) === "client" ? "client" : "perso"}>
                <span className="dname">{x.project ?? "Hors projet"}</span>
                <span className="dbar" role="img" aria-label={`${minutes(x.minutes)}, dont ${minutes(x.inBlock)} en bloc`}>
                  <i style={{ width: `${(x.minutes / max) * 100}%` }} />
                  <em style={{ width: `${(x.inBlock / max) * 100}%` }} />
                </span>
                <span className="dval">{minutes(x.minutes)}</span>
                {!!x.away && <span className="daway">dont {minutes(x.away)} hors Mac</span>}
              </li>
            ))}
          </ul>
          <p className="dlegend">
            <span>
              <i /> en bloc
            </span>
            <span>
              <i className="l" /> hors bloc
            </span>
          </p>
        </>
      ) : (
        <p className="empty">Rien de compté aujourd'hui.</p>
      )}
      <AwayForm state={state} />
    </div>
  );
}

/** Step 9e: the day in six figures, each said once (the tables below give the detail). */
function Kpis({ state }: { state: BoardState }) {
  const b = state.bilan;
  const t = state.concentration?.switches.today ?? null;
  const { drifts, unknown } = driftCount(b.blocks);
  const cost = b.usage.totals.day.all;
  const eur = toEur(cost.cost, b.eur);
  return (
    <div className="kpis">
      <div className="kpi">
        <b>{minutes(b.time.totals.day)}</b>
        <small>comptées aujourd'hui</small>
      </div>
      <div className="kpi">
        <b>{b.done.length}</b>
        <small>tâche{b.done.length > 1 ? "s" : ""} faite{b.done.length > 1 ? "s" : ""}</small>
      </div>
      <div className="kpi">
        <b>{b.blocks.length}</b>
        <small>
          bloc{b.blocks.length > 1 ? "s" : ""} terminé{b.blocks.length > 1 ? "s" : ""}
          {b.blocks.length > unknown ? ` · ${drifts} dérive${drifts > 1 ? "s" : ""}` : ""}
        </small>
      </div>
      <div className="kpi">
        <b>{t ? t.switches : "—"}</b>
        <small>changement{t && t.switches > 1 ? "s" : ""} de projet</small>
      </div>
      <div className="kpi">
        <b>{t?.longest ? minutes(t.longest.minutes) : "—"}</b>
        <small>plus long bloc{t?.longest ? ` · ${t.longest.project}` : ""}</small>
      </div>
      <div className="kpi" title="Claude Code, Codex, Antigravity et Vibe au tarif de l'API, ce que tu paierais sans abonnement">
        <b>{cost.tokens ? usd(cost.cost) : "0 $"}</b>
        <small>
          IA au tarif API{eur !== null && cost.tokens ? ` · ${eurText(eur)}` : ""}
        </small>
      </div>
    </div>
  );
}

/** Switches, longest run, finished blocks and their drifts (step 6 data). */
function Concentration({ state, now }: { state: BoardState; now: Date }) {
  const b = state.bilan;
  const { drifts, unknown } = driftCount(b.blocks);
  return (
    <div className="week">
      <div className="week-head">
        <h3>Concentration</h3>
        <div className="week-totals">
          <span>
            <b>{b.blocks.length}</b> bloc{b.blocks.length > 1 ? "s" : ""} terminé{b.blocks.length > 1 ? "s" : ""}
          </span>
          {b.blocks.length > unknown && (
            <span>
              <b>{drifts}</b> dérive{drifts > 1 ? "s" : ""}
            </span>
          )}
        </div>
      </div>
      {b.blocks.length > 0 && (
        <ul className="list">
          {b.blocks.map((x) => (
            <li key={x.start}>
              <span>
                <span className="etime">
                  {hhmm(new Date(x.start))}–{hhmm(new Date(x.end))}
                </span>{" "}
                <b>{x.project}</b> · {x.planned ? `${x.planned} min prévues` : "jusqu'au soir"} · {minutes(x.on)} sur le projet
                {x.off > 0 && `, ${minutes(x.off)} ailleurs`}
                {x.none > 0 && `, ${minutes(x.none)} hors projet`}
                {typeof x.drifts === "number" && x.drifts > 0 && <span className="tag warn-text">{x.drifts} dérive{x.drifts > 1 ? "s" : ""}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state.concentration && <Switches switches={state.concentration.switches} now={now} />}
      {unknown > 0 && <p className="knote">Dérives comptées pour les blocs terminés depuis le 15/11.</p>}
    </div>
  );
}

/** Invoices without a payment noted, waiting projects without activity, the brief's question, dormant Focus. */
function FollowUp({ state }: { state: BoardState }) {
  const b = state.bilan;
  const invoices = (state.billing?.docs ?? []).filter((d) => d.kind === "invoice" && d.status === "unpaid");
  const question = state.brief && state.brief.answers.length === 0 ? state.brief : null;
  const dormant = state.concentration?.wip.dormant ?? [];
  const n = invoices.length + b.followUp.length + (question ? 1 : 0) + dormant.length;
  return (
    <div className="fbox">
      <p className="fsub">À relancer{n ? ` · ${n}` : ""}</p>
      {n === 0 ? (
        <p className="empty">Rien à relancer.</p>
      ) : (
        <ul className="list">
          {question && (
            <li>
              <span>
                <b>Manager</b> · question du brief du {short(question.day)} sans réponse
              </span>
              <a className="t" href="#question">
                → Répondre
              </a>
            </li>
          )}
          {invoices.map((d) => {
            const l = billingLine(d);
            return (
              <li key={d.number} className={l.late ? "late" : ""}>
                <span>
                  <b>{d.project ?? d.client}</b> · {l.text}
                </span>
              </li>
            );
          })}
          {b.followUp.map((f) => (
            <li key={`w-${f.project}`}>
              <span>
                <b>{f.project}</b> · en attente{f.waitingFor ? ` de ${plain(f.waitingFor)}` : ""} · {f.days === null ? "aucune activité connue" : `sans activité depuis ${f.days} j`}
              </span>
            </li>
          ))}
          {dormant.map((d) => (
            <li key={`d-${d.project}`}>
              <span>
                <b>{d.project}</b> · en Focus, pause ? · {d.days === null ? "aucune activité vue" : `rien depuis ${d.days} j`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="knote">Projet en attente : relancé après {b.followUpDays} jours sans activité (temps compté, Drive, session, dernière touche du Manager).</p>
    </div>
  );
}

/** Tomorrow's appointments and the Focus of tomorrow (« Garder ces Focus »: the existing card moves, one commit per project). */
function Tomorrow({ state, now }: { state: BoardState; now: Date }) {
  const [note, setNote] = useWriteNote();
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const cards = state.projects;
  const limit = state.concentration?.wip.limit ?? 3;
  const current = new Set(cards.filter((c) => c.column === "focus").map((c) => c.name));
  const pick = chosen ?? current;
  const candidates = focusCandidates(cards).sort((a, b) => Number(current.has(b.name)) - Number(current.has(a.name)) || a.name.localeCompare(b.name, "fr"));
  const moves = focusMoves(cards, pick);
  const tomorrow = dayKey(addDays(now, 1));
  const agenda = state.agenda;
  const events = (agenda?.events ?? []).filter((e) => e.day === tomorrow).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
  const first = events.find((e) => !e.allDay) ?? events[0] ?? null;
  const toggle = (name: string) => {
    const next = new Set(pick);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setChosen(next);
  };
  const keep = async () => {
    setBusy(true);
    let done = 0;
    for (const m of moves) {
      const r = await moveCard(m.card, m.to);
      if (!r.ok) {
        setNote({ ok: false, text: `${done ? `${done} projet${done > 1 ? "s" : ""} déjà écrit${done > 1 ? "s" : ""}, puis refus pour ` : "Refus pour "}${m.card.name} : ${r.text}` });
        setBusy(false);
        setChosen(null);
        return;
      }
      done++;
    }
    setNote({ ok: true, text: `Focus de demain gardés (${done} projet${done > 1 ? "s" : ""} changé${done > 1 ? "s" : ""}, un commit chacun).` });
    setBusy(false);
    setChosen(null);
  };
  return (
    <section className="band band-tomorrow">
      <div className="band-head">
        <h2>Préparer demain</h2>
        <p>{first ? `${first.allDay ? "journée" : hhmm(new Date(first.start))} · ${first.title}${first.project ? ` (${first.project})` : ""}${events.length > 1 ? ` · ${events.length} rendez-vous` : ""}` : agenda?.ok ? "Aucun rendez-vous demain" : "Agenda non lu"}</p>
      </div>
      {!agenda?.ok ? (
        <p className="empty">{agenda?.error === "starting" ? "Lecture de l'agenda…" : `Agenda non lu (${AGENDA_ERROR[agenda?.error ?? ""] ?? agenda?.error ?? "inconnu"}).`}</p>
      ) : events.length > 1 ? (
        <ul className="list tomorrow-ev">
          {events.map((e) => (
            <EventRow key={e.id} e={e} now={now} />
          ))}
        </ul>
      ) : null}
      <p className="fsub">
        Focus de demain · <span className={pick.size > limit ? "warn-text" : ""}>{pick.size} / {limit} places</span>
      </p>
      {note && (
        <p className={`wnote${note.ok ? "" : " err"}`} role="status">
          {note.text}
        </p>
      )}
      <div className="focus-pick" role="group" aria-label="Focus de demain">
        {candidates.map((c) => (
          <button key={c.name} className="chip" type="button" aria-pressed={pick.has(c.name)} disabled={busy || (!pick.has(c.name) && pick.size >= limit)} onClick={() => toggle(c.name)}>
            {c.name}
            {c.column !== "focus" && c.column !== "active" && <small> · {COLUMN_LABEL[c.column].toLowerCase()}</small>}
          </button>
        ))}
      </div>
      <div className="focus-keep">
        <button className="btn small" type="button" disabled={busy || !moves.length || pick.size > limit} onClick={() => void keep()}>
          Garder ces Focus
        </button>
        {moves.length > 0 && (
          <span className="tag">
            {moves.map((m) => `${m.card.name} → ${COLUMN_LABEL[m.to]}`).join(" · ")}
          </span>
        )}
        {chosen && moves.length > 0 && (
          <button className="btn small ghost" type="button" disabled={busy} onClick={() => setChosen(null)}>
            Annuler
          </button>
        )}
      </div>
      <p className="knote">Écrit « focus » dans la note d'état du Manager, projet par projet (un commit [board] chacun). Un projet qui sort du Focus retourne dans la colonne de son statut.</p>
    </section>
  );
}

/**
 * Bilan (plan step 9c, layout of step 9e): six tiles for the day, then done today, time per project in / out of a block
 * and the follow-ups side by side; tomorrow; then the detail of 9c (time and tokens over periods, per project,
 * concentration, the week, quotes and invoices).
 */
export function Bilan({ state, now }: { state: BoardState; now: Date }) {
  const [agents, setAgents] = useState(false);
  const b = state.bilan;
  return (
    <>
      <section className="band band-bilan">
        <div className="band-head">
          <h2>Bilan</h2>
          <p>La journée d'un coup d'œil · le détail plus bas</p>
        </div>
        <ManagerLine state={state} now={now} />
        {b && (
          <>
            <Kpis state={state} />
            <div className="grid3">
              <DoneToday b={b} state={state} />
              <DayBars state={state} />
              <FollowUp state={state} />
            </div>
          </>
        )}
      </section>
      {b && <Tomorrow state={state} now={now} />}
      <section className="band band-detail">
        <div className="band-head">
          <h2>Le détail</h2>
          <p>Temps et tokens · concentration · semaine · devis et factures</p>
        </div>
        {b && (
          <>
            <Totals b={b} agents={agents} setAgents={setAgents} />
            <ByProject b={b} cards={state.projects} agents={agents} />
            <Concentration state={state} now={now} />
          </>
        )}
        {state.week && <Week week={state.week} />}
        {state.billing && <Billing billing={state.billing} />}
      </section>
    </>
  );
}

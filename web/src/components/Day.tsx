import { useEffect, useRef, useState } from "react";
import type { BoardState } from "../../../server/types.ts";
import { DAY_FROM, DAY_TO, addDays, allDayOf, dayKey, hm, lanes, parseDay, summarize, timedOf, weekPlan, type DaySummary, type WeekDay } from "../dayplan.ts";
import { hhmm, minutes } from "../format.ts";
import { AGENDA_ERROR, EventRow, eventTime } from "./Office.tsx";

const pct = (min: number) => `${((min - DAY_FROM) / (DAY_TO - DAY_FROM)) * 100}%`;
const widthPct = (from: number, to: number) => `${((to - from) / (DAY_TO - DAY_FROM)) * 100}%`;
const HOURS = Array.from({ length: (DAY_TO - DAY_FROM) / 60 + 1 }, (_, i) => DAY_FROM / 60 + i);

function longLabel(day: string, now: Date): string {
  const d = parseDay(day);
  const text = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  if (day === dayKey(now)) return `Aujourd'hui · ${text}`;
  if (day === dayKey(addDays(now, 1))) return `Demain · ${text}`;
  return text;
}

function shortLabel(day: string, now: Date): string {
  if (day === dayKey(now)) return "Aujourd'hui";
  if (day === dayKey(addDays(now, 1))) return "Demain";
  return parseDay(day).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
}

const blocksText = (blocks: number, blockMin: number) => (blocks > 0 ? `${blocks} bloc${blocks > 1 ? "s" : ""} de ${blockMin}` : "");

/** Step 9e: event lanes of the line. One or two lanes share the mockup's 72 px; more grow the line. */
const LANE_TOP = 28;
const LANE_GAP = 4;
function laneSize(count: number): { h: number; area: number } {
  const h = count <= 2 ? (72 - LANE_GAP * (count - 1)) / count : 30;
  return { h, area: count * h + (count - 1) * LANE_GAP };
}

/**
 * The chosen day from 08:00 to 19:00, as the mockup draws it: appointments in solid blocks, free slots in teal dashes
 * (« Libre 3 h 30 · 2 blocs de 50 »), the orange « now » line. The appointments are also listed, folded, under the line.
 */
function DayLine({ state, day, now, summary, blockMin }: { state: BoardState; day: string; now: Date; summary: DaySummary; blockMin: number }) {
  const events = state.agenda.events;
  const placed = lanes(events, day);
  const laneCount = Math.max(1, ...placed.map((p) => p.lane + 1));
  const { h: laneH, area } = laneSize(laneCount);
  const today = day === dayKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const allDay = allDayOf(events, day);
  const timed = timedOf(events, day);
  const height = LANE_TOP + area + 20;
  // On the phone the line scrolls sideways: show « now » (today) rather than 08:00.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const at = today ? Math.min(Math.max(nowMin, DAY_FROM), DAY_TO) : DAY_FROM;
    el.scrollLeft = ((at - DAY_FROM) / (DAY_TO - DAY_FROM)) * el.scrollWidth - el.clientWidth / 3;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, today]);
  return (
    <div className="dayline">
      <div className="dl-head">
        <h3 className="sub-h">{longLabel(day, now)}</h3>
        <p className="dl-sum">
          <b>{timed.length}</b> rendez-vous · <b>{summary.freeMinutes ? minutes(summary.freeMinutes) : "rien"}</b> {today ? "libre d'ici 19 h" : "libres"}
          <span> · blocs de {blockMin} min</span>
        </p>
      </div>
      {allDay.length > 0 && (
        <p className="dl-allday">
          {allDay.map((e) => (
            <span key={e.id} className="tag">
              {e.title}
              {e.project ? ` · ${e.project}` : ""}
            </span>
          ))}
        </p>
      )}
      <div className="dl-scroll" ref={scroller}>
        <div className="dl-track" style={{ height }} role="img" aria-label={`Frise de ${hm(DAY_FROM)} à ${hm(DAY_TO)} : ${timed.length} rendez-vous, ${minutes(summary.freeMinutes)} libres`}>
          {HOURS.map((h) => (
            <i key={h} className={`dl-hour${h * 60 === DAY_TO ? " end" : ""}`} style={{ left: pct(h * 60) }}>
              <small>{hm(h * 60)}</small>
            </i>
          ))}
          {today && nowMin > DAY_FROM && <i className="dl-past" style={{ width: widthPct(DAY_FROM, Math.min(DAY_TO, nowMin)) }} />}
          {summary.free.map((s) => (
            <span key={s.from} className="dl-free" style={{ left: pct(s.from), width: widthPct(s.from, s.to), top: LANE_TOP, height: area }} title={`${hm(s.from)}–${hm(s.to)} · libre ${minutes(s.to - s.from)}${s.blocks ? ` · ${blocksText(s.blocks, blockMin)} min` : ""}`}>
              Libre {minutes(s.to - s.from)}
              {s.blocks > 0 && ` · ${blocksText(s.blocks, blockMin)}`}
            </span>
          ))}
          {placed.map(({ event, span, lane }) => {
            const from = Math.max(DAY_FROM, span.from);
            const to = Math.min(DAY_TO, span.to);
            if (to <= from) return null;
            const ongoing = today && span.from <= nowMin && nowMin < span.to;
            return (
              <span
                key={event.id}
                className={`dl-ev${laneH < 40 ? " thin" : ""}${ongoing ? " now" : ""}${today && span.to <= nowMin ? " past" : ""}`}
                style={{ left: pct(from), width: widthPct(from, to), top: LANE_TOP + lane * (laneH + LANE_GAP), height: laneH }}
                title={`${eventTime(event)} · ${event.title}${event.project ? ` · ${event.project}` : ""}`}
              >
                <b>{hm(span.from)}</b> {event.title}
              </span>
            );
          })}
          {today && nowMin >= DAY_FROM && nowMin <= DAY_TO && (
            <i className="dl-now" style={{ left: pct(nowMin) }}>
              <small>{hhmm(now)}</small>
            </i>
          )}
        </div>
      </div>
      {timed.length + allDay.length > 0 ? (
        <details className="dl-list">
          <summary>
            Liste des rendez-vous <span className="n">{timed.length + allDay.length}</span>
          </summary>
          <ul className="list agenda">
            {[...allDay, ...timed].map((e) => (
              <EventRow key={e.id} e={e} now={now} />
            ))}
          </ul>
        </details>
      ) : (
        <p className="empty">Rien à l'agenda ce jour-là.</p>
      )}
    </div>
  );
}

/** One column of the week band: free time, appointments by project, deadlines. A click shows the day in the line above. */
function WeekColumn({ d, now, selected, onSelect }: { d: WeekDay; now: Date; selected: boolean; onSelect: () => void }) {
  const s = d.summary;
  const span = s.to - s.from;
  const done = span <= 0;
  const busy = span > 0 ? Math.round((s.busyMinutes / span) * 100) : 0;
  return (
    <button type="button" className={`wk${d.today ? " today" : ""}`} aria-pressed={selected} onClick={onSelect}>
      <span className="wk-day">{shortLabel(d.day, now)}</span>
      <span className="wk-free">{done ? "journée finie" : s.freeMinutes ? `${minutes(s.freeMinutes)} libres` : "complet"}</span>
      <span className="wk-bar" aria-hidden="true">
        <i style={{ width: `${done ? 100 : busy}%` }} />
      </span>
      <span className="wk-ev">
        {d.events ? `${d.events} rendez-vous` : "aucun rendez-vous"}
        {d.allDay > 0 && ` · ${d.allDay} journée`}
      </span>
      {d.projects.length > 0 && <span className="wk-proj">{d.projects.join(" · ")}</span>}
      {d.deadlines.map((x) => (
        <span key={x.project} className={`wk-due${x.late ? " late" : ""}`}>
          {x.project} : {x.late ? "échéance en retard" : "échéance"}
        </span>
      ))}
    </button>
  );
}

/**
 * Planifier, « Ta journée » (plan step 9b): the day line from 08:00 to 19:00 and, under it, the week band
 * (today and the six next days). Read-only: the agenda is the macOS Calendar, nothing is written.
 */
export function Planning({ state, now }: { state: BoardState; now: Date }) {
  const [picked, setPicked] = useState<string | null>(null);
  const agenda = state.agenda;
  const durations = state.concentration?.intent.durations ?? [25, 50, 90];
  const blockMin = durations[1] ?? durations[0] ?? 50;
  const minSlot = Math.min(...durations);
  const opts = { blockMin, minSlot };
  const days = weekPlan(now, agenda.events, state.projects, opts, 7);
  const today = dayKey(now);
  const day = picked && days.some((d) => d.day === picked) ? picked : today;
  const next = agenda.events.find((e) => e.day === today && !e.allDay && new Date(e.start) > now);
  return (
    <section className="band band-agenda">
      <div className="band-head">
        <h2>Ta journée</h2>
        <p>{next ? `Prochain à ${hhmm(new Date(next.start))}` : "App Calendrier de macOS · comptes Google"}</p>
      </div>
      {!agenda.ok ? (
        <p className="empty">{agenda.error === "starting" ? "Lecture de l'agenda…" : `Agenda non lu (${AGENDA_ERROR[agenda.error ?? ""] ?? agenda.error})`}</p>
      ) : (
        <>
          <DayLine state={state} day={day} now={now} summary={day === today ? days[0].summary : summarize(agenda.events, day, now, opts)} blockMin={blockMin} />
          <h3 className="sub-h wk-title">La semaine</h3>
          <div className="wk-scroll">
            <div className="wk-grid" role="group" aria-label="Les sept prochains jours">
              {days.map((d) => (
                <WeekColumn key={d.day} d={d} now={now} selected={d.day === day} onSelect={() => setPicked(d.day === today ? null : d.day)} />
              ))}
            </div>
          </div>
          <p className="knote">
            Temps libre entre 8 h et 19 h, créneaux d'au moins {minSlot} min (aujourd'hui compté à partir de maintenant). Les échéances viennent des notes d'état du Manager ; les échéances passées sont en tête d'aujourd'hui. Rien n'est écrit dans l'agenda.
          </p>
        </>
      )}
    </section>
  );
}

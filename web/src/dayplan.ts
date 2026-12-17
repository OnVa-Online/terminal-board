import type { AgendaEvent, BriefQuestion, Proposal, ProjectCard, Terminal } from "../../server/types.ts";
import { isExpired } from "../../server/proposalparse.ts";
import { DAY_FROM, DAY_TO, DEFAULT_LENGTH, busyIntervals, dayKey, eventSpan, freeSlots, timedOf, type Interval } from "../../server/freeslots.ts";

/**
 * Plan step 9b: pure helpers of Planifier (day line, week band) and Faire (elsewhere, Manager reminder).
 * No React, no DOM: tested in server/step9b.test.ts. Everything is computed on the page from the agenda,
 * the kanban and the terminals the server already sends.
 */

export { DAY_FROM, DAY_TO, DEFAULT_LENGTH, dayKey, eventSpan, timedOf, busyIntervals, freeSlots, type Interval };

const pad = (n: number) => String(n).padStart(2, "0");
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const parseDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const hm = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

export const allDayOf = (events: AgendaEvent[], day: string) => events.filter((e) => e.day === day && e.allDay);

export type DaySummary = {
  day: string;
  /** Counted window: today starts at the current time (rounded up to 5 min), never before 08:00. */
  from: number;
  to: number;
  busy: Interval[];
  /** Free slots of at least `minSlot` minutes, with how many blocks of `blockMin` fit in each. */
  free: (Interval & { blocks: number })[];
  freeMinutes: number;
  /** Minutes of the window taken by appointments. */
  busyMinutes: number;
};

export type DayOptions = { blockMin: number; minSlot: number };

/** Free time of a day. Today is counted from now: the past of the day is neither free nor busy. */
export function summarize(events: AgendaEvent[], day: string, now: Date, { blockMin, minSlot }: DayOptions): DaySummary {
  const today = dayKey(now) === day;
  const from = today ? Math.min(DAY_TO, Math.max(DAY_FROM, Math.ceil((now.getHours() * 60 + now.getMinutes()) / 5) * 5)) : DAY_FROM;
  const to = DAY_TO;
  const busy = busyIntervals(events, day, from, to);
  const free = freeSlots(busy, from, to, minSlot).map((s) => ({ ...s, blocks: Math.floor((s.to - s.from) / blockMin) }));
  return {
    day,
    from,
    to,
    busy,
    free,
    freeMinutes: free.reduce((n, s) => n + (s.to - s.from), 0),
    busyMinutes: busy.reduce((n, s) => n + (s.to - s.from), 0),
  };
}

/** Events side by side in the day line: lane of each timed event (overlapping events get different lanes). */
export function lanes(events: AgendaEvent[], day: string): { event: AgendaEvent; span: Interval; lane: number }[] {
  const ends: number[] = [];
  return timedOf(events, day).map((event) => {
    const span = eventSpan(event, day);
    let lane = ends.findIndex((end) => end <= span.from);
    if (lane < 0) lane = ends.length;
    ends[lane] = span.to;
    return { event, span, lane };
  });
}

export type WeekDay = {
  day: string;
  today: boolean;
  summary: DaySummary;
  /** Timed appointments of the day and the projects they are linked to. */
  events: number;
  allDay: number;
  projects: string[];
  /** Deadlines (`deadline` of the state notes). Overdue ones sit at the head of today. */
  deadlines: { project: string; late: boolean }[];
};

/** Today and the next days: free time, appointments by project, deadlines. Closed projects have no deadline here. */
export function weekPlan(now: Date, events: AgendaEvent[], projects: ProjectCard[], opts: DayOptions, days = 7): WeekDay[] {
  const today = dayKey(now);
  const due = projects.filter((p) => p.deadline && p.column !== "closed");
  return Array.from({ length: days }, (_, i) => {
    const day = dayKey(addDays(now, i));
    const timed = timedOf(events, day);
    const deadlines = due
      .filter((p) => (i === 0 ? p.deadline! <= day : p.deadline === day))
      .map((p) => ({ project: p.name, late: p.deadline! < today }))
      .sort((a, b) => Number(b.late) - Number(a.late) || a.project.localeCompare(b.project, "fr"));
    return {
      day,
      today: i === 0,
      summary: summarize(events, day, now, opts),
      events: timed.length,
      allDay: allDayOf(events, day).length,
      projects: [...new Set(timed.map((e) => e.project).filter((p): p is string => !!p))],
      deadlines,
    };
  });
}

export type Elsewhere = { project: string; waiting: number; busy: number; event: AgendaEvent | null };

/**
 * Faire, « Ailleurs »: other projects that have something now, a session that waits or works, or an
 * appointment starting within the hour (or running). Nothing else.
 */
export function elsewhere(current: string | null, terminals: Terminal[], events: AgendaEvent[], now: Date, withinMinutes = 60): Elsewhere[] {
  const map = new Map<string, Elsewhere>();
  const get = (project: string) => {
    let e = map.get(project);
    if (!e) map.set(project, (e = { project, waiting: 0, busy: 0, event: null }));
    return e;
  };
  for (const t of terminals) {
    if (!t.project || t.project === current || t.agent === "none") continue;
    if (t.state === "waiting" || t.state === "other") get(t.project).waiting++;
    else if (t.state === "busy") get(t.project).busy++;
  }
  const limit = now.getTime() + withinMinutes * 60_000;
  for (const e of events) {
    if (!e.project || e.project === current || e.allDay) continue;
    const start = new Date(e.start).getTime();
    const ended = e.end ? new Date(e.end).getTime() <= now.getTime() : start + DEFAULT_LENGTH * 60_000 <= now.getTime();
    if (ended || start > limit) continue;
    const row = get(e.project);
    if (!row.event || e.start < row.event.start) row.event = e;
  }
  return [...map.values()].sort((a, b) => b.waiting - a.waiting || b.busy - a.busy || a.project.localeCompare(b.project, "fr"));
}

export type ManagerReminder = {
  /** The question of the newest brief has no answer yet. */
  question: boolean;
  proposals: number;
  /** DD/MM when the brief is not today's. */
  briefDate: string | null;
  /** Anchor opening Planifier on the question, else on the Manager block. */
  href: "#question" | "#manager";
};

/** Faire's one-line reminder: null when there is no unanswered question and no open proposal. */
export function managerReminder(brief: BriefQuestion | null, proposals: Proposal[], now: Date): ManagerReminder | null {
  const question = !!brief && brief.answers.length === 0;
  // 10a: a proposal older than a week is no longer shown, so it is no longer counted.
  proposals = proposals.filter((p) => !isExpired(p, now));
  if (!question && !proposals.length) return null;
  const [, m, d] = brief ? brief.day.split("-") : [];
  return {
    question,
    proposals: proposals.length,
    briefDate: brief && brief.day !== dayKey(now) ? `${d}/${m}` : null,
    href: question ? "#question" : "#manager",
  };
}

import type { AgendaEvent } from "./types.ts";

/**
 * Step 10d: the pure day-line arithmetic (busy time, free slots), moved out of web/src/dayplan.ts so the server
 * can use it too (the task-reminder alert starts at a free slot). No Node, no DOM: the page re-exports it.
 */

/** Hours of the day line, in minutes since midnight (plan step 9: 08:00 to 19:00). */
export const DAY_FROM = 8 * 60;
export const DAY_TO = 19 * 60;
/** An appointment without an end counts for this long. */
export const DEFAULT_LENGTH = 30;

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Minutes since midnight of `day` for the instant `d`: 0 before that day, 1440 after it. */
function minuteOf(d: Date, day: string): number {
  const k = dayKey(d);
  if (k < day) return 0;
  if (k > day) return 1440;
  return d.getHours() * 60 + d.getMinutes();
}

export type Interval = { from: number; to: number };

/** Timed event of the day as minutes since midnight, not clipped. An end missing or not after the start counts DEFAULT_LENGTH. */
export function eventSpan(e: AgendaEvent, day: string): Interval {
  const from = minuteOf(new Date(e.start), day);
  const end = e.end ? minuteOf(new Date(e.end), day) : from;
  return { from, to: end > from ? end : Math.min(1440, from + DEFAULT_LENGTH) };
}

/** Timed events of the day, in start order (all-day events are not appointments of the day line). */
export const timedOf = (events: AgendaEvent[], day: string) =>
  events
    .filter((e) => e.day === day && !e.allDay)
    .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title, "fr"));

/** Busy time inside [from, to]: events clipped to the window, overlaps merged. All-day events never count. */
export function busyIntervals(events: AgendaEvent[], day: string, from = DAY_FROM, to = DAY_TO): Interval[] {
  const spans = timedOf(events, day)
    .map((e) => eventSpan(e, day))
    .map((s) => ({ from: Math.max(from, s.from), to: Math.min(to, s.to) }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from);
  const out: Interval[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

/** Gaps of the window between busy intervals that are at least `minLen` long. */
export function freeSlots(busy: Interval[], from: number, to: number, minLen: number): Interval[] {
  const out: Interval[] = [];
  let at = from;
  for (const b of [...busy, { from: to, to }]) {
    if (b.from - at >= minLen) out.push({ from: at, to: b.from });
    at = Math.max(at, b.to);
  }
  return out;
}

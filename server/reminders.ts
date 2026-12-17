import { DAY_FROM, DAY_TO, busyIntervals, dayKey, freeSlots } from "./freeslots.ts";
import type { AgendaEvent, ProjectCard, Reminder } from "./types.ts";

/**
 * Step 10d, plan `261120_plan-etape-10-manager-lisible`: the reminder of the tasks the user validated with a click.
 * Pure (no Node, no DOM): the server uses it for the alert, the page for the pill. A validated task is a task a click
 * added or rewrote (proposal, option of the question) that is still open in its entry note. Nothing here writes.
 */

export type ReminderOptions = {
  /** Orange (and eligible for the ntfy alert) after this long. */
  lateMs: number;
  /** A reminder older than this many days is dropped (« Demain » must survive the night, nothing lingers longer). */
  keepDays: number;
  /** « Prochaine : … ? » wording after a block, for this long. */
  afterBlockMs: number;
  /** ntfy: a free slot of at least this many minutes. */
  minSlotMin: number;
  /** ntfy: sent within this many minutes after the slot (or the lateness) starts. */
  windowMin: number;
  /** ntfy: at most this many a day. */
  maxPerDay: number;
};

/** Stable id of a task (project + text): a task re-validated keeps one reminder. */
export function reminderId(project: string, text: string): string {
  let h = 5381;
  for (const c of `${project}\u0000${text}`) h = ((h << 5) + h + c.codePointAt(0)!) >>> 0;
  return h.toString(36) + text.length.toString(36);
}

/** Open (not `#attente`) task of an open project with exactly this text: the reminder still stands. */
export function isOpenTask(card: ProjectCard | undefined, text: string): boolean {
  return !!card && card.column !== "closed" && !!card.tasks?.some((t) => t.text === text && t.waiting === null);
}

/** Reminders kept: young enough, and the task still open. */
export function activeReminders(items: Reminder[], cards: ProjectCard[], now: Date, keepDays: number): Reminder[] {
  const byName = new Map(cards.map((c) => [c.name, c]));
  const oldest = now.getTime() - keepDays * 86_400_000;
  return items.filter((r) => Date.parse(r.at) >= oldest && isOpenTask(byName.get(r.project), r.text));
}

/** When the pill's clock starts: the click, or the end of a « Plus tard » if later. */
export const reminderSince = (r: Reminder): number => Math.max(Date.parse(r.at), r.snoozeUntil ? Date.parse(r.snoozeUntil) : 0);

export const isSnoozed = (r: Reminder, now: Date): boolean => !!r.snoozeUntil && Date.parse(r.snoozeUntil) > now.getTime();

/** Reminders not snoozed, the one waiting for longest first. */
export const dueReminders = (items: Reminder[], now: Date): Reminder[] =>
  items.filter((r) => !isSnoozed(r, now)).sort((a, b) => reminderSince(a) - reminderSince(b) || a.text.localeCompare(b.text, "fr"));

export type Pill = {
  reminder: Reminder;
  /** Other reminders due besides the one shown. */
  more: number;
  /** « Prochaine : … ? » right after a block, « À faire · … » otherwise. */
  next: boolean;
  /** Waiting for `lateMs` or more. */
  late: boolean;
};

/**
 * The pill of the sticky band: null during a block (it keeps quiet, whatever the project), else the reminder
 * waiting for longest. Right after a block (`afterBlockMs`) it asks « Prochaine : … ? ».
 */
export function pillOf(items: Reminder[], now: Date, block: boolean, lastBlockEnd: string | null, o: Pick<ReminderOptions, "lateMs" | "afterBlockMs">): Pill | null {
  if (block) return null;
  const due = dueReminders(items, now);
  if (!due.length) return null;
  const r = due[0];
  const ended = lastBlockEnd ? Date.parse(lastBlockEnd) : NaN;
  return {
    reminder: r,
    more: due.length - 1,
    next: Number.isFinite(ended) && now.getTime() - ended >= 0 && now.getTime() - ended < o.afterBlockMs,
    late: now.getTime() - reminderSince(r) >= o.lateMs,
  };
}

/** « Plus tard »: today at `hour` (only while it is before), else tomorrow at 9:00. */
export function laterTime(now: Date, when: "today" | "tomorrow", hour: number): Date | null {
  if (when === "today") {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0);
    return t.getTime() > now.getTime() ? t : null;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
}

export type AlertInput = {
  items: Reminder[];
  events: AgendaEvent[];
  now: Date;
  /** A block is running. */
  block: boolean;
  /** ISO end of the last block finished today, if any. */
  lastBlockEnd: string | null;
  /** ntfy sent today (count) and the time of the last one (ms, 0 if none). */
  sentToday: number;
  lastSentAt: number;
};

/**
 * The reminder to send to the phone now, or null. A reminder qualifies once it is late (`lateMs` since the click or
 * the end of its « Plus tard ») and a free slot of the agenda of at least `minSlotMin` minutes is on: it goes out
 * when the slot starts, or when the lateness / the end of the last block comes inside it, for `windowMin` minutes,
 * once. Never during a block nor a « Plus tard » (the reminder is then not due), 2 a day at most, nothing outside
 * the 08:00-19:00 window of the day line.
 */
export function alertDue(i: AlertInput, o: ReminderOptions): Reminder | null {
  const { now } = i;
  if (i.block || i.sentToday >= o.maxPerDay) return null;
  const day = dayKey(now);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const slot = freeSlots(busyIntervals(i.events, day, DAY_FROM, DAY_TO), DAY_FROM, DAY_TO, o.minSlotMin).find((s) => s.from <= nowMin && nowMin < s.to);
  if (!slot) return null;
  const blockEnd = i.lastBlockEnd ? Date.parse(i.lastBlockEnd) : 0;
  for (const r of dueReminders(i.items, now)) {
    const start = Math.max(midnight + slot.from * 60_000, reminderSince(r) + o.lateMs, blockEnd);
    const end = midnight + slot.to * 60_000;
    if (now.getTime() < start || now.getTime() >= start + o.windowMin * 60_000) continue;
    if (end - start < o.minSlotMin * 60_000) continue;
    if (i.lastSentAt >= start) continue;
    return r;
  }
  return null;
}

/** « 9 h 30 », « 14 h » (French hours, no leading zero). */
export const hourLabel = (d: Date): string => `${d.getHours()} h${d.getMinutes() ? ` ${String(d.getMinutes()).padStart(2, "0")}` : ""}`;

/** « validée à 9 h 30 », « validée hier à 17 h 10 », « validée le 18/11 ». */
export function validatedLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const day = (x: Date) => dayKey(x);
  if (day(d) === day(now)) return `validée à ${hourLabel(d)}`;
  if (day(d) === day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return `validée hier à ${hourLabel(d)}`;
  return `validée le ${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** « repoussée jusqu'à 14 h » / « repoussée jusqu'à demain 9 h ». */
export function snoozeLabel(until: string, now: Date): string {
  const d = new Date(until);
  return `repoussée jusqu'à ${dayKey(d) === dayKey(now) ? "" : "demain "}${hourLabel(d)}`;
}

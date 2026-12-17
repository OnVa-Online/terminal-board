import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { config, paths } from "./config.ts";
import { dayOf, type SettledMinute } from "./timelog.ts";
import { minuteTime } from "./switches.ts";
import type { DeskNow, IntentState, IntentSummary } from "./types.ts";

/**
 * Step 6: "projet du moment". the user picks a project and a length on the page;
 * the settled minutes of the time log are counted on it, elsewhere, or without
 * a project (neutral). Drift: `driftMinutes` minutes in a row on another project
 * (neutral minutes neither advance nor reset it); it goes off as soon as the
 * front app is back on the project. Shown on the page; ntfy and macOS alerts in alerts.ts.
 *
 * The current block lives in ~/.terminal-board/intent.json: project name,
 * times and counters only. Finished blocks go to the day file of the time log.
 */

/** The block ran to its planned end: stopped by the timer, not by the user nor by a new block. */
export const timeUp = (s: IntentSummary) => s.planned !== null && Date.parse(s.end) === Date.parse(s.start) + s.planned * 60_000;

type OffRun = { project: string; minutes: number; since: string; last: string };
type Current = {
  project: string;
  startedAt: string;
  endsAt: string | null;
  planned: number | null;
  on: number;
  off: number;
  none: number;
  offRun: OffRun | null;
  /** Step 9c: times the off run reached `driftMinutes`. */
  drifts: number;
  /** Step 11b: away from the Mac (no drift; its length minus the measured minutes goes to the project). */
  away: boolean;
};

export type IntentOptions = { driftMinutes: number; pauseMinutes: number; durations: number[]; awayMaxMinutes: number };

/** Step 11b: minutes of a block « hors Mac » to add to its project: its length minus the minutes measured at the Mac. */
export function awayMinutesOf(s: Pick<IntentSummary, "start" | "end" | "on" | "off" | "none">): number {
  const length = Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60_000);
  return Number.isFinite(length) ? Math.max(0, length - s.on - s.off - s.none) : 0;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** The current block read back from disk, or null when malformed. */
export function readCurrent(raw: unknown): Current | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.project !== "string" || !r.project || typeof r.startedAt !== "string" || Number.isNaN(Date.parse(r.startedAt))) return null;
  const endsAt = typeof r.endsAt === "string" && !Number.isNaN(Date.parse(r.endsAt)) ? r.endsAt : null;
  const o = r.offRun as Record<string, unknown> | null | undefined;
  const offRun =
    o && typeof o.project === "string" && isNum(o.minutes) && typeof o.since === "string" && typeof o.last === "string"
      ? { project: o.project, minutes: o.minutes, since: o.since, last: o.last }
      : null;
  return {
    project: r.project,
    startedAt: r.startedAt,
    endsAt,
    planned: isNum(r.planned) ? r.planned : null,
    on: isNum(r.on) ? r.on : 0,
    off: isNum(r.off) ? r.off : 0,
    none: isNum(r.none) ? r.none : 0,
    offRun,
    drifts: isNum(r.drifts) ? r.drifts : 0,
    away: r.away === true,
  };
}

export class IntentTracker {
  private cur: Current | null = null;
  private last: IntentSummary | null = null;
  private file: string;
  private record: (s: IntentSummary) => void;
  private opts: IntentOptions;

  constructor(file = paths.intent, record: (s: IntentSummary) => void = () => {}, opts: Partial<IntentOptions> = {}) {
    this.file = file;
    this.record = record;
    this.opts = { driftMinutes: config.driftMinutes, pauseMinutes: config.pauseMinutes, durations: config.intentDurations, awayMaxMinutes: config.awayMaxMinutes, ...opts };
  }

  load(now = new Date()) {
    try {
      this.cur = readCurrent(JSON.parse(readFileSync(this.file, "utf8")));
    } catch {
      this.cur = null;
    }
    this.check(now, null);
  }

  /** Lengths the page may ask for; null = until the evening. */
  validMinutes(m: unknown): m is number | null {
    return m === null || (typeof m === "number" && this.opts.durations.includes(m));
  }

  /** `away` (11b): a block « hors Mac »; without a length it stops by itself after `awayMaxMinutes`. */
  start(project: string, minutes: number | null, now = new Date(), away = false) {
    this.stop(now);
    const length = minutes ?? (away ? this.opts.awayMaxMinutes : null);
    this.cur = {
      project,
      startedAt: now.toISOString(),
      endsAt: length === null ? null : new Date(now.getTime() + length * 60_000).toISOString(),
      planned: minutes,
      on: 0,
      off: 0,
      none: 0,
      offRun: null,
      drifts: 0,
      away,
    };
    this.save();
  }

  stop(now = new Date()) {
    const c = this.cur;
    if (!c) return;
    const end = c.endsAt && Date.parse(c.endsAt) < now.getTime() ? c.endsAt : now.toISOString();
    const summary: IntentSummary = { project: c.project, start: c.startedAt, end, planned: c.planned, on: c.on, off: c.off, none: c.none, drifts: c.drifts };
    if (c.away) {
      summary.away = true;
      summary.awayMinutes = awayMinutesOf(summary);
    }
    this.cur = null;
    this.last = summary;
    this.save();
    try {
      this.record(summary);
    } catch (e) {
      console.warn(`[intent] record failed: ${(e as Error).message}`);
    }
  }

  /** A settled present minute of the time log. */
  minute(m: SettledMinute) {
    const c = this.cur;
    if (!c) return;
    const t = minuteTime(m.key);
    // Only minutes that end after the start and begin before the end.
    if (t + 60_000 <= Date.parse(c.startedAt)) return;
    if (c.endsAt && t >= Date.parse(c.endsAt)) return;
    if (m.project === c.project) {
      c.on++;
      c.offRun = null;
    } else if (!m.project) {
      c.none++;
    } else if (c.away) {
      // 11b: away from the Mac, the board sees nothing of the project: no drift.
      c.off++;
    } else {
      c.off++;
      const r = c.offRun;
      if (r && t - minuteTime(r.last) <= this.opts.pauseMinutes * 60_000) {
        r.minutes++;
        r.project = m.project;
        r.last = m.key;
      } else {
        c.offRun = { project: m.project, minutes: 1, since: m.key, last: m.key };
      }
      if (c.offRun?.minutes === this.opts.driftMinutes) c.drifts++;
    }
    this.save();
  }

  /** Each reading: end the block when its time is up (or the day changed); back on the project = no drift. */
  check(now: Date, desk: DeskNow | null) {
    const c = this.cur;
    if (!c) return;
    const over = c.endsAt ? now.getTime() >= Date.parse(c.endsAt) : dayOf(now) !== dayOf(new Date(c.startedAt));
    if (over) return this.stop(c.endsAt ? new Date(c.endsAt) : now);
    if (c.offRun && desk?.present && desk.project === c.project) {
      c.offRun = null;
      this.save();
    }
  }

  state(now: Date, focusProjects: Set<string>, todayBlocks: IntentSummary[]): IntentState {
    const c = this.cur;
    const today = dayOf(now);
    const blocks = todayBlocks.filter((b) => dayOf(new Date(b.start)) === today);
    const last = this.last && dayOf(new Date(this.last.end)) === today ? this.last : (blocks.at(-1) ?? null);
    const drift = c?.offRun && c.offRun.minutes >= this.opts.driftMinutes ? { project: c.offRun.project, minutes: c.offRun.minutes, since: new Date(minuteTime(c.offRun.since)).toISOString() } : null;
    return {
      current: c
        ? { project: c.project, startedAt: c.startedAt, endsAt: c.endsAt, planned: c.planned, on: c.on, off: c.off, none: c.none, inFocus: focusProjects.has(c.project), drift, ...(c.away ? { away: true } : {}) }
        : null,
      last: last ? { ...last, timeUp: timeUp(last) } : null,
      today: {
        blocks: blocks.length,
        on: blocks.reduce((a, b) => a + b.on, 0),
        off: blocks.reduce((a, b) => a + b.off, 0),
      },
      driftMinutes: this.opts.driftMinutes,
      durations: this.opts.durations,
      reviewHour: config.reviewHour,
    };
  }

  private save() {
    try {
      if (!this.cur) {
        rmSync(this.file, { force: true });
        return;
      }
      mkdirSync(dirname(this.file), { recursive: true });
      // 11b: `away` only on a block « hors Mac », the file of a normal block keeps its fields.
      const { away, ...rest } = this.cur;
      writeFileSync(this.file + ".tmp", JSON.stringify({ v: 1, ...rest, ...(away ? { away } : {}) }) + "\n");
      renameSync(this.file + ".tmp", this.file);
    } catch (e) {
      console.warn(`[intent] write failed: ${(e as Error).message}`);
    }
  }
}

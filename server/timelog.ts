import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, paths } from "./config.ts";
import type { AppKind, BilanState, DeskNow, IntentSummary, Period, SwitchStats, WeekTime } from "./types.ts";
import { currentRun, emptySwitchDay, readSwitchDay, stepSwitch, type SwitchDay, type SwitchOptions } from "./switches.ts";

/**
 * Step 4: estimated time per project, built from the desk readings (every 2 s).
 * Each minute goes to the project that held the front app most of it, when
 * the user was there (keyboard or mouse in the last 5 min, screen unlocked).
 * Only aggregates are written, one file per day in ~/.terminal-board/time/:
 * { "<project>": { "<app kind>": minutes } } ("" = present but no project).
 * No title, no file name, no prompt. An estimate, not a time clock.
 * Minutes without a project keep the kind of the app that held most of them
 * since 10/11 (before: kind "none", not detailed). The names of those apps are
 * counted in memory only, for today, and never written.
 *
 * Step 6 (file v2, v1 still read): context switches of the day and the finished
 * "projet du moment" blocks, totals only. The last `timeCacheDays` days stay in
 * memory (dormant Focus projects); the week view only reads Monday to today.
 */

const MAX_STEP_MS = 5_000;
/** A minute counts when the user was there at least this long… */
const PRESENT_MIN_S = 30;
/** …and goes to a project only if it held the front app at least this long. */
const PROJECT_MIN_S = 20;

const pad = (n: number) => String(n).padStart(2, "0");
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const minuteOf = (d: Date) => `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Monday of the week of `d` (local time). */
export function mondayOf(d: Date): Date {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
}

/** Whole calendar days from `from` to `to` (YYYY-MM-DD, local). */
export function daysBetween(from: string, to: string): number {
  const [a, b] = [from, to].map((s) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d).getTime();
  });
  return Math.round((b - a) / 86_400_000);
}

/** Step 11b: kind « away » = minutes away from the Mac (block « hors Mac » or declared after the fact). */
export type DayTotals = Record<string, Partial<Record<AppKind | "none" | "away", number>>>;
type DayData = { minutes: DayTotals; switches: SwitchDay; intents: IntentSummary[] };

/** A settled minute: "" = present without a project. Absent minutes are not reported. */
export type SettledMinute = { key: string; project: string };

type Seconds = Map<string, { s: number; kind: AppKind | "none" }>;
/** `off`: present seconds without a project, per front app name ("" = unknown app). */
type Bucket = { minute: string; present: number; projects: Seconds; off?: Seconds };
type Settled = { project: string; kind: AppKind | "none"; app: string | null };

const most = (m: Seconds | undefined) => {
  let best: { key: string; s: number; kind: AppKind | "none" } | null = null;
  for (const [key, v] of m ?? []) if (!best || v.s > best.s) best = { key, ...v };
  return best;
};

/**
 * Which project a finished minute goes to: "" = present, no project; null = not counted.
 * Without a project, the minute takes the kind and name of the app that held most
 * of its time without a project ("other", no name, when the minute was split between projects).
 */
export function settleMinute(b: Pick<Bucket, "present" | "projects" | "off">): Settled | null {
  if (b.present < PRESENT_MIN_S) return null;
  const best = most(b.projects);
  if (best && best.s >= PROJECT_MIN_S) return { project: best.key, kind: best.kind, app: null };
  const off = most(b.off);
  return off ? { project: "", kind: off.kind, app: off.key || null } : { project: "", kind: "other", app: null };
}

const sumKinds = (kinds: DayTotals[string]) => Object.values(kinds).reduce((a: number, b) => a + (b ?? 0), 0);
const minutesOf = (totals: DayTotals): Record<string, number> =>
  Object.fromEntries(Object.entries(totals).map(([p, kinds]) => [p, kinds && typeof kinds === "object" ? sumKinds(kinds) : 0]));

export type TimeOptions = { cacheDays: number } & SwitchOptions;

export class TimeTracker {
  private days = new Map<string, DayData>();
  /** Step 9c: minutes per project of the days out of the cache (read once, never written). */
  private archive = new Map<string, Record<string, number>>();
  private bucket: Bucket | null = null;
  private lastAt = 0;
  private dir: string;
  private opts: TimeOptions;
  /** Today's minutes without a project, per app name: memory only, lost on restart. */
  private offApps: { day: string; since: string; apps: Map<string, { kind: AppKind | "none"; minutes: number }> } | null = null;
  private startedAt = new Date();
  /** Called after each settled present minute (step 6: "projet du moment"). */
  onMinute: ((m: SettledMinute) => void) | null = null;

  constructor(dir = paths.timeDir, opts: Partial<TimeOptions> = {}) {
    this.dir = dir;
    this.opts = { cacheDays: config.timeCacheDays, minRun: config.switchMinRun, pauseMinutes: config.pauseMinutes, ...opts };
  }

  /** Reads the files of the last `cacheDays` days (the current week included). */
  load(now = new Date()) {
    const first = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    first.setDate(first.getDate() - (this.opts.cacheDays - 1));
    const monday = mondayOf(now);
    const d = first < monday ? first : monday;
    for (; dayOf(d) <= dayOf(now); d.setDate(d.getDate() + 1)) {
      const day = dayOf(d);
      if (this.days.has(day)) continue;
      try {
        const raw = JSON.parse(readFileSync(join(this.dir, `${day}.json`), "utf8")) as { minutes?: DayTotals; switches?: unknown; intents?: unknown };
        if (!raw.minutes || typeof raw.minutes !== "object") continue;
        const intents = Array.isArray(raw.intents) ? (raw.intents as IntentSummary[]).filter((i) => i && typeof i.project === "string") : [];
        this.days.set(day, { minutes: raw.minutes, switches: readSwitchDay(raw.switches), intents });
      } catch {
        /* no file yet */
      }
    }
    this.loadArchive();
  }

  /** Step 9c: the older day files, minutes only (read-only: they are never written again). */
  private loadArchive() {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) {
      const day = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(n)?.[1];
      if (!day || this.days.has(day) || this.archive.has(day)) continue;
      try {
        const raw = JSON.parse(readFileSync(join(this.dir, n), "utf8")) as { minutes?: DayTotals };
        if (raw.minutes && typeof raw.minutes === "object") this.archive.set(day, minutesOf(raw.minutes));
      } catch {
        /* unreadable: skipped */
      }
    }
  }

  private dayData(day: string): DayData {
    let d = this.days.get(day);
    if (!d) {
      d = { minutes: {}, switches: emptySwitchDay(), intents: [] };
      this.days.set(day, d);
    }
    return d;
  }

  /** One desk reading. `desk` null = no reading (loop down): the time is not counted. */
  sample(desk: DeskNow | null, at = new Date()) {
    const t = at.getTime();
    const step = this.lastAt ? Math.min(Math.max(t - this.lastAt, 0), MAX_STEP_MS) / 1000 : 0;
    this.lastAt = t;
    const minute = minuteOf(at);
    if (this.bucket && this.bucket.minute !== minute) this.flush();
    if (!this.bucket) this.bucket = { minute, present: 0, projects: new Map(), off: new Map() };
    if (!desk?.present || !step) return;
    this.bucket.present += step;
    const [map, key] = desk.project ? [this.bucket.projects, desk.project] : [this.bucket.off!, desk.app ?? ""];
    const cur = map.get(key) ?? { s: 0, kind: desk.kind ?? "other" };
    cur.s += step;
    map.set(key, cur);
  }

  private flush() {
    const b = this.bucket;
    this.bucket = null;
    if (!b) return;
    const won = settleMinute(b);
    if (!won) return;
    const day = b.minute.slice(0, 10);
    const data = this.dayData(day);
    const p = (data.minutes[won.project] ??= {});
    p[won.kind] = (p[won.kind] ?? 0) + 1;
    if (!won.project && won.app) this.noteOffApp(day, won.app, won.kind);
    stepSwitch(data.switches, b.minute, won.project, this.opts);
    this.prune(day);
    this.save(day);
    try {
      this.onMinute?.({ key: b.minute, project: won.project });
    } catch (e) {
      console.warn(`[time] minute listener failed: ${(e as Error).message}`);
    }
  }

  private noteOffApp(day: string, app: string, kind: AppKind | "none") {
    if (this.offApps?.day !== day) {
      const midnight = new Date(`${day}T00:00:00`);
      this.offApps = { day, since: (this.startedAt > midnight ? this.startedAt : midnight).toISOString(), apps: new Map() };
    }
    const cur = this.offApps.apps.get(app) ?? { kind, minutes: 0 };
    cur.minutes += 1;
    this.offApps.apps.set(app, cur);
  }

  /** Step 6: a finished "projet du moment" block, kept in the file of its first day. */
  addIntent(summary: IntentSummary, now = new Date()) {
    const day = dayOf(new Date(summary.start));
    // A day out of the cache was never read back: writing it would overwrite its file.
    if (daysBetween(day, dayOf(now)) >= this.opts.cacheDays) return;
    this.dayData(day).intents.push(summary);
    this.save(day);
  }

  /**
   * Step 11b: minutes away from the Mac on a project (kind « away » of the day file). False when the day is out of the
   * cache (its file was never read back: writing it would overwrite it) or in the future.
   */
  addAway(project: string, minutes: number, day: string, now = new Date()): boolean {
    if (!project || !Number.isInteger(minutes) || minutes <= 0) return false;
    const age = daysBetween(day, dayOf(now));
    if (age < 0 || age >= this.opts.cacheDays) return false;
    const p = (this.dayData(day).minutes[project] ??= {});
    p.away = (p.away ?? 0) + minutes;
    this.save(day);
    return true;
  }

  /** Blocks finished today. */
  intentsOf(now: Date): IntentSummary[] {
    return this.days.get(dayOf(now))?.intents ?? [];
  }

  private prune(today: string) {
    for (const [d, data] of this.days) {
      if (daysBetween(d, today) < Math.max(this.opts.cacheDays, 7)) continue;
      this.archive.set(d, minutesOf(data.minutes));
      this.days.delete(d);
    }
  }

  private save(day: string) {
    const data = this.days.get(day);
    if (!data) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = join(this.dir, `${day}.json`);
      writeFileSync(file + ".tmp", JSON.stringify({ v: 2, day, ...data }) + "\n");
      renameSync(file + ".tmp", file);
    } catch (e) {
      console.warn(`[time] write failed: ${(e as Error).message}`);
    }
  }

  week(now: Date, natureOf: (project: string) => "client" | "perso" | null): WeekTime {
    const start = mondayOf(now);
    const first = dayOf(start);
    const today = dayOf(now);
    const per = new Map<string, { minutes: number; today: number }>();
    let none = 0;
    let noneToday = 0;
    const noneKinds = new Map<AppKind | "none", number>();
    for (const [day, { minutes: totals }] of this.days) {
      if (day < first || day > today) continue;
      for (const [project, kinds] of Object.entries(totals)) {
        const n = sumKinds(kinds);
        if (!project) {
          none += n;
          if (day === today) noneToday += n;
          for (const [k, m] of Object.entries(kinds) as [AppKind | "none", number][]) if (m) noneKinds.set(k, (noneKinds.get(k) ?? 0) + m);
          continue;
        }
        const cur = per.get(project) ?? { minutes: 0, today: 0 };
        cur.minutes += n;
        if (day === today) cur.today += n;
        per.set(project, cur);
      }
    }
    const byProject = [...per.entries()]
      .map(([project, v]) => ({ project, nature: natureOf(project), ...v }))
      .sort((a, b) => b.minutes - a.minutes || a.project.localeCompare(b.project, "fr"));
    const sum = (f: (p: (typeof byProject)[number]) => boolean) => byProject.filter(f).reduce((a, p) => a + p.minutes, 0);
    const clients = sum((p) => p.nature === "client");
    const perso = sum((p) => p.nature !== "client");
    const off = this.offApps?.day === today ? this.offApps : null;
    return {
      start: first,
      total: clients + perso + none,
      clients,
      perso,
      none,
      byProject,
      noneByKind: [...noneKinds.entries()].map(([kind, minutes]) => ({ kind, minutes })).sort((a, b) => b.minutes - a.minutes),
      noneToday,
      noneApps: off
        ? {
            since: off.since,
            apps: [...off.apps.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name, "fr")),
          }
        : null,
    };
  }

  /** Step 6: switches of today and of each day of the week. */
  switchStats(now: Date): SwitchStats {
    const today = dayOf(now);
    const d = this.days.get(today)?.switches;
    const week: SwitchStats["week"] = [];
    for (const day = mondayOf(now); dayOf(day) <= today; day.setDate(day.getDate() + 1)) {
      const data = this.days.get(dayOf(day));
      const minutes = data ? Object.values(data.minutes).reduce((a, k) => a + sumKinds(k), 0) : 0;
      week.push({ day: dayOf(day), switches: data?.switches.switches ?? 0, minutes });
    }
    return {
      today: {
        switches: d?.switches ?? 0,
        byHour: d ? [...d.byHour] : emptySwitchDay().byHour,
        longest: d?.longest ? { ...d.longest } : null,
        current: currentRun(d, now, this.opts.pauseMinutes),
      },
      week,
      minRun: this.opts.minRun,
    };
  }

  /** Step 6: latest day with minutes, per project, over the cached days. */
  lastActive(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [day, { minutes }] of this.days) {
      for (const [project, kinds] of Object.entries(minutes)) {
        if (!project || !sumKinds(kinds)) continue;
        const prev = out.get(project);
        if (!prev || day > prev) out.set(project, day);
      }
    }
    return out;
  }

  /** Step 9c: minutes per project over today, the week, the month and everything (one source per day). */
  periods(now: Date): BilanState["time"] {
    const today = dayOf(now);
    const bounds: Record<Period, string> = { day: today, week: dayOf(mondayOf(now)), month: `${today.slice(0, 8)}01`, total: "" };
    const zero = (): Record<Period, number> => ({ day: 0, week: 0, month: 0, total: 0 });
    const totals = zero();
    const per = new Map<string, Record<Period, number>>();
    let since: string | null = null;
    const days = new Map(this.archive);
    for (const [day, data] of this.days) days.set(day, minutesOf(data.minutes));
    for (const [day, minutes] of days) {
      if (day > today) continue;
      for (const [project, n] of Object.entries(minutes)) {
        if (!n) continue;
        if (!since || day < since) since = day;
        if (!per.has(project)) per.set(project, zero());
        const p = per.get(project)!;
        for (const k of Object.keys(bounds) as Period[]) {
          if (day < bounds[k]) continue;
          p[k] += n;
          totals[k] += n;
        }
      }
    }
    const awayToday = this.days.get(today)?.minutes ?? {};
    const byProject = [...per].map(([project, periods]) => ({ project, periods, ...(awayToday[project]?.away ? { away: awayToday[project]!.away } : {}) })).sort((a, b) => b.periods.total - a.periods.total || a.project.localeCompare(b.project, "fr"));
    return { since, totals, byProject };
  }

  /** First day with a file in the cache: the time log has data since then. */
  firstDay(): string | null {
    let first: string | null = null;
    for (const day of this.days.keys()) if (!first || day < first) first = day;
    return first;
  }
}

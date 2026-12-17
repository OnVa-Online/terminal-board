import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, paths } from "./config.ts";
import { dayOf, mondayOf } from "./timelog.ts";
import { addBucket, bucketCost, UsageScanner, type Prices, type UsageBucket, type UsageDirs } from "./collectors/usage.ts";
import { PERIODS, USAGE_AGENTS, type AgentCost, type BilanState, type Period, type TokenCost, type UsageAgent, type UsageState } from "./types.ts";

/**
 * Step 9c: token counters per day, kept after Claude Code deletes its transcripts (30 days).
 *
 * ~/.terminal-board/usage/<YYYY-MM-DD>.json holds, for one finished day, buckets of
 * counters by agent, project, model and rate class (usage.ts, `UsageBucket`): no text,
 * no prompt, no message id, no path. A day is written once, after a complete scan made
 * after the day ended, and never rewritten (offsets and message ids live in memory only:
 * adding to a file would count twice at each restart, and rebuilding it after the
 * transcripts are gone would shrink it). Today always comes from the live scan.
 *
 * Yesterday is written from the live scan (its scope covers yesterday). Older missing
 * days (first start, days with the board off) are rebuilt by one read of every file
 * still on disk (`UsageScanner` with `all: true`), in the background, then dropped.
 */

const NUM_KEYS = ["input", "cacheRead", "cacheWrite", "cacheWrite1h", "output", "webSearches", "requests"] as const;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

const nextDay = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return dayOf(new Date(y, m - 1, d + 1));
};

/** Rows of a day file; malformed rows are dropped. */
export function readBuckets(raw: unknown): UsageBucket[] | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { rows?: unknown }).rows)) return null;
  const out: UsageBucket[] = [];
  for (const r of (raw as { rows: unknown[] }).rows) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (!(USAGE_AGENTS as unknown[]).includes(o.agent) || typeof o.model !== "string") continue;
    if (o.project !== null && typeof o.project !== "string") continue;
    if (!NUM_KEYS.every((k) => typeof o[k] === "number" && Number.isFinite(o[k]) && (o[k] as number) >= 0)) continue;
    out.push({
      agent: o.agent as UsageAgent,
      project: (o.project as string | null) || null,
      model: o.model,
      long: o.long === true,
      fast: o.fast === true,
      input: o.input as number,
      cacheRead: o.cacheRead as number,
      cacheWrite: o.cacheWrite as number,
      cacheWrite1h: o.cacheWrite1h as number,
      output: o.output as number,
      webSearches: o.webSearches as number,
      requests: o.requests as number,
    });
  }
  return out;
}

export class UsageBook {
  /** Finished days read from or written to the day files. */
  private days = new Map<string, UsageBucket[]>();
  private dir: string;
  private prices: Prices;
  private dirs: UsageDirs | undefined;
  history: "idle" | "running" | "error" = "idle";
  private historyAt = 0;
  /** Day of the last complete history read: not run again that day. */
  private historyDay: string | null = null;
  /** Called when a history read has written its days. */
  onChange: (() => void) | null = null;

  constructor(prices: Prices, dir = paths.usageDir, dirs?: UsageDirs) {
    this.prices = prices;
    this.dir = dir;
    this.dirs = dirs;
  }

  load() {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const n of names) {
      const day = DAY_FILE.exec(n)?.[1];
      if (!day) continue;
      try {
        const rows = readBuckets(JSON.parse(readFileSync(join(this.dir, n), "utf8")));
        if (rows) this.days.set(day, rows);
      } catch {
        console.warn(`[usage] day file ${n} unreadable, skipped`);
      }
    }
  }

  firstDay(): string | null {
    let first: string | null = null;
    for (const d of this.days.keys()) if (!first || d < first) first = d;
    return first;
  }

  has(day: string) {
    return this.days.has(day);
  }

  /** Writes a finished day once; an existing file is never replaced. */
  private write(day: string, rows: UsageBucket[]) {
    if (this.days.has(day)) return;
    const file = join(this.dir, `${day}.json`);
    try {
      mkdirSync(this.dir, { recursive: true });
      if (existsSync(file)) {
        const back = readBuckets(JSON.parse(readFileSync(file, "utf8")));
        if (back) this.days.set(day, back);
        return;
      }
      writeFileSync(file + ".tmp", JSON.stringify({ v: 1, day, rows }) + "\n");
      renameSync(file + ".tmp", file);
      this.days.set(day, rows);
    } catch (e) {
      console.warn(`[usage] day file not written: ${(e as Error).message}`);
    }
  }

  /**
   * After each live refresh: writes the finished days the live scan covers, and starts the
   * history read when older days are missing. Nothing is written after an incomplete scan.
   */
  update(now: Date, live: UsageScanner, liveDays: Map<string, UsageBucket[]>, projectOf: (cwd: string) => string | null) {
    if (!live.complete) return;
    const first = this.firstDay();
    if (first === null) return this.startHistory(projectOf);
    const yesterday = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const liveFrom = dayOf(live.scopeStart(now));
    let missing = false;
    for (let d = nextDay(first); d <= yesterday; d = nextDay(d)) {
      if (this.days.has(d)) continue;
      if (d >= liveFrom) this.write(d, liveDays.get(d) ?? []);
      else missing = true;
    }
    if (missing) this.startHistory(projectOf);
  }

  private startHistory(projectOf: (cwd: string) => string | null) {
    const today = dayOf(new Date());
    if (this.history === "running" || this.historyDay === today) return;
    if (this.history === "error" && Date.now() - this.historyAt < config.usageHistoryRetryMs) return;
    this.history = "running";
    this.historyAt = Date.now();
    void this.readHistory(projectOf);
  }

  /** Exposed for tests: reads every file still on disk and writes the missing finished days. */
  async readHistory(projectOf: (cwd: string) => string | null): Promise<boolean> {
    const started = Date.now();
    try {
      const scan = new UsageScanner(this.prices, this.dirs, { all: true });
      const now = new Date();
      if (!(await scan.refresh(now, true)) || !scan.complete) throw new Error(scan.scanError ?? "scan skipped");
      const days = scan.days(projectOf);
      const yesterday = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
      let from: string | null = this.firstDay();
      for (const d of days.keys()) if (!from || d < from) from = d;
      let written = 0;
      if (from) {
        for (let d = from; d <= yesterday; d = nextDay(d)) {
          if (this.days.has(d)) continue;
          this.write(d, days.get(d) ?? []);
          written++;
        }
      }
      this.history = "idle";
      this.historyDay = dayOf(now);
      console.log(`[usage] history read in ${Math.round((Date.now() - started) / 1000)} s, ${written} day file(s) written`);
      this.onChange?.();
      return true;
    } catch (e) {
      this.history = "error";
      console.warn(`[usage] history read failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** One source per day: the day file for a finished day, else the live scan. */
  merged(liveDays: Map<string, UsageBucket[]>, now: Date): Map<string, UsageBucket[]> {
    const today = dayOf(now);
    const out = new Map<string, UsageBucket[]>();
    for (const [d, rows] of this.days) if (d < today) out.set(d, rows);
    for (const [d, rows] of liveDays) if (d <= today && !out.has(d)) out.set(d, rows);
    return out;
  }
}

// ---------- totals ----------

const zero = (): TokenCost => ({ tokens: 0, cost: 0, unpriced: 0 });
const add = (to: TokenCost, c: TokenCost) => {
  to.tokens += c.tokens;
  to.cost += c.cost;
  to.unpriced += c.unpriced;
};
const zeroAgents = (): AgentCost => ({ all: zero(), claude: zero(), codex: zero(), antigravity: zero(), vibe: zero() });
const zeroPeriods = (): Record<Period, AgentCost> => ({ day: zeroAgents(), week: zeroAgents(), month: zeroAgents(), total: zeroAgents() });

/** First day of each period (YYYY-MM-DD); "" = everything. */
export function periodStarts(now: Date): Record<Period, string> {
  const today = dayOf(now);
  return { day: today, week: dayOf(mondayOf(now)), month: `${today.slice(0, 8)}01`, total: "" };
}

/** Step 9c: tokens and cost over today, the week, the month and everything, per agent and per project. */
export function usagePeriods(days: Map<string, UsageBucket[]>, now: Date, prices: Prices, history: BilanState["usage"]["history"]): BilanState["usage"] {
  const starts = periodStarts(now);
  const today = dayOf(now);
  const totals = zeroPeriods();
  const per = new Map<string | null, Record<Period, AgentCost>>();
  const since: BilanState["usage"]["since"] = { claude: null, codex: null, antigravity: null, vibe: null };
  const unpriced = new Set<string>();
  for (const [day, rows] of days) {
    if (day > today) continue;
    for (const b of rows) {
      const c = bucketCost(b, prices);
      if (!c.tokens) continue;
      if (c.unpriced) unpriced.add(b.model);
      if (!since[b.agent] || day < since[b.agent]!) since[b.agent] = day;
      if (!per.has(b.project)) per.set(b.project, zeroPeriods());
      const p = per.get(b.project)!;
      for (const k of PERIODS) {
        if (day < starts[k]) continue;
        for (const target of [totals[k], p[k]]) {
          add(target.all, c);
          add(target[b.agent], c);
        }
      }
    }
  }
  const byProject = [...per]
    .map(([project, periods]) => ({ project, periods }))
    .sort((a, b) => b.periods.total.all.cost - a.periods.total.all.cost || b.periods.total.all.tokens - a.periods.total.all.tokens);
  return { since, history, totals, byProject, unpriced: [...unpriced].sort() };
}

/** Step 7 header and cards: today and this week, by agent and by project, from the same day buckets as the Bilan. */
export function usageSummary(
  days: Map<string, UsageBucket[]>,
  now: Date,
  prices: Prices,
  natureOf: (project: string) => "client" | "perso" | null,
  meta: { error: string | null; scannedAt: string | null },
): UsageState {
  const today = dayOf(now);
  const monday = dayOf(mondayOf(now));
  const st: UsageState = {
    ok: meta.scannedAt !== null && meta.error === null,
    error: meta.error,
    checked: prices.checked,
    scannedAt: meta.scannedAt,
    today: zero(),
    week: zero(),
    byAgent: [],
    byProject: [],
    unpriced: [],
  };
  const agents = new Map<UsageAgent, { today: TokenCost; week: TokenCost }>();
  const projects = new Map<string | null, { today: TokenCost; week: TokenCost }>();
  const models = new Set<string>();
  for (const [day, rows] of days) {
    if (day < monday || day > today) continue;
    for (const b of rows) {
      const c = bucketCost(b, prices);
      if (!c.tokens) continue;
      if (c.unpriced) models.add(b.model);
      for (const [map, key] of [[agents, b.agent], [projects, b.project]] as const) {
        const m = map as Map<typeof key, { today: TokenCost; week: TokenCost }>;
        if (!m.has(key)) m.set(key, { today: zero(), week: zero() });
        const e = m.get(key)!;
        add(e.week, c);
        if (day === today) add(e.today, c);
      }
      add(st.week, c);
      if (day === today) add(st.today, c);
    }
  }
  st.byAgent = [...agents].map(([agent, v]) => ({ agent, ...v })).sort((a, b) => b.week.cost - a.week.cost);
  st.byProject = [...projects]
    .map(([project, v]) => ({ project, nature: project ? natureOf(project) : null, ...v }))
    .sort((a, b) => b.week.cost - a.week.cost || b.week.tokens - a.week.tokens);
  st.unpriced = [...models].sort();
  return st;
}

/** Sums day buckets (tests and checks). */
export function sumBuckets(lists: UsageBucket[][]): UsageBucket[] {
  const out: UsageBucket[] = [];
  for (const l of lists) for (const b of l) addBucket(out, b);
  return out;
}

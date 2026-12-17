import type { AgentCost, BilanState, IntentState, KanbanColumn, Period, ProjectCard, TokenCost } from "../../server/types.ts";

/**
 * Step 9c: what the Bilan view computes (pure, no React; tested in server/step9c.test.ts).
 */

export const PERIOD_LABEL: Record<Period, string> = { day: "Jour", week: "Semaine", month: "Mois", total: "Total" };

const short = (day: string) => day.split("-").reverse().slice(0, 2).join("/");

/** Row titles of the table: « Aujourd'hui », « Cette semaine · depuis lundi », « Ce mois · depuis le 1er », « Total · depuis le 15/10 ». */
export function periodTitle(p: Period, since: string | null): { title: string; sub: string | null } {
  if (p === "day") return { title: "Aujourd'hui", sub: null };
  if (p === "week") return { title: "Cette semaine", sub: "depuis lundi" };
  if (p === "month") return { title: "Ce mois", sub: "depuis le 1er" };
  return { title: "Total", sub: since ? `depuis le ${short(since)}` : null };
}

/** Earliest of two days (null-safe). */
export const firstOf = (...days: (string | null)[]) => days.reduce<string | null>((a, d) => (d && (!a || d < a) ? d : a), null);

/** Euros at the fixed rate, null without a rate. */
export const toEur = (usd: number, eur: BilanState["eur"]) => (eur ? usd * eur.perUsd : null);

export type ProjectRow = { project: string | null; minutes: number; usage: AgentCost | null };

/** Time and tokens of one period, per project; « hors projet » (time "" and tokens null) last. Rows with nothing are dropped. */
export function projectRows(b: BilanState, period: Period): ProjectRow[] {
  const rows = new Map<string | null, ProjectRow>();
  const row = (project: string | null) => {
    if (!rows.has(project)) rows.set(project, { project, minutes: 0, usage: null });
    return rows.get(project)!;
  };
  for (const t of b.time.byProject) row(t.project || null).minutes += t.periods[period];
  for (const u of b.usage.byProject) row(u.project).usage = u.periods[period];
  return [...rows.values()]
    .filter((r) => r.minutes > 0 || (r.usage?.all.tokens ?? 0) > 0)
    .sort((a, b) => {
      if ((a.project === null) !== (b.project === null)) return a.project === null ? 1 : -1;
      return (b.usage?.all.cost ?? 0) - (a.usage?.all.cost ?? 0) || b.minutes - a.minutes || (a.project ?? "").localeCompare(b.project ?? "", "fr");
    });
}

export const hasTokens = (c: TokenCost | undefined | null) => !!c && c.tokens > 0;

/** Column a card goes back to when it leaves Focus: the one its own `statut` gives (never rewrites `statut`). */
export function naturalColumn(p: ProjectCard): KanbanColumn {
  const s = p.statut?.toLowerCase() ?? null;
  if (s === "clos") return "closed";
  if (s === "pause") return "paused";
  if (s === "attente") return "waiting";
  return "active";
}

/** Projects that can be in Focus tomorrow: a Manager state note (Focus is written there), not closed. */
export const focusCandidates = (cards: ProjectCard[]) => cards.filter((c) => c.tracked && c.column !== "closed");

/**
 * « Garder ces Focus »: the moves to make, removals first (so the column never holds more than
 * the limit), each to an existing column (plan step 2 moves: one write and one commit per project).
 */
export function focusMoves(cards: ProjectCard[], chosen: Set<string>): { card: ProjectCard; to: KanbanColumn }[] {
  const out: { card: ProjectCard; to: KanbanColumn }[] = [];
  for (const c of cards) if (c.column === "focus" && !chosen.has(c.name)) out.push({ card: c, to: naturalColumn(c) });
  for (const c of cards) if (c.column !== "focus" && chosen.has(c.name) && c.tracked && c.column !== "closed") out.push({ card: c, to: "focus" });
  return out;
}

/** Drifts of today's blocks: the sum, and whether some blocks finished before the count existed. */
export function driftCount(blocks: BilanState["blocks"]): { drifts: number; unknown: number } {
  let drifts = 0;
  let unknown = 0;
  for (const b of blocks) {
    if (typeof b.drifts === "number") drifts += b.drifts;
    else unknown++;
  }
  return { drifts, unknown };
}

/** `away` (11b): minutes away from the Mac, part of `minutes`. */
export type DayBar = { project: string | null; minutes: number; inBlock: number; away?: number };

/**
 * Step 9e: time per project today, split « en bloc » / « hors bloc ». En bloc = the `on` minutes of today's finished
 * blocks of the project plus the running block's, never more than the project's time of the day (the two are counted
 * apart). « Hors projet » (null, last) has no block part. Projects with no minute today are left out.
 */
export function dayBars(b: BilanState, current: IntentState["current"]): DayBar[] {
  const onBy = new Map<string, number>();
  // 11b: the minutes of a block « hors Mac » are in the block too.
  for (const x of b.blocks) onBy.set(x.project, (onBy.get(x.project) ?? 0) + x.on + (x.awayMinutes ?? 0));
  if (current) onBy.set(current.project, (onBy.get(current.project) ?? 0) + current.on);
  const bars = b.time.byProject
    .filter((r) => r.periods.day > 0)
    .map((r) => {
      const project = r.project === "" ? null : r.project;
      const minutes = r.periods.day;
      const away = Math.min(minutes, r.away ?? 0);
      return { project, minutes, inBlock: project === null ? 0 : Math.min(minutes, onBy.get(project) ?? 0), ...(away > 0 ? { away } : {}) };
    });
  return bars.sort((x, y) => Number(x.project === null) - Number(y.project === null) || y.minutes - x.minutes || (x.project ?? "").localeCompare(y.project ?? "", "fr"));
}

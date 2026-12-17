import { daysBetween } from "./timelog.ts";
import type { ProjectCard, WipState } from "./types.ts";

/**
 * Step 6: Focus column limit and dormant Focus projects (display only: since plan step 2,
 * the user moves a card from the kanban, see vaultwrite.ts; the limit itself is never enforced).
 * Last activity of a project = latest of: a minute in the time log, the
 * Manager's `last_touched`, a Drive file, a live agent session on it.
 */

const latest = (days: (string | null | undefined)[]) => days.reduce<string | null>((a, d) => (d && (!a || d > a) ? d : a), null);

export function wipState(
  cards: ProjectCard[],
  activity: (project: string) => (string | null | undefined)[],
  today: string,
  /** First day of the time log: before `dormantDays` of history, "no activity" proves nothing. */
  historyFrom: string | null,
  limit: number,
  dormantDays: number,
): WipState {
  const focus = cards.filter((c) => c.column === "focus");
  const enoughHistory = !!historyFrom && daysBetween(historyFrom, today) >= dormantDays;
  const dormant: WipState["dormant"] = [];
  for (const c of focus) {
    const lastDay = latest([...activity(c.name), c.lastTouched]);
    const days = lastDay ? Math.max(0, daysBetween(lastDay, today)) : null;
    if (days !== null ? days >= dormantDays : enoughHistory) dormant.push({ project: c.name, days, lastDay });
  }
  return { limit, count: focus.length, dormantDays, dormant };
}

/**
 * Step 9c, « À relancer »: projects waiting (En attente, or `attente_de` set) with no activity for
 * `days` days. There is no "waiting since" date: the last activity (time log, Drive, live session,
 * the Manager's `last_touched`) stands for it. `days` null: no activity seen at all.
 */
export function followUps(
  cards: ProjectCard[],
  activity: (project: string) => (string | null | undefined)[],
  today: string,
  days: number,
): { project: string; waitingFor: string | null; days: number | null; lastDay: string | null }[] {
  const out: ReturnType<typeof followUps> = [];
  for (const c of cards) {
    if (c.column === "closed" || c.column === "paused") continue;
    if (c.column !== "waiting" && !c.waitingFor) continue;
    const lastDay = latest([...activity(c.name), c.lastTouched]);
    const n = lastDay ? Math.max(0, daysBetween(lastDay, today)) : null;
    if (n === null || n >= days) out.push({ project: c.name, waitingFor: c.waitingFor, days: n, lastDay });
  }
  return out.sort((a, b) => (b.days ?? Infinity) - (a.days ?? Infinity) || a.project.localeCompare(b.project, "fr"));
}

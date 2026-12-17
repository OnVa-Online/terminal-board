import type { BoardState, IntentState, KanbanColumn, ProjectCard } from "../../server/types.ts";

/**
 * Step 11a (28/11): free notes « j'ai fait X » written at the end of the project journal (POST /api/notes).
 * Pure helpers shared by Bilan (« + Noter ») and Faire (the question after a block), tested in server/step11a.test.ts.
 */

/** Same limit as the server (`NOTE_MAX` of server/state.ts). */
export const NOTE_MAX = 300;

/** After a block, Faire asks « Qu'as-tu fait ? » for this long (unless answered or skipped). */
export const ASK_AFTER_BLOCK_MS = 3 * 60 * 60_000;

/** localStorage key: end (ISO) of the last block answered or skipped on this device. */
export const ASKED_KEY = "tb-note-asked";

const ORDER: KanbanColumn[] = ["focus", "active", "waiting", "paused"];

/** Projects a note can go to: a journal, not closed; Focus first, then En cours, En attente, En pause. */
export function noteProjects(cards: ProjectCard[]): ProjectCard[] {
  return cards
    .filter((c) => c.journal && c.column !== "closed")
    .sort((a, b) => ORDER.indexOf(a.column) - ORDER.indexOf(b.column) || a.name.localeCompare(b.name, "fr"));
}

/** Project offered first: the running block, else the last block of today, else the first of the list. */
export function defaultNoteProject(state: Pick<BoardState, "projects" | "concentration">): string | null {
  const list = noteProjects(state.projects);
  const has = (n: string | undefined | null) => !!n && list.some((c) => c.name === n);
  const intent = state.concentration?.intent;
  if (has(intent?.current?.project)) return intent!.current!.project;
  if (has(intent?.last?.project)) return intent!.last!.project;
  return list[0]?.name ?? null;
}

/** Faire, without a block: ask « Qu'as-tu fait sur X ? » for the last block of today, once per block and device. */
export function askAfterBlock(last: IntentState["last"], now: Date, answeredEnd: string | null, cards: ProjectCard[]): boolean {
  if (!last || last.end === answeredEnd) return false;
  const ended = Date.parse(last.end);
  const since = now.getTime() - ended;
  if (!Number.isFinite(ended) || since < 0 || since >= ASK_AFTER_BLOCK_MS) return false;
  return noteProjects(cards).some((c) => c.name === last.project);
}

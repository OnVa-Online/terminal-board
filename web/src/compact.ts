import type { KanbanColumn, ProjectCard, Terminal } from "../../server/types.ts";

/**
 * Step 9e, Planifier: what the compact Focus cards and the folded kanban show. Pure (no React), tested in
 * server/step9e.test.ts.
 */

/** « Prochaine » (the next action of the card) and the two open tasks after it, waiting tasks left out. */
export function focusTasks(p: ProjectCard, more = 2): { next: string | null; rest: string[] } {
  const next = p.nextAction;
  const rest = (p.tasks ?? [])
    .filter((t) => t.waiting === null && t.text !== next)
    .slice(0, more)
    .map((t) => t.text);
  return { next, rest };
}

export type SessionTone = "wait" | "busy" | "idle";

/** One line for the sessions of a project: the most urgent state wins (t'attend, then travaille, then au repos). */
export function sessionLine(terminals: Terminal[]): { tone: SessionTone; text: string } | null {
  const agents = terminals.filter((t) => t.agent !== "none");
  const count = (f: (t: Terminal) => boolean) => agents.filter(f).length;
  const wait = count((t) => t.state === "waiting" || t.state === "other");
  if (wait) return { tone: "wait", text: wait > 1 ? `${wait} sessions t'attendent` : "1 session t'attend" };
  const busy = count((t) => t.state === "busy");
  if (busy) return { tone: "busy", text: busy > 1 ? `${busy} sessions travaillent` : "1 session travaille" };
  if (agents.length) return { tone: "idle", text: agents.length > 1 ? `${agents.length} sessions au repos` : "1 session au repos" };
  return null;
}

export type RestRow = { column: KanbanColumn; title: string; items: { name: string; note: string | null }[] };

const REST: { column: KanbanColumn; title: string }[] = [
  { column: "active", title: "En cours" },
  { column: "waiting", title: "En attente" },
  { column: "paused", title: "En pause" },
];

/**
 * The kanban folded under the Focus cards: one line per column (En cours, En attente, En pause), names in
 * alphabetical order, `attente_de` beside the name. Empty columns are left out; Focus and Clos are not repeated.
 */
export function kanbanRest(projects: ProjectCard[]): RestRow[] {
  return REST.map(({ column, title }) => ({
    column,
    title,
    items: projects
      .filter((p) => p.column === column)
      .sort((a, b) => a.name.localeCompare(b.name, "fr"))
      .map((p) => ({ name: p.name, note: p.waitingFor })),
  })).filter((r) => r.items.length > 0);
}

/** `#projet/<name>` names a project that is not on a Focus card: the kanban must unfold to show it. */
export function hashNeedsKanban(hash: string, projects: ProjectCard[]): boolean {
  let h = hash;
  try {
    h = decodeURIComponent(hash);
  } catch {
    return false;
  }
  if (!h.toLowerCase().startsWith("#projet/")) return false;
  const name = h.slice(8);
  const p = projects.find((x) => x.name === name);
  return !!p && p.column !== "focus";
}

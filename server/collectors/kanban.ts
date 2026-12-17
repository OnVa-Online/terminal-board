import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import type { KanbanColumn, ProjectCard } from "../types.ts";
import { listVaultProjects, vaultProjectSection } from "./projects.ts";
import { readTaskSection, rev } from "../vaultwrite.ts";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";

/**
 * Step 3: the projects kanban (written by the board since plan step 2, see vaultwrite.ts).
 * - every Projects/<X>/ folder of the vault, with the `statut:` of its entry note;
 * - joined with the Manager state notes (Superviseur/projets/etat-*.md, `type: etat-projet`)
 *   on their `project:` field: nature, focus, next_action, attente_de, deadline, etape…;
 * - a state note without a project folder still makes a card.
 * Only frontmatter fields are kept; note bodies are never kept nor logged.
 */

const nfc = (s: string) => s.normalize("NFC");

/** Flat YAML frontmatter: `key: value` lines only (lists and nested keys are skipped). Empty values -> null. */
export function readFrontmatter(text: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text);
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) v = v.slice(1, -1).trim();
    out[kv[1]] = v === "" || v === "~" || v === "null" ? null : v;
  }
  return out;
}

const STATUTS = new Set(["actif", "labo", "attente", "pause", "clos"]);

/** Focus first (unless closed), then the entry note `statut`; empty or unknown = actif. */
export function assignColumn(statut: string | null, focus: boolean): KanbanColumn {
  const s = statut?.toLowerCase() ?? null;
  if (s === "clos") return "closed";
  if (focus) return "focus";
  if (s === "pause") return "paused";
  if (s === "attente") return "waiting";
  return "active";
}

/** Projects listed under "**Agence**" in the vault CLAUDE.md: client work (fallback when there is no state note). */
export function agencyProjects(section: string): Set<string> {
  const agence = section.split(/^\*\*Agence\*\*\s*$/m)[1]?.split(/^\*\*/m)[0] ?? "";
  return new Set([...agence.matchAll(/^- `([^`]+)\/`/gm)].map((m) => nfc(m[1])));
}

const isDay = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const toInt = (s: string | null) => (s && /^\d+$/.test(s) ? Number(s) : null);

type Etat = Record<string, string | null>;
type EtatNote = { fm: Etat; path: string; rev: string };

function readStateNotes(vault: string): Map<string, EtatNote> {
  const dir = join(vault, "Superviseur", "projets");
  const out = new Map<string, EtatNote>();
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith("etat-") && n.endsWith(".md"));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const path = join(dir, n);
      const text = nfc(readFileSync(path, "utf8"));
      const fm = readFrontmatter(text);
      if (fm.type !== "etat-projet" || !fm.project) continue;
      out.set(nfc(fm.project), { fm, path, rev: rev(text) });
    } catch {
      /* unreadable note */
    }
  }
  return out;
}

type EntryExtra = { tasks: ProjectCard["tasks"]; journal: boolean };

export function buildCard(
  name: string,
  statutRaw: string | null,
  etat: Etat | undefined,
  agency: Set<string>,
  revs: { entry: string | null; etat: string | null } = { entry: null, etat: null },
  extra: EntryExtra = { tasks: null, journal: false },
): ProjectCard {
  const statut = statutRaw && STATUTS.has(statutRaw.toLowerCase()) ? statutRaw.toLowerCase() : statutRaw;
  const focus = etat?.focus === "true";
  const nature = etat?.nature === "client" || etat?.nature === "perso" ? etat.nature : agency.has(name) ? "client" : "perso";
  const current = toInt(etat?.etape ?? null);
  const total = toInt(etat?.etapes ?? null);
  return {
    name,
    nature,
    statut,
    column: assignColumn(statut, focus),
    focus,
    // Plan step 3 (8d, the user 13/11): with a `## Tâches` section, the next action is its first open task
    // that is not waiting; the Manager script copies it to `next_action` of the state note.
    nextAction: extra.tasks ? (extra.tasks.find((t) => t.waiting === null)?.text ?? null) : (etat?.next_action ?? null),
    waitingFor: etat?.attente_de ?? null,
    deadline: isDay(etat?.deadline ?? null),
    lastTouched: isDay(etat?.last_touched ?? null),
    step: current && total ? { current, total, name: etat?.etape_nom ?? null } : null,
    tracked: !!etat,
    entryRev: revs.entry,
    etatRev: etat ? revs.etat : null,
    tasks: extra.tasks,
    journal: extra.journal,
  };
}

/** Nearest deadline first, then most recently touched, then name. */
export function compareCards(a: ProjectCard, b: ProjectCard): number {
  if (a.deadline !== b.deadline) {
    if (!a.deadline) return 1;
    if (!b.deadline) return -1;
    return a.deadline.localeCompare(b.deadline);
  }
  const t = (b.lastTouched ?? "").localeCompare(a.lastTouched ?? "");
  return t || a.name.localeCompare(b.name, "fr");
}

/** Files behind each card (server side only: a write never takes a path from the page). */
export type KanbanFiles = Map<string, { entry: string | null; etat: string | null; journal: string | null }>;

/** `Journal <entry note name>.md`, next to the entry note (vault format of 13/11). */
export const journalPath = (entryPath: string) => join(dirname(entryPath), `Journal ${basename(entryPath, ".md")}.md`);

function entryExtra(entry: string, entryPath: string | null): EntryExtra & { journalPath: string | null } {
  if (!entryPath) return { tasks: null, journal: false, journalPath: null };
  const sec = readTaskSection(entry);
  const j = journalPath(entryPath);
  const journal = existsSync(j);
  return { tasks: sec ? sec.tasks.map(({ line, text, waiting, multiline }) => ({ line, text, waiting, multiline })) : null, journal, journalPath: journal ? j : null };
}

export function readKanbanFiles(vault = config.vault): { cards: ProjectCard[]; files: KanbanFiles } {
  const root = nfc(vault);
  const section = vaultProjectSection(root);
  const agency = agencyProjects(section);
  const etats = readStateNotes(root);
  const cards: ProjectCard[] = [];
  const files: KanbanFiles = new Map();
  const seen = new Set<string>();
  for (const p of listVaultProjects(root, section)) {
    seen.add(p.project);
    const e = etats.get(p.project);
    const x = entryExtra(p.entry, p.entryPath);
    cards.push(buildCard(p.project, readFrontmatter(p.entry).statut ?? null, e?.fm, agency, { entry: p.entryPath ? rev(p.entry) : null, etat: e?.rev ?? null }, x));
    files.set(p.project, { entry: p.entryPath, etat: e?.path ?? null, journal: x.journalPath });
  }
  for (const [name, e] of etats) {
    if (seen.has(name)) continue;
    cards.push(buildCard(name, null, e.fm, agency, { entry: null, etat: e.rev }));
    files.set(name, { entry: null, etat: e.path, journal: null });
  }
  return { cards: cards.sort(compareCards), files };
}

export function readKanban(vault = config.vault): ProjectCard[] {
  return readKanbanFiles(vault).cards;
}

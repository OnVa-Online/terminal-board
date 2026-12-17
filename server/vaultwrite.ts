import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { KanbanColumn, ProjectCard, ProposalChanges } from "./types.ts";
import { parseChanges, parseProposal, proposalProject } from "./proposalparse.ts";

export { parseChanges, parseProposal, proposalProject };

/**
 * Plan step 2 (8a, 13/11): the board writes in the vault.
 * Guards (decided by the user on 13/11):
 * - targeted edit of one frontmatter field or one line, never a full rewrite of a note;
 * - refused when the file changed since it was read (content hash `rev`);
 * - nothing is ever deleted;
 * - one line in Superviseur/journal-board.md per write;
 * - one `[board] …` commit of the touched files only (`git commit --only`).
 * The board never writes the vault CLAUDE.md / AGENTS.md (refused below whatever the caller asks).
 */

const nfc = (s: string) => s.normalize("NFC");

/** Control characters and the Unicode line/paragraph separators (they break a line in some readers). */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** Content hash of a note as the board read it (NFC, so the two read paths agree). */
export const rev = (text: string) => createHash("sha256").update(nfc(text)).digest("hex").slice(0, 16);

/** A double-quoted YAML scalar on one line. `"` becomes `'` (the kanban reader does not unescape). */
export function yamlString(s: string): string {
  return `"${s.replace(CONTROL, " ").replace(/\\/g, "/").replace(/"/g, "'").trim()}"`;
}

const FM = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;

/**
 * Sets `key: value` in the frontmatter, touching that line only.
 * Missing key: inserted after the first present key of `after`, else at the end of the frontmatter.
 * Returns null without a frontmatter.
 */
export function setField(text: string, key: string, value: string, after: string[] = []): string | null {
  const m = FM.exec(text);
  if (!m) return null;
  const eol = m[2].includes("\r\n") ? "\r\n" : "\n";
  const lines = m[2].split(/\r?\n/);
  const line = `${key}: ${value}`;
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at >= 0) {
    if (lines[at] === line) return text;
    lines[at] = line;
  } else {
    const anchor = after.map((k) => lines.findIndex((l) => l.startsWith(`${k}:`))).find((i) => i >= 0);
    if (anchor === undefined) lines.push(line);
    else lines.splice(anchor + 1, 0, line);
  }
  return m[1] + lines.join(eol) + m[3] + text.slice(m[0].length);
}

/** Ticks the box of line `line` (1-based) if it is still exactly `expected`. */
export function tickLine(text: string, line: number, expected: string): string | null {
  const lines = text.split("\n");
  const raw = lines[line - 1];
  if (raw === undefined || raw.replace(/\r$/, "") !== expected || !raw.startsWith("- [ ] ")) return null;
  lines[line - 1] = "- [x] " + raw.slice(6);
  return lines.join("\n");
}

/** One line of text the board writes: no line breaks, collapsed spaces, at most `max` characters. */
export function oneLine(s: string, max: number): string {
  const t = s.replace(CONTROL, " ").replace(/\s{2,}/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

/** Index after the last line of the list item that starts at `i` (indented continuation lines). */
function itemEnd(lines: string[], i: number): number {
  let j = i + 1;
  while (j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\s*- \[/.test(lines[j])) j++;
  return j;
}

/**
 * Ticks a proposal and puts `mark` first, so the Manager reads it before the text:
 * `- [ ] X` → `- [x] **<mark>** : X`. Used for « écartée » and « remplacée ».
 * `insert`: lines added right after the item (the user's edited version); nothing is removed.
 */
export function markProposal(text: string, line: number, expected: string, mark: string, insert: string[] = []): string | null {
  const lines = text.split("\n");
  const raw = lines[line - 1];
  if (raw === undefined || raw.replace(/\r$/, "") !== expected || !raw.startsWith("- [ ] ")) return null;
  const cr = raw.endsWith("\r") ? "\r" : "";
  lines[line - 1] = `- [x] **${mark}** : ${raw.slice(6)}`;
  if (insert.length) lines.splice(itemEnd(lines, line - 1), 0, ...insert.map((l) => l + cr));
  return lines.join("\n");
}

// --- Tasks of an entry note (8b) --------------------------------------------

export type TaskLine = { line: number; raw: string; text: string; waiting: string | null; multiline: boolean };
/** `heading`: 1-based line of `## Tâches`; `end`: 0-based index of the first line after the section. */
export type TaskSection = { heading: number; end: number; tasks: TaskLine[] };

const TASKS_HEADING = /^##\s+Tâches\s*$/;

/** `… #attente (raison)` → text and reason; the last `#attente` counts (a task can hold parentheses before it). */
export function splitWaiting(body: string): { text: string; waiting: string | null } {
  const i = body.lastIndexOf("#attente");
  if (i < 0 || (i > 0 && !/\s/.test(body[i - 1])) || /[\w-]/.test(body[i + 8] ?? "")) return { text: body.trim(), waiting: null };
  const rest = body.slice(i + 8).trim();
  const reason = /^\((.*)\)$/.exec(rest)?.[1] ?? rest;
  return { text: body.slice(0, i).trim(), waiting: reason.trim() };
}

/** The `## Tâches` section (1-based lines): its open boxes, in order. null without the section. */
export function readTaskSection(text: string): TaskSection | null {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const heading = lines.findIndex((l) => TASKS_HEADING.test(l));
  if (heading < 0) return null;
  let end = heading + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  const tasks: TaskLine[] = [];
  for (let i = heading + 1; i < end; i++) {
    if (!lines[i].startsWith("- [ ] ")) continue;
    const { text: t, waiting } = splitWaiting(lines[i].slice(6));
    tasks.push({ line: i + 1, raw: lines[i], text: t, waiting, multiline: itemEnd(lines, i) > i + 1 });
  }
  return { heading: heading + 1, end, tasks };
}

/** `- [ ] text`, with ` #attente (reason)` (or a bare ` #attente`) when waiting is not null. */
export const taskLine = (text: string, waiting: string | null) =>
  `- [ ] ${text}${waiting === null ? "" : waiting ? ` #attente (${waiting.replace(/[()]/g, "")})` : " #attente"}`;

export type TaskOp =
  | { op: "add"; text: string; top: boolean }
  | { op: "remove"; line: number; raw: string }
  | { op: "set"; line: number; raw: string; to: string }
  | { op: "swap"; line: number; raw: string; dir: -1 | 1 };

/** One task edit, checked against the line as it was read. null: no section, or the line is not as expected. */
export function applyTaskOp(text: string, o: TaskOp): string | null {
  const sec = readTaskSection(text);
  if (!sec) return null;
  const lines = text.split("\n");
  const cr = lines[sec.heading - 1].endsWith("\r") ? "\r" : "";
  if (o.op === "add") {
    const line = taskLine(o.text, null) + cr;
    const last = sec.tasks[sec.tasks.length - 1];
    if (last) {
      // At the top, or after the last open task (past its continuation lines).
      const at = o.top ? sec.tasks[0].line - 1 : itemEnd(lines, last.line - 1);
      lines.splice(at, 0, line);
    } else {
      // No open task: under the heading, with a blank line before and after the list.
      let i = sec.heading;
      while (i < sec.end && lines[i].replace(/\r$/, "") === "") i++;
      lines.splice(sec.heading, i - sec.heading, cr, line, cr);
    }
    return lines.join("\n");
  }
  const t = sec.tasks.find((x) => x.line === o.line);
  if (!t || t.raw !== o.raw || t.multiline) return null;
  if (o.op === "remove") lines.splice(o.line - 1, 1);
  else if (o.op === "set") lines[o.line - 1] = o.to + cr;
  else {
    const other = sec.tasks[sec.tasks.indexOf(t) + o.dir];
    if (!other || other.multiline) return null;
    [lines[t.line - 1], lines[other.line - 1]] = [lines[other.line - 1], lines[t.line - 1]];
  }
  return lines.join("\n");
}

/** Appends one line at the end of a note (project journal: entries are only ever added at the end). */
export function appendLine(text: string, line: string): string {
  return (text.endsWith("\n") ? text : text + "\n") + line + "\n";
}

// --- Card moves -------------------------------------------------------------

export type FieldEdit = { file: "entry" | "etat"; key: string; value: string; after: string[] };
export type MovePlan = { ok: true; edits: FieldEdit[]; summary: string } | { ok: false; error: string; message: string };

const COLUMN_NAME: Record<KanbanColumn, string> = { focus: "Focus", active: "En cours", waiting: "En attente", paused: "En pause", closed: "Clos" };
export const COLUMNS = Object.keys(COLUMN_NAME) as KanbanColumn[];
const STATUT_OF: Partial<Record<KanbanColumn, string>> = { waiting: "attente", paused: "pause", closed: "clos" };
const AFTER_STATUT = ["project", "date"];
const AFTER_FOCUS = ["etape_nom", "nature", "type"];

/**
 * What a move writes. Focus is the `focus:` of the state note; the other columns are the
 * `statut:` of the entry note. "En cours" leaves `labo` and an empty statut alone (both show as active).
 */
export function planMove(card: ProjectCard, to: KanbanColumn): MovePlan {
  if (!COLUMNS.includes(to)) return { ok: false, error: "invalid", message: "Colonne inconnue." };
  if (card.column === to) return { ok: false, error: "same", message: "La carte est déjà dans cette colonne." };
  const edits: FieldEdit[] = [];
  const statut = card.statut?.toLowerCase() ?? null;
  if (to === "focus") {
    if (!card.tracked) return { ok: false, error: "no-etat", message: "Pas de note d'état du Manager pour ce projet : le Focus y est écrit." };
    if (statut === "clos") return { ok: false, error: "closed", message: "Projet clos : remets-le d'abord En cours." };
    edits.push({ file: "etat", key: "focus", value: "true", after: AFTER_FOCUS });
  } else {
    if (card.focus) edits.push({ file: "etat", key: "focus", value: "false", after: AFTER_FOCUS });
    const target = to === "active" ? (statut === "pause" || statut === "attente" || statut === "clos" ? "actif" : null) : STATUT_OF[to]!;
    if (target && target !== statut) edits.push({ file: "entry", key: "statut", value: target, after: AFTER_STATUT });
  }
  if (edits.some((e) => e.file === "entry") && card.entryRev === null) return { ok: false, error: "no-entry", message: "Pas de note d'entrée pour ce projet." };
  if (!edits.length) return { ok: false, error: "same", message: "Rien à changer." };
  const from = card.statut && card.column !== "focus" ? `${COLUMN_NAME[card.column]} (${card.statut})` : COLUMN_NAME[card.column];
  return { ok: true, edits, summary: `${card.name} : ${from} → ${COLUMN_NAME[to]}` };
}

// --- Manager proposals ------------------------------------------------------

export type RawProposal = { line: number; first: string; text: string; heading: string | null };

/**
 * Unchecked top-level boxes of a Manager file. `underHeading`: only below a heading that
 * contains "Propositions" (daily briefs); otherwise the whole file (Superviseur/propositions.md).
 */
export function readProposalLines(text: string, underHeading: boolean): RawProposal[] {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const out: RawProposal[] = [];
  let inside = !underHeading;
  let heading: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^#{1,6}\s/.test(l)) {
      if (underHeading) inside = /propositions/i.test(l);
      heading = l.replace(/^#+\s*/, "");
      continue;
    }
    if (!inside || !l.startsWith("- [ ] ")) continue;
    const parts = [l.slice(6).trim()];
    for (let j = i + 1; j < lines.length && /^\s{2,}\S/.test(lines[j]) && !/^\s*- \[/.test(lines[j]); j++) parts.push(lines[j].trim());
    out.push({ line: i + 1, first: l, text: parts.join(" "), heading });
  }
  return out;
}

/** YAML value of a state-note field. */
export function etatValue(key: string, v: string): string {
  return key === "etape_nom" || key === "next_action" || key === "attente_de" ? yamlString(v) : v;
}

/** Short French description of the changes, for the button and the journal. */
export function describeChanges(c: ProposalChanges): string {
  const parts: string[] = [];
  const e = c.etat;
  if (e.etape || e.etapes) parts.push(`étape ${e.etape ?? "?"}${e.etapes ? ` sur ${e.etapes}` : ""}${e.etape_nom ? ` « ${e.etape_nom} »` : ""}`);
  else if (e.etape_nom) parts.push(`nom d'étape « ${e.etape_nom} »`);
  if (e.next_action) parts.push(`prochaine action « ${e.next_action} »`);
  if (e.deadline) parts.push(`échéance ${e.deadline}`);
  if (e.attente_de) parts.push(`attente de « ${e.attente_de} »`);
  if (e.focus) parts.push(e.focus === "true" ? "Focus" : "hors Focus");
  if (c.statut) parts.push(`statut ${c.statut}`);
  return parts.join(" · ");
}

// --- Writing and committing -------------------------------------------------

/**
 * `create` (8c): a new file, refused if it already exists (never overwritten); `apply` gets "".
 * Its folder is created if needed.
 */
export type Edit = { path: string; expectRev: string | null; apply: (text: string) => string | null; create?: boolean };
export type WriteResult = { ok: true; committed: boolean; message: string } | { ok: false; status: number; error: string; message: string };

const run = (cmd: string, args: string[], cwd: string) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(cmd, args, { cwd, timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }),
    );
  });

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const JOURNAL = join("Superviseur", "journal-board.md");

function journalHeader(day: string): string {
  return [
    "---",
    `date: ${day}`,
    "project: Terminal Board",
    "source: terminal-board",
    "tags: [superviseur, terminal-board, journal]",
    "---",
    "",
    "# Journal du board",
    "",
    "Une ligne par écriture du board (Terminal Board) dans le vault, ajoutée à la fin par le board lui-même, avec son commit `[board] …`. Lu par le Manager. Jamais réécrit ni réordonné.",
    "",
  ].join("\n");
}

function writeAtomic(path: string, text: string) {
  const tmp = join(dirname(path), `.tb-${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tmp, text, "utf8");
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Creates `dir` and its missing parents; returns the folders it made, outermost first. */
function makeDirs(dir: string): string[] {
  const missing: string[] = [];
  for (let d = dir; !existsSync(d); d = dirname(d)) missing.unshift(d);
  if (missing.length) mkdirSync(dir, { recursive: true });
  return missing;
}

/** Lower case: APFS ignores case, `claude.md` is the same file. */
const FORBIDDEN = new Set(["claude.md", "agents.md"]);

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

export class VaultWriter {
  private queue: Promise<unknown> = Promise.resolve();
  private vault: string;
  private now: () => Date;
  private git: string;

  constructor(vault: string, now = () => new Date(), git = "git") {
    this.vault = vault;
    this.now = now;
    this.git = git;
  }

  /** Writes are serialized: two clicks never race on the same file. */
  write(edits: Edit[], summary: string): Promise<WriteResult> {
    const next = this.queue.then(() => this.doWrite(edits, summary));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * The vault-relative path, or null: outside the vault, a dot folder or file, CLAUDE.md / AGENTS.md
   * (any case), or a symbolic link on the way that leads out of the vault or to those two files.
   */
  private inside(path: string): string | null {
    const rel = relative(this.vault, path);
    if (!rel || isAbsolute(rel) || rel.startsWith("..") || rel.split(sep).some((p) => p === ".." || p.startsWith(".")) || FORBIDDEN.has(rel.toLowerCase())) return null;
    try {
      const root = realpathSync(this.vault);
      // The file itself when it exists, else its nearest existing folder. A dangling link is refused.
      let p = path;
      while (!existsSync(p)) {
        if (isLink(p)) return null;
        p = dirname(p);
      }
      const real = relative(root, realpathSync(p));
      if (isAbsolute(real) || real.startsWith("..") || FORBIDDEN.has(real.toLowerCase())) return null;
    } catch {
      return null;
    }
    return rel;
  }

  private async doWrite(edits: Edit[], summary: string): Promise<WriteResult> {
    const plans: { path: string; rel: string; before: string; after: string; create: boolean }[] = [];
    for (const e of edits) {
      const rel = this.inside(e.path);
      if (!rel) return { ok: false, status: 400, error: "path", message: "Fichier hors du vault ou interdit." };
      let before: string;
      if (e.create) {
        if (existsSync(e.path) || plans.some((p) => p.path === e.path)) return { ok: false, status: 409, error: "exists", message: `${rel} existe déjà : rien n'est écrit.` };
        before = "";
      } else
        try {
          before = readFileSync(e.path, "utf8");
        } catch {
          return { ok: false, status: 404, error: "missing", message: `${rel} introuvable.` };
        }
      if (e.expectRev !== null && rev(before) !== e.expectRev)
        return { ok: false, status: 409, error: "changed", message: `${rel} a changé depuis sa lecture (Obsidian, un agent ou le Manager) : la page est rechargée, refais l'action.` };
      const prev = plans.find((p) => p.path === e.path);
      const after = e.apply(prev ? prev.after : before);
      if (after === null) return { ok: false, status: 422, error: "format", message: `${rel} : format inattendu, rien n'est écrit.` };
      if (prev) prev.after = after;
      else plans.push({ path: e.path, rel, before, after, create: !!e.create });
    }
    const changed = plans.filter((p) => p.after !== p.before);
    if (!changed.length) return { ok: false, status: 409, error: "same", message: "Rien à changer." };

    const done: typeof changed = [];
    const madeDirs: string[] = [];
    try {
      for (const p of changed) {
        if (p.create) {
          madeDirs.push(...makeDirs(dirname(p.path)));
          // `wx`: fails if the file appeared since the check above (never overwrites).
          writeFileSync(p.path, p.after, { encoding: "utf8", flag: "wx" });
        } else writeAtomic(p.path, p.after);
        done.push(p);
      }
    } catch (e) {
      // Put back what was already written: never leave half a move. For a file this write created,
      // putting back means removing it (and the folders it made): the only removal the board does,
      // and only of what it wrote a moment ago in the same failed write.
      const failed: string[] = [];
      for (const p of done.reverse()) {
        try {
          if (p.create) rmSync(p.path);
          else writeAtomic(p.path, p.before);
        } catch {
          failed.push(p.rel);
        }
      }
      for (const d of madeDirs.reverse()) {
        try {
          rmdirSync(d); // empty folders only
        } catch {
          /* not empty: leave it */
        }
      }
      console.error(`[vault] write failed: ${(e as Error).message}`);
      return {
        ok: false,
        status: 500,
        error: "write",
        message: failed.length ? `Écriture interrompue ; à vérifier à la main : ${failed.join(", ")}.` : "Écriture impossible, rien n'a changé.",
      };
    }

    const d = this.now();
    const journal = join(this.vault, JOURNAL);
    const line = `- ${localDay(d)} ${pad(d.getHours())}:${pad(d.getMinutes())} — ${summary} (${changed.map((p) => p.rel).join(", ")})\n`;
    try {
      const head = existsSync(journal) ? readFileSync(journal, "utf8") : journalHeader(localDay(d));
      writeAtomic(journal, (head.endsWith("\n") ? head : head + "\n") + line);
    } catch (e) {
      console.error(`[vault] journal-board.md not written: ${(e as Error).message}`);
    }

    const paths = [...changed.map((p) => p.rel), JOURNAL];
    const committed = await this.commit(paths, `[board] ${summary}`);
    console.log(`[vault] ${committed ? "committed" : "written, not committed"}: ${paths.join(", ")}`);
    return { ok: true, committed, message: committed ? "Écrit et commité dans le vault." : "Écrit dans le vault, mais pas commité (Git occupé ?) : un agent le commitera." };
  }

  /** `git add` then `git commit --only` of these paths: other staged or untracked files are left alone. One retry on a lock. */
  private async commit(paths: string[], message: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const add = await run(this.git, ["add", "--", ...paths], this.vault);
      const res = add.code === 0 ? await run(this.git, ["commit", "--only", "--no-verify", "-q", "-m", message, "--", ...paths], this.vault) : add;
      if (res.code === 0) return true;
      console.warn(`[vault] git failed (attempt ${attempt + 1}): ${res.out.trim().split("\n")[0]}`);
      if (!/index\.lock|Unable to create/i.test(res.out)) return false;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  }
}

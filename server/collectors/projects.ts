import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname, sep } from "node:path";
import { config, paths } from "../config.ts";

/**
 * Folder -> vault project.
 * 1. config/projects.json (manual, wins);
 * 2. inside the vault: Projects/<X>/… -> X, anything else -> "Vault";
 * 3. the folder path (or its closest ancestor) searched in the entry notes of
 *    Projects/*, then in all their notes: the project that cites it most wins;
 * 4. otherwise null ("hors projet").
 */

type ManualEntry = { path: string; project: string };

const nfc = (s: string) => s.normalize("NFC");
const expandHome = (p: string) => (p.startsWith("~/") ? join(config.home, p.slice(2)) : p);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function isWithin(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function loadManual(): ManualEntry[] {
  try {
    const raw = JSON.parse(readFileSync(paths.projectsConfig, "utf8")) as { folders?: ManualEntry[] };
    return (raw.folders ?? [])
      .filter((e) => typeof e.path === "string" && typeof e.project === "string")
      .map((e) => ({ path: nfc(expandHome(e.path)).replace(/\/+$/, ""), project: nfc(e.project) }))
      .sort((a, b) => b.path.length - a.path.length);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[projects] bad config/projects.json: ${(e as Error).message}`);
    return [];
  }
}

type ProjectNotes = { project: string; entry: string; all: string };

function readAllNotes(dir: string): string {
  const parts: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    try {
      parts.push(readFileSync(join(e.parentPath, e.name), "utf8"));
    } catch {
      /* unreadable note */
    }
  }
  return nfc(parts.join("\n"));
}

/** The "## Projets" section of the vault CLAUDE.md (empty when unreadable). */
export function vaultProjectSection(vault: string): string {
  try {
    const claude = nfc(readFileSync(join(vault, "CLAUDE.md"), "utf8"));
    return claude.split(/^## Projets\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  } catch {
    return "";
  }
}

/**
 * Projects/<X>/ folders of the vault, with the text of their entry note: the one
 * linked in the vault CLAUDE.md "## Projets" section, else <X>.md ("" when there is none).
 */
export function listVaultProjects(vault: string, section = vaultProjectSection(vault)): { project: string; dir: string; entry: string; entryPath: string | null }[] {
  const projectsDir = join(vault, "Projects");
  if (!existsSync(projectsDir)) return [];
  const linked = new Map<string, string>();
  for (const m of section.matchAll(/^- `([^`]+)\/` — \[\[([^\]|]+)/gm)) linked.set(nfc(m[1]), nfc(m[2]));
  const out: { project: string; dir: string; entry: string; entryPath: string | null }[] = [];
  for (const e of readdirSync(projectsDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name.startsWith("_")) continue;
    const project = nfc(e.name);
    const dir = join(projectsDir, e.name);
    let entry = "";
    let entryPath: string | null = join(dir, `${linked.get(project) ?? project}.md`);
    try {
      entry = nfc(readFileSync(entryPath, "utf8"));
    } catch {
      entryPath = null; // no entry note
    }
    out.push({ project, dir, entry, entryPath });
  }
  return out;
}

function loadProjectNotes(vault: string): ProjectNotes[] {
  return listVaultProjects(vault).map((p) => ({ project: p.project, entry: p.entry, all: readAllNotes(p.dir) }));
}

/** Ways a folder can be written in a note: absolute, "~/…", and Drive-relative ("WORK/CLIENTS/…"). */
export function pathForms(folder: string, home = config.home): string[] {
  const forms = new Set<string>([folder]);
  if (isWithin(folder, home) && folder !== home) forms.add("~" + folder.slice(home.length));
  const drive = folder.indexOf("/My Drive/");
  if (drive >= 0) forms.add(folder.slice(drive + "/My Drive/".length));
  return [...forms].filter((f) => f.length > 3);
}

/** Count mentions of a folder; the match must end at a path boundary ("mairie-val-f" ≠ "mairie-val-f-old"; a final "." is fine). */
export function countMentions(text: string, folder: string, home = config.home): number {
  let n = 0;
  for (const form of pathForms(folder, home)) {
    const lead = form.startsWith("/") || form.startsWith("~") ? "" : "(?<![\\w./-])";
    const re = new RegExp(`${lead}${escapeRe(form)}(?![\\w-]|\\.\\w)`, "g");
    n += text.match(re)?.length ?? 0;
  }
  return n;
}

/** At least ~/a/b; inside a Drive, at least My Drive/a/b/c. */
export function isSpecificFolder(folder: string, home = config.home): boolean {
  if (!isWithin(folder, home) || folder === home) return false;
  const drive = folder.indexOf("/My Drive/");
  if (drive >= 0) return folder.slice(drive + "/My Drive/".length).split("/").filter(Boolean).length >= 3;
  return folder.slice(home.length).split("/").filter(Boolean).length >= 2;
}

export class ProjectResolver {
  private manual: ManualEntry[] = [];
  private notes: ProjectNotes[] = [];
  private cache = new Map<string, string | null>();
  private loadedAt = 0;
  private vault: string;

  constructor(vault = config.vault) {
    this.vault = nfc(vault);
  }

  refresh() {
    this.manual = loadManual();
    this.notes = loadProjectNotes(this.vault);
    this.cache.clear();
    this.loadedAt = Date.now();
  }

  private ensureFresh() {
    if (Date.now() - this.loadedAt > config.projectsRefreshMs) this.refresh();
  }

  resolve(cwdRaw: string): string | null {
    this.ensureFresh();
    const cwd = nfc(cwdRaw).replace(/\/+$/, "");
    if (!cwd) return null;
    if (this.cache.has(cwd)) return this.cache.get(cwd)!;
    const result = this.compute(cwd);
    this.cache.set(cwd, result);
    return result;
  }

  /** Project of config/projects.json for this folder (or an ancestor), if any. */
  manualFor(pathRaw: string): string | null {
    this.ensureFresh();
    const p = nfc(pathRaw).replace(/\/+$/, "");
    return this.manual.find((e) => isWithin(p, e.path))?.project ?? null;
  }

  /**
   * Project that already holds exactly this folder (17/12, folder linked at creation): config/projects.json
   * (the folder or an ancestor: it wins over any note), the vault, or a note that cites this very folder.
   * A note citing only an ancestor does not count: the most specific folder wins in `compute`.
   */
  folderOwner(pathRaw: string): string | null {
    this.ensureFresh();
    const folder = nfc(pathRaw).replace(/\/+$/, "");
    const manual = this.manual.find((e) => isWithin(folder, e.path));
    if (manual) return manual.project;
    if (isWithin(folder, this.vault)) return "Vault";
    for (const tier of ["entry", "all"] as const) {
      const n = this.notes.find((note) => countMentions(note[tier], folder) > 0);
      if (n) return n.project;
    }
    return null;
  }

  private compute(cwd: string): string | null {
    const manual = this.manual.find((e) => isWithin(cwd, e.path));
    if (manual) return manual.project;

    if (isWithin(cwd, this.vault)) {
      const rel = cwd.slice(this.vault.length).split(sep).filter(Boolean);
      if (rel[0] === "Projects" && rel[1]) return rel[1];
      return "Vault";
    }

    // Most specific folder first, never a container folder (~/Sites, My Drive/WORK/CLIENTS…).
    // For each folder: entry notes first, then all the notes of each project.
    for (let folder = cwd; isSpecificFolder(folder); folder = dirname(folder)) {
      for (const tier of ["entry", "all"] as const) {
        let best: { project: string; n: number } | null = null;
        for (const note of this.notes) {
          const n = countMentions(note[tier], folder);
          if (n > 0 && (!best || n > best.n)) best = { project: note.project, n };
        }
        if (best) return best.project;
      }
    }
    return null;
  }
}

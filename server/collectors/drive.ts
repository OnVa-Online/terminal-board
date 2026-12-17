import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import type { DriveFile, DriveState } from "../types.ts";
import { fileApp, lockTarget, squash } from "./apps.ts";

/**
 * Step 4: work done outside the terminal, seen through the files of the Drive.
 * Every folder WORK/CLIENTS/<X> and WORK/PERSO/<X> is a "root" tied to a vault project.
 * Metadata only (readdir + stat): files are never opened, so File Provider never downloads them.
 * File names stay in memory; nothing is written.
 */

/** Folders under the scanned tops that are not projects. CLIENTS/ADMIN links to the other Drive (step 5). */
const SKIP_ROOTS = new Set(["CLIENTS/ADMIN"]);
const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", ".venv", "dist", "build"]);
const TOPS = ["CLIENTS", "PERSO"];

export type DriveRoot = { folder: string; path: string };

export type RawFile = { name: string; path: string; mtimeMs: number; lockOf: string | null };

/** Top folders of the scan, e.g. { folder: "CLIENTS/Mairie Val-Fleuri", path: ".../WORK/CLIENTS/Mairie Val-Fleuri" }. */
export async function listRoots(work = config.driveWork): Promise<DriveRoot[]> {
  const out: DriveRoot[] = [];
  for (const top of TOPS) {
    let entries;
    try {
      entries = await readdir(join(work, top), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const folder = `${top}/${e.name.normalize("NFC")}`;
      if (!SKIP_ROOTS.has(folder)) out.push({ folder, path: join(work, top, e.name) });
    }
  }
  return out;
}

/** Files of a root modified since `sinceMs`, keeping only known document types and lock files. */
export async function walkRoot(path: string, sinceMs: number): Promise<RawFile[]> {
  const out: RawFile[] = [];
  const stack = [path];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const name = e.name.normalize("NFC");
      if (e.isDirectory()) {
        if (!name.startsWith(".") && !SKIP_DIRS.has(name)) stack.push(join(dir, e.name));
        continue;
      }
      if (!e.isFile()) continue;
      const lockOf = lockTarget(name);
      if (!lockOf && (name.startsWith(".") || !fileApp(name))) continue;
      try {
        const s = await stat(join(dir, e.name));
        if (s.mtimeMs >= sinceMs) out.push({ name, path: join(dir, e.name), mtimeMs: s.mtimeMs, lockOf });
      } catch {
        /* gone meanwhile */
      }
    }
  }
  return out;
}

/** Drive root -> vault project: manual config, then the same name as a vault project, then the vault notes. */
export function rootProject(
  root: DriveRoot,
  names: string[],
  resolver: { manualFor(path: string): string | null; resolve(path: string): string | null },
): string | null {
  const manual = resolver.manualFor(root.path);
  if (manual) return manual;
  const base = squash(root.folder.split("/")[1] ?? "");
  const same = names.find((n) => squash(n) === base);
  if (same) return same;
  return resolver.resolve(root.path);
}

const RECENT = 8;

/** Newest first, files of the same folder and app merged ("Image ×12"): agents and exports often write in bursts. */
export function groupRecent(files: DriveFile[], max = RECENT): DriveFile[] {
  const out: DriveFile[] = [];
  const seen = new Map<string, DriveFile>();
  for (const f of files) {
    const key = `${f.folder}\u0000${f.app}`;
    const cur = seen.get(key);
    if (cur) {
      cur.count = (cur.count ?? 1) + 1;
      continue;
    }
    if (out.length >= max) continue;
    const g = { ...f, count: 1 };
    seen.set(key, g);
    out.push(g);
  }
  return out;
}

/** Aggregate per project: the page never gets the raw list (hundreds of files a week on some projects). */
export function summarize(files: (RawFile & { folder: string; project: string | null })[], days: number): DriveState {
  const toFile = (f: RawFile & { folder: string; project: string | null }, name = f.name): DriveFile | null => {
    const app = fileApp(name);
    if (!app) return null;
    return { name, app: app.app, kind: app.kind, at: new Date(f.mtimeMs).toISOString(), project: f.project, folder: f.folder };
  };
  const docs = files.filter((f) => !f.lockOf).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const open = files
    .filter((f) => f.lockOf)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map((f) => toFile(f, f.lockOf!))
    .filter((f): f is DriveFile => !!f);
  const byProject = new Map<string, { files: number; last: DriveFile }>();
  for (const f of docs) {
    if (!f.project) continue;
    const cur = byProject.get(f.project);
    if (cur) cur.files++;
    else byProject.set(f.project, { files: 1, last: toFile(f)! });
  }
  return {
    ok: true,
    error: null,
    days,
    recent: groupRecent(docs.map((f) => toFile(f)!)),
    open,
    byProject: [...byProject.entries()].map(([project, v]) => ({ project, ...v })),
  };
}

export const emptyDrive = (error: string | null = "starting"): DriveState => ({
  ok: false,
  error,
  days: config.driveDays,
  recent: [],
  open: [],
  byProject: [],
});

/** Every recent document (newest first), kept by the server to attribute time; never sent to the page. */
export type DriveIndex = DriveFile[];

export async function scanDrive(
  names: string[],
  resolver: { manualFor(path: string): string | null; resolve(path: string): string | null },
  now = Date.now(),
  work = config.driveWork,
  days = config.driveDays,
): Promise<{ state: DriveState; index: DriveIndex }> {
  const roots = await listRoots(work);
  if (!roots.length) return { state: emptyDrive("drive-unavailable"), index: [] };
  const since = now - days * 86_400_000;
  const all: (RawFile & { folder: string; project: string | null })[] = [];
  for (const root of roots) {
    const files = await walkRoot(root.path, since);
    if (!files.length) continue;
    const project = rootProject(root, names, resolver);
    for (const f of files) all.push({ ...f, folder: root.folder, project });
  }
  const index = all
    .filter((f) => !f.lockOf)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 2_000)
    .map((f) => ({ ...fileApp(f.name)!, name: f.name, at: new Date(f.mtimeMs).toISOString(), project: f.project, folder: f.folder }));
  return { state: summarize(all, days), index };
}

/** Project of a file path: a Drive root first (same rule as the scan), else the folder resolver. */
export function driveRootOf(path: string, work = config.driveWork): DriveRoot | null {
  const p = path.normalize("NFC");
  const w = work.normalize("NFC").replace(/\/+$/, "") + "/";
  if (!p.startsWith(w)) return null;
  const [top, name] = p.slice(w.length).split("/");
  if (!TOPS.includes(top) || !name) return null;
  const folder = `${top}/${name}`;
  if (SKIP_ROOTS.has(folder)) return null;
  return { folder, path: w + folder };
}

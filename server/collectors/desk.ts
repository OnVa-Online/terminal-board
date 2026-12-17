import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppKind, DeskNow, DeskSample, DriveFile, GraphicApps, RawTerminal, Terminal } from "../types.ts";
import { appKind, isLockApp, sameApp, squash } from "./apps.ts";

/**
 * Step 4: which project the front app is working on, right now.
 * Order: focused Ghostty terminal; document path (AXDocument, or a path in the
 * title); a Drive document named in the title; a project name in the title;
 * a single open document (lock file) of that app; the latest Drive file of that
 * app in the last 30 min. Otherwise no project. Titles stay in memory only.
 */

const DRIVE_RECENT_MS = 30 * 60_000;
/** The board's own page (web/index.html <title>, prefixed "⚠ Dérive · " on a drift): watching it is not work on a project. */
export const BOARD_TITLE = "Terminal Board";
/** Window titles are shown only for work apps (a mail subject or a contact name would leak to the page). */
const SHOW_TITLE = new Set<AppKind>(["design", "3d", "office", "code"]);

/**
 * The focused terminal, cross-checked: the Ghostty `tab` class does not reflect
 * the real tabs (1.4), so the focused terminal is trusted only when its title is
 * the window title; otherwise a terminal whose title alone matches the window wins.
 */
export function focusedTerminalId(focus: DeskSample["focus"], raws: RawTerminal[]): string | null {
  if (!focus) return null;
  const byId = raws.find((t) => t.id === focus.id);
  if (byId && byId.name === focus.win) return byId.id;
  const same = raws.filter((t) => t.name === focus.win);
  return same.length === 1 ? same[0].id : null;
}

/** "file:///Users/me/a%20b/x.af" -> "/Users/me/a b/x.af". */
export function docPath(doc: string | null): string | null {
  if (!doc) return null;
  if (doc.startsWith("/")) return doc;
  try {
    return doc.startsWith("file:") ? fileURLToPath(doc).normalize("NFC") : null;
  } catch {
    return null;
  }
}

/** An absolute file path in a window title ("Blender [/Users/me/x.blend]"). */
export function pathInTitle(title: string | null, home: string): string | null {
  if (!title) return null;
  const m = /(?:^|[\s[(])((?:\/Users\/|~\/)[^\][()]+?\.[A-Za-z0-9]{1,8})(?=$|[\s\])])/.exec(title);
  if (!m) return null;
  return m[1].startsWith("~/") ? home + m[1].slice(1) : m[1];
}

/** Longest vault project name found in a title ("… Mairie de Val-Fleuri – WordPress"). Short names (< 5 letters) are ignored. */
export function projectInTitle(title: string | null, names: string[]): string | null {
  if (!title) return null;
  const t = squash(title);
  let best: string | null = null;
  for (const n of names) {
    const s = squash(n);
    if (n === "Vault" || s.length < 5 || !t.includes(s)) continue;
    if (!best || s.length > squash(best).length) best = n;
  }
  return best;
}

const stem = (name: string) => squash(name.replace(/\.[^.]+$/, ""));

/** A Drive document whose name (without extension) is in the title. */
export function fileInTitle(title: string | null, files: DriveFile[]): DriveFile | null {
  if (!title) return null;
  const t = squash(title);
  let best: DriveFile | null = null;
  for (const f of files) {
    const s = stem(f.name);
    if (s.length < 6 || !t.includes(s)) continue;
    if (!best || s.length > stem(best.name).length) best = f;
  }
  return best;
}

export type DeskContext = {
  raws: RawTerminal[];
  terminals: Terminal[];
  /** Lock files (documents open now) and every recent Drive document, newest first. */
  open: DriveFile[];
  files: DriveFile[];
  names: string[];
  projectOfPath: (path: string) => string | null;
  home: string;
  awaySeconds: number;
  now: number;
};

/** Graphic work apps (header token, step 6). */
export const GRAPHIC_KINDS = new Set<AppKind>(["design", "3d", "image", "video"]);

/**
 * Graphic apps used lately: in front while the user was there, in the last
 * `windowMs`. An app left open in the Dock does not count. App names only, in memory.
 */
export class RecentApps {
  private seen = new Map<string, { kind: AppKind; at: number }>();
  private windowMs: number;
  constructor(windowMs: number) {
    this.windowMs = windowMs;
  }

  note(desk: DeskNow | null, now: number) {
    if (desk?.present && desk.app && desk.kind && GRAPHIC_KINDS.has(desk.kind)) this.seen.set(desk.app, { kind: desk.kind, at: now });
    for (const [app, v] of this.seen) if (now - v.at > this.windowMs) this.seen.delete(app);
  }

  /** Front app first, then the most recent. */
  list(desk: DeskNow | null, now: number): GraphicApps {
    const front = desk?.present ? desk.app : null;
    const apps = [...this.seen.entries()]
      .filter(([, v]) => now - v.at <= this.windowMs)
      .map(([name, v]) => ({ name, kind: v.kind, lastAt: new Date(v.at).toISOString(), front: name === front }))
      .sort((a, b) => Number(b.front) - Number(a.front) || b.lastAt.localeCompare(a.lastAt));
    return { minutes: Math.round(this.windowMs / 60_000), apps };
  }
}

const clip = (s: string | null, n = 90) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s);

export function readDesk(sample: DeskSample | null, ctx: DeskContext): DeskNow | null {
  if (!sample) return null;
  const locked = isLockApp(sample.bundle, sample.app);
  const present = !locked && sample.idle !== null && sample.idle < ctx.awaySeconds;
  const kind = locked ? null : appKind(sample.bundle, sample.app);
  const base: DeskNow = {
    present,
    locked,
    app: locked ? null : sample.app,
    kind,
    detail: null,
    project: null,
    via: null,
    windowTitles: sample.ax,
  };
  if (locked) return base;

  if (sample.bundle === "com.mitchellh.ghostty") {
    const id = focusedTerminalId(sample.focus, ctx.raws);
    const t = id ? ctx.terminals.find((x) => x.id === id) : null;
    if (!t) return base;
    return { ...base, detail: clip(t.title), project: t.project, via: t.project ? "terminal" : null };
  }

  const path = docPath(sample.doc) ?? pathInTitle(sample.title, ctx.home);
  const detail = kind && SHOW_TITLE.has(kind) ? clip(path ? basename(path) : sample.title) : null;
  const hit = (project: string | null, via: DeskNow["via"]): DeskNow => ({ ...base, detail, project, via: project ? via : null });
  if (kind === "browser" && sample.title?.includes(BOARD_TITLE)) return hit(null, null);

  if (path) {
    const p = ctx.projectOfPath(path);
    if (p) return hit(p, "document");
  }
  // Browser tabs are not documents: a tab named like a file must not count.
  const named = kind === "browser" ? null : fileInTitle(sample.title, [...ctx.open, ...ctx.files.slice(0, 300)]);
  if (named?.project) return hit(named.project, "document");
  const inTitle = projectInTitle(sample.title, ctx.names);
  if (inTitle) return hit(inTitle, "title");
  if (kind === "browser" || kind === "terminal") return hit(null, null);

  const openHere = ctx.open.filter((f) => f.project && sameApp(sample.app, f.app));
  const lockProjects = new Set(openHere.map((f) => f.project));
  if (lockProjects.size === 1) return hit(openHere[0].project, "lock");
  const latest = ctx.files.find((f) => f.project && sameApp(sample.app, f.app));
  if (latest && ctx.now - Date.parse(latest.at) <= DRIVE_RECENT_MS) return hit(latest.project, "drive");
  return hit(null, null);
}

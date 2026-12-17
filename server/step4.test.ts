import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appKind, fileApp, isLockApp, lockTarget, sameApp, squash } from "./collectors/apps.ts";
import { driveRootOf, groupRecent, rootProject, scanDrive } from "./collectors/drive.ts";
import { docPath, focusedTerminalId, pathInTitle, projectInTitle, readDesk, type DeskContext } from "./collectors/desk.ts";
import { parseDesk, parseListing } from "./collectors/ghostty.ts";
import { TimeTracker, mondayOf, settleMinute } from "./timelog.ts";
import type { DeskNow, DeskSample, DriveFile, RawTerminal, Terminal } from "./types.ts";

test("apps: kind from bundle id, then name; lock screen", () => {
  assert.equal(appKind("com.mitchellh.ghostty", "Ghostty"), "terminal");
  assert.equal(appKind("com.adobe.illustrator", "Adobe Illustrator 2026"), "design");
  assert.equal(appKind("org.blenderfoundation.blender", "Blender"), "3d");
  assert.equal(appKind("org.mozilla.firefox", "Firefox"), "browser");
  assert.equal(appKind("com.unknown.affinity", "Affinity"), "design");
  assert.equal(appKind(null, "Calculator"), "other");
  assert.ok(isLockApp("com.apple.loginwindow", "loginwindow"));
  assert.ok(!isLockApp("com.apple.finder", "Finder"));
});

test("apps: file types, lock files, app names, squash", () => {
  assert.deepEqual(fileApp("Affiche A0.af"), { app: "Affinity", kind: "design" });
  assert.deepEqual(fileApp("scene.BLEND"), { app: "Blender", kind: "3d" });
  assert.equal(fileApp("server.ts"), null);
  assert.equal(fileApp("notes.md"), null);
  assert.equal(fileApp("scene.blend1"), null);
  assert.equal(lockTarget("marche-noel-A4.af~lock~"), "marche-noel-A4.af");
  assert.equal(lockTarget("~$rapport.docx"), "rapport.docx");
  assert.equal(lockTarget(".~lock.analyse.docx#"), "analyse.docx");
  assert.equal(lockTarget("photo.png"), null);
  assert.ok(sameApp("Affinity Designer 2", "Affinity"));
  assert.ok(sameApp("Adobe Illustrator 2026", "Illustrator"));
  assert.ok(!sameApp("Firefox", "Affinity"));
  assert.equal(squash("Mairie de Val-Fleuri"), "mairiedevalfleuri");
  assert.equal(squash("Prêt à Partir"), "pretapartir");
});

const fakeResolver = (manual: Record<string, string> = {}, resolved: Record<string, string> = {}) => ({
  manualFor: (p: string) => Object.entries(manual).find(([k]) => p === k || p.startsWith(k + "/"))?.[1] ?? null,
  resolve: (p: string) => resolved[p] ?? null,
});

test("drive: root -> project (manual, then same name, then notes)", () => {
  const names = ["Maison Orée", "Festival Nocturnes", "Mairie de Val-Fleuri", "Intendance"];
  const root = (folder: string) => ({ folder, path: `/W/${folder}` });
  assert.equal(rootProject(root("CLIENTS/MaisonOree"), names, fakeResolver()), "Maison Orée");
  assert.equal(rootProject(root("CLIENTS/Festival Nocturnes"), names, fakeResolver()), "Festival Nocturnes");
  // The notes search would say Intendance; the manual mapping wins.
  const r = fakeResolver({ "/W/CLIENTS/Mairie Val-Fleuri": "Mairie de Val-Fleuri" }, { "/W/CLIENTS/Mairie Val-Fleuri": "Intendance" });
  assert.equal(rootProject(root("CLIENTS/Mairie Val-Fleuri"), names, r), "Mairie de Val-Fleuri");
  assert.equal(rootProject(root("PERSO/Blender experimentation"), names, fakeResolver({}, { "/W/PERSO/Blender experimentation": "Atelier" })), "Atelier");
  assert.deepEqual(driveRootOf("/W/CLIENTS/MaisonOree/Website/logo.ai", "/W"), { folder: "CLIENTS/MaisonOree", path: "/W/CLIENTS/MaisonOree" });
  assert.equal(driveRootOf("/W/CLIENTS/ADMIN/x.pdf", "/W"), null);
  assert.equal(driveRootOf("/elsewhere/x.pdf", "/W"), null);
});

test("drive: scan keeps recent documents and locks, skips code, hidden and old files", async () => {
  const work = mkdtempSync(join(tmpdir(), "tb-drive-"));
  const now = Date.now();
  const put = (rel: string, ageMin = 1) => {
    const p = join(work, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, "");
    const t = new Date(now - ageMin * 60_000);
    utimesSync(p, t, t);
  };
  put("CLIENTS/MaisonOree/Website/logo.ai", 5);
  put("CLIENTS/MaisonOree/Website/a.png", 3);
  put("CLIENTS/MaisonOree/Website/b.png", 2);
  put("CLIENTS/MaisonOree/Website/site.ts", 1);
  put("CLIENTS/MaisonOree/node_modules/pkg/x.png", 1);
  put("CLIENTS/MaisonOree/.git/y.png", 1);
  put("CLIENTS/MaisonOree/old.psd", 10 * 24 * 60);
  put("CLIENTS/ADMIN/facture.pdf", 1);
  put("PERSO/Atelier/scene.blend", 30);
  put("PERSO/Atelier/scene.blend1", 1);
  put("PERSO/Atelier/poster.af~lock~", 4);
  const { state, index } = await scanDrive(["Maison Orée"], fakeResolver(), now, work, 3);
  assert.equal(state.ok, true);
  assert.deepEqual(index.map((f) => f.name), ["b.png", "a.png", "logo.ai", "scene.blend"]);
  const eh = state.byProject.find((p) => p.project === "Maison Orée")!;
  assert.equal(eh.files, 3);
  assert.equal(eh.last.name, "b.png");
  assert.equal(state.byProject.length, 1); // PERSO/Atelier has no project
  assert.deepEqual(state.open.map((f) => [f.name, f.app]), [["poster.af", "Affinity"]]);
  // Recent: same folder + app merged.
  assert.deepEqual(state.recent.map((f) => [f.name, f.count]), [["b.png", 2], ["logo.ai", 1], ["scene.blend", 1]]);
  const missing = await scanDrive([], fakeResolver(), now, join(work, "nope"), 3);
  assert.equal(missing.state.ok, false);
});

test("drive: groupRecent caps the list but keeps counting", () => {
  const f = (name: string, folder: string, app = "Image"): DriveFile => ({ name, app, kind: "image", at: "", project: null, folder });
  const g = groupRecent([f("1", "A"), f("2", "B"), f("3", "A"), f("4", "C")], 2);
  assert.deepEqual(g.map((x) => [x.name, x.count]), [["1", 2], ["2", 1]]);
});

const raw = (id: string, name: string, cwd = "/x"): RawTerminal => ({ id, name, cwd, tty: "", pid: 1 });

test("desk: focused terminal is cross-checked with the window title", () => {
  const raws = [raw("A", "✳ Affiche"), raw("B", "npm run dev"), raw("C", "npm run dev")];
  assert.equal(focusedTerminalId({ id: "A", name: "✳ Affiche", win: "✳ Affiche" }, raws), "A");
  // The tab class lied: the window shows another terminal, unique by title.
  assert.equal(focusedTerminalId({ id: "B", name: "npm run dev", win: "✳ Affiche" }, raws), "A");
  // Ambiguous title: unattributed.
  assert.equal(focusedTerminalId({ id: "A", name: "✳ Affiche", win: "npm run dev" }, raws), null);
  assert.equal(focusedTerminalId(null, raws), null);
});

test("desk: paths and project names in titles", () => {
  assert.equal(docPath("file:///Users/me/My%20Drive/a%C3%A9.af"), "/Users/me/My Drive/aé.af");
  assert.equal(docPath("missing value"), null);
  assert.equal(pathInTitle("Blender* [/Users/me/Drive/scene v2.blend]", "/Users/me"), "/Users/me/Drive/scene v2.blend");
  assert.equal(pathInTitle("Blender [~/x/scene.blend]", "/Users/me"), "/Users/me/x/scene.blend");
  assert.equal(pathInTitle("Inbox (3)", "/Users/me"), null);
  const names = ["Mairie de Val-Fleuri", "Vault", "OnVa Online", "Maison Orée"];
  assert.equal(projectInTitle("Pages ‹ Mairie de Val-Fleuri — WordPress", names), "Mairie de Val-Fleuri");
  assert.equal(projectInTitle("maisonoree.example", names), "Maison Orée");
  assert.equal(projectInTitle("My vault", names), null);
});

const sample = (o: Partial<DeskSample>): DeskSample => ({ app: null, bundle: null, pid: 1, idle: 2, title: null, doc: null, ax: "ok", focus: null, ...o });
const file = (name: string, app: string, project: string, agoMin: number): DriveFile => ({
  name,
  app,
  kind: "design",
  at: new Date(Date.UTC(2026, 10, 6, 12, 0) - agoMin * 60_000).toISOString(),
  project,
  folder: "CLIENTS/X",
});
const ctx = (o: Partial<DeskContext> = {}): DeskContext => ({
  raws: [],
  terminals: [],
  open: [],
  files: [],
  names: ["Mairie de Val-Fleuri", "Maison Orée"],
  projectOfPath: (p) => (p.includes("Mairie") ? "Mairie de Val-Fleuri" : null),
  home: "/Users/me",
  awaySeconds: 300,
  now: Date.UTC(2026, 10, 6, 12, 0),
  ...o,
});

test("desk: presence and lock screen", () => {
  assert.equal(readDesk(null, ctx()), null);
  const locked = readDesk(sample({ app: "loginwindow", bundle: "com.apple.loginwindow", idle: 1 }), ctx())!;
  assert.equal(locked.locked, true);
  assert.equal(locked.present, false);
  const away = readDesk(sample({ app: "Finder", bundle: "com.apple.finder", idle: 301 }), ctx())!;
  assert.equal(away.present, false);
  assert.equal(readDesk(sample({ app: "Finder", bundle: "com.apple.finder", idle: 299 }), ctx())!.present, true);
});

test("desk: Ghostty -> project of the focused terminal", () => {
  const raws = [raw("A", "✳ Affiche")];
  const terminals = [{ id: "A", title: "Affiche", project: "Mairie de Val-Fleuri" } as Terminal];
  const d = readDesk(sample({ app: "Ghostty", bundle: "com.mitchellh.ghostty", focus: { id: "A", name: "✳ Affiche", win: "✳ Affiche" } }), ctx({ raws, terminals }))!;
  assert.deepEqual([d.project, d.via, d.detail, d.kind], ["Mairie de Val-Fleuri", "terminal", "Affiche", "terminal"]);
});

test("desk: graphic app -> document, file named in title, lock, then latest Drive file", () => {
  const aff = { app: "Affinity", bundle: "com.canva.affinity" };
  const viaDoc = readDesk(sample({ ...aff, doc: "file:///Users/me/Mairie/affiche.af", title: "affiche.af" }), ctx())!;
  assert.deepEqual([viaDoc.project, viaDoc.via, viaDoc.detail], ["Mairie de Val-Fleuri", "document", "affiche.af"]);

  // Newest first, as the Drive index is.
  const files = [file("affiche-noel.af", "Affinity", "Mairie de Val-Fleuri", 10), file("logo-barber.af", "Affinity", "Maison Orée", 200)];
  const named = readDesk(sample({ ...aff, title: "logo-barber (120 %)" }), ctx({ files }))!;
  assert.deepEqual([named.project, named.via], ["Maison Orée", "document"]);

  const open = [file("affiche-noel.af", "Affinity", "Mairie de Val-Fleuri", 60)];
  const lock = readDesk(sample({ ...aff, title: "Sans titre" }), ctx({ open }))!;
  assert.deepEqual([lock.project, lock.via], ["Mairie de Val-Fleuri", "lock"]);

  const drive = readDesk(sample({ ...aff, title: "Sans titre" }), ctx({ files }))!;
  assert.deepEqual([drive.project, drive.via], ["Mairie de Val-Fleuri", "drive"]);
  const stale = readDesk(sample({ ...aff, title: "Sans titre" }), ctx({ files: [file("x.af", "Affinity", "Maison Orée", 45)] }))!;
  assert.equal(stale.project, null);
});

test("desk: browsers show no title, but a project name in it counts", () => {
  const ff = { app: "Firefox", bundle: "org.mozilla.firefox" };
  const d = readDesk(sample({ ...ff, title: "Accueil – Mairie de Val-Fleuri" }), ctx())!;
  assert.deepEqual([d.project, d.via, d.detail], ["Mairie de Val-Fleuri", "title", null]);
  // The board's own tab is not Terminal Board work; a tab named like a Drive file is not a document.
  assert.equal(readDesk(sample({ ...ff, title: "Terminal Board — Mozilla Firefox" }), ctx({ names: ["Terminal Board"] }))!.project, null);
  const files = [file("affiche-noel.af", "Affinity", "Mairie de Val-Fleuri", 1)];
  assert.equal(readDesk(sample({ ...ff, title: "affiche-noel — Google Images" }), ctx({ files }))!.project, null);
  // Titles of non-work apps are never shown.
  assert.equal(readDesk(sample({ app: "Mail", bundle: "com.apple.mail", title: "Re: devis" }), ctx())!.detail, null);
  // No lock / Drive guess for a browser.
  const open = [file("affiche-noel.af", "Firefox", "Mairie de Val-Fleuri", 1)];
  assert.equal(readDesk(sample({ ...ff, title: "Inbox" }), ctx({ open }))!.project, null);
});

test("ghostty loop: desk part parsed apart, listing unchanged", () => {
  const line = {
    running: true,
    terminals: [{ id: "A", name: "x", cwd: "/a/", tty: "/dev/ttys001", pid: 3 }],
    desk: { app: "Ghostty", bundle: "com.mitchellh.ghostty", pid: 9, idle: 4, ax: "unknown", focus: { id: "A", name: "x", win: "x" } },
  };
  assert.equal(parseListing(JSON.stringify(line)).terminals[0].cwd, "/a");
  const d = parseDesk(line)!;
  assert.deepEqual([d.app, d.idle, d.ax, d.focus?.id, d.title], ["Ghostty", 4, "unknown", "A", null]);
  assert.equal(parseDesk({ running: false, terminals: [] }), null);
  assert.equal(parseDesk({ desk: { error: "x" } }), null);
  assert.throws(() => parseListing({ error: "boom", desk: line.desk }));
});

const now = (h: number, m: number, s = 0, day = 6) => new Date(2026, 10, day, h, m, s);

test("time: files written before 10/11 (kind none) still add up, per kind", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-time-"));
  writeFileSync(join(dir, "2026-11-05.json"), JSON.stringify({ v: 2, day: "2026-11-05", minutes: { "": { none: 30 }, A: { browser: 5 } } }));
  writeFileSync(join(dir, "2026-11-06.json"), JSON.stringify({ v: 2, day: "2026-11-06", minutes: { "": { browser: 10, other: 4 } } }));
  const t = new TimeTracker(dir);
  t.load(now(10, 0));
  const w = t.week(now(10, 0), () => null);
  assert.equal(w.none, 44);
  assert.equal(w.noneToday, 14);
  assert.deepEqual(w.noneByKind, [{ kind: "none", minutes: 30 }, { kind: "browser", minutes: 10 }, { kind: "other", minutes: 4 }]);
});
const desk = (project: string | null, present = true): DeskNow => ({
  present,
  locked: false,
  app: "X",
  kind: "design",
  detail: null,
  project,
  via: project ? "document" : null,
  windowTitles: "ok",
});

test("time: a minute goes to the project that held it, only when present", () => {
  assert.equal(settleMinute({ present: 10, projects: new Map() }), null);
  assert.deepEqual(settleMinute({ present: 60, projects: new Map() }), { project: "", kind: "other", app: null });
  assert.deepEqual(settleMinute({ present: 60, projects: new Map([["A", { s: 15, kind: "design" }]]) }), { project: "", kind: "other", app: null });
  assert.deepEqual(
    settleMinute({ present: 60, projects: new Map([["A", { s: 25, kind: "design" }], ["B", { s: 35, kind: "terminal" }]]) }),
    { project: "B", kind: "terminal", app: null },
  );
  // Without a project: the app that held most of the time without a project.
  const off = new Map([["Mail", { s: 20, kind: "other" as const }], ["Firefox", { s: 25, kind: "browser" as const }], ["", { s: 5, kind: "other" as const }]]);
  assert.deepEqual(settleMinute({ present: 60, projects: new Map([["A", { s: 15, kind: "design" }]]), off }), { project: "", kind: "browser", app: "Firefox" });
  assert.deepEqual(settleMinute({ present: 60, projects: new Map(), off: new Map([["", { s: 40, kind: "other" }]]) }), { project: "", kind: "other", app: null });
});

test("time: samples -> minutes on disk -> week totals", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-time-"));
  const t = new TimeTracker(dir);
  t.load(now(10, 0));
  // 10:00 – 10:02: two minutes on A (2 s steps), 10:02: away.
  for (let s = 0; s < 120; s += 2) t.sample(desk("A"), new Date(now(10, 0).getTime() + s * 1000));
  for (let s = 120; s < 180; s += 2) t.sample(desk("A", false), new Date(now(10, 0).getTime() + s * 1000));
  // 10:03: present, no project.
  for (let s = 180; s < 240; s += 2) t.sample(desk(null), new Date(now(10, 0).getTime() + s * 1000));
  t.sample(desk(null), now(10, 4, 1));
  const w = t.week(now(10, 5), (p) => (p === "A" ? "client" : null));
  assert.equal(w.start, "2026-11-02");
  assert.deepEqual(w.byProject, [{ project: "A", nature: "client", minutes: 2, today: 2 }]);
  assert.deepEqual([w.total, w.clients, w.perso, w.none], [3, 2, 0, 1]);
  const saved = JSON.parse(readFileSync(join(dir, "2026-11-06.json"), "utf8"));
  assert.deepEqual(saved.minutes, { A: { design: 2 }, "": { design: 1 } });
  assert.equal(JSON.stringify(saved).includes("detail"), false);
  // App names stay in memory: never in the file.
  assert.equal(JSON.stringify(saved).includes('"X"'), false);
  assert.deepEqual(w.noneByKind, [{ kind: "design", minutes: 1 }]);
  assert.equal(w.noneToday, 1);
  assert.deepEqual(w.noneApps?.apps, [{ name: "X", kind: "design", minutes: 1 }]);

  // A fresh tracker reads the week back; a long gap (sleep) is capped, not counted.
  const t2 = new TimeTracker(dir);
  t2.load(now(18, 0));
  t2.sample(desk("A"), now(18, 0, 0));
  t2.sample(desk("A"), now(18, 0, 50));
  t2.sample(desk("A"), now(18, 1, 1));
  const w2 = t2.week(now(18, 2), () => null);
  assert.equal(w2.byProject[0].minutes, 2); // 5 s counted: not a minute
  // Read back: the kinds are on disk, the app names are gone with the old tracker.
  assert.deepEqual([w2.noneToday, w2.noneApps], [1, null]);
});

test("time: weeks start on Monday", () => {
  assert.equal(mondayOf(new Date(2026, 10, 8, 23, 0)).getDate(), 2); // Sunday 08/11 -> Monday 02/11
  assert.equal(mondayOf(new Date(2026, 10, 9, 0, 30)).getDate(), 9); // Monday 09/11
  const dir = mkdtempSync(join(tmpdir(), "tb-time-"));
  writeFileSync(join(dir, "2026-11-08.json"), JSON.stringify({ v: 1, day: "2026-11-08", minutes: { A: { design: 30 } } }));
  writeFileSync(join(dir, "2026-11-09.json"), JSON.stringify({ v: 1, day: "2026-11-09", minutes: { B: { terminal: 10 } } }));
  const t = new TimeTracker(dir);
  t.load(new Date(2026, 10, 9, 12, 0));
  assert.deepEqual(t.week(new Date(2026, 10, 9, 12, 0), () => null).byProject.map((p) => p.project), ["B"]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptySwitchDay, readSwitchDay, stepSwitch } from "./switches.ts";
import { TimeTracker, daysBetween } from "./timelog.ts";
import { IntentTracker, timeUp } from "./intent.ts";
import { wipState } from "./wip.ts";
import type { DeskNow, IntentSummary, ProjectCard } from "./types.ts";

const OPTS = { minRun: 2, pauseMinutes: 30 };
const key = (h: number, m: number, day = "2026-11-06") => `${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

/** Feeds one minute per entry from `h:m` on; null = absent (skipped). */
function feed(d = emptySwitchDay(), from: [number, number], projects: (string | null)[]) {
  const [h, m] = from;
  projects.forEach((p, i) => {
    if (p === null) return;
    const t = h * 60 + m + i;
    stepSwitch(d, key(Math.floor(t / 60), t % 60), p, OPTS);
  });
  return d;
}

test("switches: a glance does not count, two minutes in a row do", () => {
  const d = feed(undefined, [9, 0], ["A", "A", "A", "B", "A", "A", "B", "B", "B"]);
  assert.equal(d.switches, 1);
  assert.equal(d.byHour[9], 1);
  assert.deepEqual(d.run, { project: "B", minutes: 3 });
  assert.deepEqual(d.longest, { project: "A", minutes: 5 });
});

test("switches: minutes without a project are neutral, a pause starts a new block", () => {
  const d = feed(undefined, [10, 0], ["A", "", "", "A", "", "B", "", "B"]);
  assert.equal(d.switches, 1, "neutral minutes between two B minutes keep the candidate");
  const p = feed(emptySwitchDay(), [11, 0], ["A", "A"]);
  feed(p, [11, 40], ["B", "B", "B"]); // 38 min without any present minute: a pause
  assert.equal(p.switches, 0);
  assert.deepEqual(p.run, { project: "B", minutes: 3 });
});

test("switches: the hour is the one where the new block started", () => {
  const d = feed(undefined, [9, 58], ["A", "B", "B"]);
  assert.equal(d.byHour[9], 1);
  assert.equal(d.byHour[10], 0);
});

test("switches: malformed day files start empty", () => {
  assert.deepEqual(readSwitchDay(null), emptySwitchDay());
  assert.deepEqual(readSwitchDay({ switches: "x", byHour: [1, 2] }), emptySwitchDay());
  const back = readSwitchDay(JSON.parse(JSON.stringify(feed(undefined, [9, 0], ["A", "B"]))));
  assert.deepEqual(back.candidate, { project: "B", minutes: 1, start: key(9, 1) });
});

const desk = (project: string | null, present = true): DeskNow => ({
  present,
  locked: false,
  app: "Figma",
  kind: "design",
  detail: null,
  project,
  via: project ? "document" : null,
  windowTitles: "ok",
});
const at = (h: number, m: number, s = 0, d = 6) => new Date(2026, 10, d, h, m, s);
/** One sample every 2 s on `project` for `minutes` minutes from h:m. */
function run(t: TimeTracker, from: [number, number], minutes: number, project: string | null, day = 6) {
  const start = at(from[0], from[1], 0, day).getTime();
  for (let s = 0; s < minutes * 60; s += 2) t.sample(desk(project), new Date(start + s * 1000));
}

test("time v2: switches on disk, v1 files still read, restart does not count a switch", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-time6-"));
  writeFileSync(join(dir, "2026-11-05.json"), JSON.stringify({ v: 1, day: "2026-11-05", minutes: { A: { design: 30 } } }));
  const t = new TimeTracker(dir);
  t.load(at(9, 0));
  run(t, [9, 0], 3, "A");
  run(t, [9, 3], 3, "B");
  t.sample(desk("B"), at(9, 6, 1));
  const saved = JSON.parse(readFileSync(join(dir, "2026-11-06.json"), "utf8"));
  assert.equal(saved.v, 2);
  assert.equal(saved.switches.switches, 1);
  assert.equal(JSON.stringify(saved).includes("Figma"), false);

  const t2 = new TimeTracker(dir);
  t2.load(at(9, 10));
  run(t2, [9, 10], 3, "B");
  t2.sample(desk("B"), at(9, 13, 1));
  const s = t2.switchStats(at(9, 14));
  assert.equal(s.today.switches, 1);
  assert.deepEqual(s.today.current, { project: "B", minutes: 6 });
  assert.deepEqual(s.week.map((w) => [w.day, w.switches]), [
    ["2026-11-02", 0],
    ["2026-11-03", 0],
    ["2026-11-04", 0],
    ["2026-11-05", 0],
    ["2026-11-06", 1],
  ]);
  assert.equal(t2.lastActive().get("A"), "2026-11-06");
  assert.equal(t2.firstDay(), "2026-11-05");
});

test("time: the 14-day cache survives the week view on a Monday", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-time6-"));
  writeFileSync(join(dir, "2026-11-04.json"), JSON.stringify({ v: 1, day: "2026-11-04", minutes: { Old: { design: 5 } } }));
  const t = new TimeTracker(dir);
  const monday = new Date(2026, 10, 9, 10, 0);
  t.load(monday);
  assert.deepEqual(t.week(monday, () => null).byProject, []);
  assert.equal(t.lastActive().get("Old"), "2026-11-04", "still known after week()");
  assert.equal(daysBetween("2026-11-04", "2026-11-09"), 5);
});

test("intent: on, elsewhere, neutral; drift after N minutes elsewhere, off when back", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-intent-"));
  const file = join(dir, "intent.json");
  const done: IntentSummary[] = [];
  const it = new IntentTracker(file, (s) => done.push(s), { driftMinutes: 3, pauseMinutes: 30, durations: [25, 50] });
  assert.equal(it.validMinutes(25), true);
  assert.equal(it.validMinutes(30), false);
  assert.equal(it.validMinutes(null), true);
  it.start("A", 25, at(9, 0, 10));
  it.minute({ key: key(9, 0), project: "A" }); // ends after the start: counted
  it.minute({ key: key(9, 1), project: "" });
  it.minute({ key: key(9, 2), project: "B" });
  it.minute({ key: key(9, 3), project: "" });
  it.minute({ key: key(9, 4), project: "C" });
  assert.equal(it.state(at(9, 5), new Set(), []).current?.drift, null);
  it.minute({ key: key(9, 5), project: "B" });
  const s = it.state(at(9, 6), new Set(["A"]), []);
  assert.deepEqual([s.current?.on, s.current?.off, s.current?.none, s.current?.inFocus], [1, 3, 2, true]);
  assert.equal(s.current?.drift?.project, "B");
  assert.equal(s.current?.drift?.minutes, 3);
  const onDisk = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(onDisk).sort(), ["drifts", "endsAt", "none", "off", "offRun", "on", "planned", "project", "startedAt", "v"].sort());

  // Back on the project (live reading): no drift at once.
  it.check(at(9, 6, 20), desk("A"));
  assert.equal(it.state(at(9, 7), new Set(), []).current?.drift, null);

  // A fresh tracker reads the block back, then ends it when time is up.
  const it2 = new IntentTracker(file, (x) => done.push(x), { driftMinutes: 3, pauseMinutes: 30, durations: [25] });
  it2.load(at(9, 10));
  assert.equal(it2.state(at(9, 10), new Set(), []).current?.on, 1);
  it2.check(at(9, 26), null);
  assert.equal(it2.state(at(9, 26), new Set(), done).current, null);
  assert.equal(done.length, 1);
  assert.equal(done[0].end, new Date(at(9, 25, 10)).toISOString());
  assert.deepEqual([done[0].on, done[0].off, done[0].none, done[0].planned], [1, 3, 2, 25]);
  assert.equal(it2.state(at(9, 26), new Set(), done).today.blocks, 1);
  assert.equal(it2.state(at(9, 26), new Set(), done).last?.timeUp, true, "ran out: time up");
  assert.equal(existsSync(file), false);
});

test("intent: 'until the evening' ends when the day changes; stop records the block", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-intent-"));
  const done: IntentSummary[] = [];
  const it = new IntentTracker(join(dir, "i.json"), (s) => done.push(s));
  it.start("A", null, at(18, 0));
  it.check(at(23, 0), null);
  assert.ok(it.state(at(23, 0), new Set(), []).current);
  it.check(at(0, 5, 0, 7), null);
  assert.equal(done.length, 1);
  it.start("B", 50, at(9, 0, 0, 7));
  it.start("C", 50, at(9, 10, 0, 7)); // a new block ends the previous one
  assert.deepEqual(done.map((d) => d.project), ["A", "B"]);
  assert.deepEqual(done.map(timeUp), [false, false], "until the evening, replaced by a new block: not time up");
  it.stop(at(9, 20, 0, 7));
  assert.equal(timeUp(done[2]), false, "stopped by the user: not time up");
});

const card = (name: string, column: ProjectCard["column"], lastTouched: string | null = null): ProjectCard => ({
  name,
  nature: "perso",
  statut: null,
  column,
  focus: column === "focus",
  nextAction: null,
  waitingFor: null,
  deadline: null,
  lastTouched,
  step: null,
  tracked: true,
  entryRev: null,
  etatRev: null,
  tasks: null,
  journal: false,
});

test("wip: Focus count and dormant projects, never on missing history", () => {
  const cards = [card("A", "focus", "2026-11-06"), card("B", "focus", "2026-10-30"), card("C", "focus"), card("D", "active")];
  const act = (p: string) => (p === "B" ? ["2026-11-02", null] : []);
  const w = wipState(cards, act, "2026-11-06", "2026-11-06", 3, 5);
  assert.equal(w.count, 3);
  assert.deepEqual(w.dormant, []);
  const later = wipState(cards, act, "2026-11-12", "2026-11-06", 3, 5);
  assert.deepEqual(later.dormant, [
    { project: "A", days: 6, lastDay: "2026-11-06" },
    { project: "B", days: 10, lastDay: "2026-11-02" },
    { project: "C", days: null, lastDay: null },
  ]);
});

test("graphic apps: only apps used in front while present, in the last 30 min", async () => {
  const { RecentApps } = await import("./collectors/desk.ts");
  const r = new RecentApps(30 * 60_000);
  const t0 = at(10, 0).getTime();
  r.note({ ...desk("A"), app: "Affinity", kind: "design" }, t0);
  r.note({ ...desk(null), app: "Blender", kind: "3d", present: false }, t0); // away: not counted
  r.note({ ...desk(null), app: "Firefox", kind: "browser" }, t0 + 60_000); // not graphic
  r.note({ ...desk(null), app: "Blender", kind: "3d" }, t0 + 120_000);
  const front = { ...desk(null), app: "Blender", kind: "3d" as const };
  assert.deepEqual(r.list(front, t0 + 180_000).apps.map((a) => [a.name, a.front]), [["Blender", true], ["Affinity", false]]);
  r.note(null, t0 + 31 * 60_000);
  assert.deepEqual(r.list(null, t0 + 31 * 60_000).apps.map((a) => a.name), ["Blender"]);
});

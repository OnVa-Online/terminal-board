import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TimeTracker, dayOf } from "./timelog.ts";
import { IntentTracker, awayMinutesOf } from "./intent.ts";
import { dayBars } from "../web/src/bilan.ts";
import type { BilanState, IntentSummary } from "./types.ts";

// Step 11b (30/11): blocks « hors Mac » and time away from the Mac declared after the fact.

const OPTS = { driftMinutes: 3, pauseMinutes: 30, durations: [25, 50], awayMaxMinutes: 240 };
const at = (h: number, m: number) => new Date(2026, 10, 30, h, m);
const key = (h: number, m: number) => `2026-11-30T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

test("awayMinutesOf: the length of the block minus the minutes measured at the Mac, never below 0", () => {
  const s = { start: at(9, 0).toISOString(), end: at(9, 50).toISOString(), on: 5, off: 10, none: 3 };
  assert.equal(awayMinutesOf(s), 32);
  assert.equal(awayMinutesOf({ ...s, on: 40, off: 20 }), 0);
});

test("away block: no drift, measured minutes kept, away minutes in the summary", () => {
  const file = join(mkdtempSync(join(tmpdir(), "tb-11b-")), "intent.json");
  const done: IntentSummary[] = [];
  const it = new IntentTracker(file, (s) => done.push(s), OPTS);
  it.start("Mairie", 50, at(9, 0), true);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).away, true, "kept on disk");
  // Ten minutes at the Mac on another project: counted as « ailleurs », but no drift.
  for (let i = 0; i < 10; i++) it.minute({ key: key(9, 10 + i), project: "Autre" });
  it.minute({ key: key(9, 30), project: "Mairie" });
  const st = it.state(at(9, 31), new Set(), []);
  assert.equal(st.current?.away, true);
  assert.equal(st.current?.drift, null);
  assert.equal(st.current?.off, 10);
  // Read back from disk (board restarted), then the timer ends it.
  const it2 = new IntentTracker(file, (s) => done.push(s), OPTS);
  it2.load(at(9, 55));
  assert.equal(done.length, 1);
  assert.equal(done[0].away, true);
  assert.equal(done[0].awayMinutes, 50 - 11);
  assert.equal(done[0].end, at(9, 50).toISOString());
});

test("away block without a length: stops by itself after awayMaxMinutes; a normal block is unchanged", () => {
  const file = join(mkdtempSync(join(tmpdir(), "tb-11b-")), "intent.json");
  const done: IntentSummary[] = [];
  const it = new IntentTracker(file, (s) => done.push(s), OPTS);
  it.start("Mairie", null, at(8, 0), true);
  assert.equal(it.state(at(8, 1), new Set(), []).current?.endsAt, at(12, 0).toISOString());
  it.check(at(12, 5), null);
  assert.equal(done[0].awayMinutes, 240);
  it.start("Mairie", null, at(13, 0));
  assert.equal(it.state(at(13, 1), new Set(), []).current?.endsAt, null, "until the evening");
  it.stop(at(13, 20));
  assert.equal(done[1].away, undefined);
  assert.equal(done[1].awayMinutes, undefined);
});

test("TimeTracker.addAway: kind « away » of the day file, cache bounds, counted in the periods", () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-11b-time-"));
  const t = new TimeTracker(dir, { cacheDays: 14 });
  const now = at(18, 0);
  t.load(now);
  assert.equal(t.addAway("Mairie", 45, dayOf(now), now), true);
  assert.equal(t.addAway("Mairie", 15, dayOf(now), now), true);
  const yesterday = new Date(2026, 10, 29);
  assert.equal(t.addAway("Mairie", 30, dayOf(yesterday), now), true);
  assert.equal(t.addAway("Mairie", 30, "2026-12-01", now), false, "future");
  assert.equal(t.addAway("Mairie", 30, "2026-10-01", now), false, "out of the cache");
  assert.equal(t.addAway("Mairie", 0, dayOf(now), now), false);
  assert.equal(t.addAway("", 10, dayOf(now), now), false, "never « hors projet »");
  const raw = JSON.parse(readFileSync(join(dir, "2026-11-30.json"), "utf8"));
  assert.deepEqual(raw.minutes.Mairie, { away: 60 });
  const p = t.periods(now).byProject.find((r) => r.project === "Mairie")!;
  assert.equal(p.periods.day, 60);
  assert.equal(p.periods.week, 60, "30/11/2026 is a Monday: Sunday 29/11 is the week before");
  assert.equal(p.periods.month, 90);
  assert.equal(p.away, 60);
});

test("dayBars: away minutes shown and counted in the block", () => {
  const b = {
    time: { since: "2026-11-30", totals: { day: 80, week: 80, month: 80, total: 80 }, byProject: [{ project: "Mairie", periods: { day: 80, week: 80, month: 80, total: 80 }, away: 50 }] },
    blocks: [{ project: "Mairie", start: "", end: "", planned: 50, on: 0, off: 0, none: 0, away: true, awayMinutes: 50 }],
  } as unknown as BilanState;
  assert.deepEqual(dayBars(b, null), [{ project: "Mairie", minutes: 80, inBlock: 50, away: 50 }]);
});

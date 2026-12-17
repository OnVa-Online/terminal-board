import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bucketCost, costOf, loadPrices, UsageScanner, type Prices, type Request, type UsageBucket } from "./collectors/usage.ts";
import { UsageBook, usagePeriods, usageSummary } from "./usagebook.ts";
import { doneLine, readDoneToday } from "./collectors/done.ts";
import { TimeTracker, dayOf } from "./timelog.ts";
import { IntentTracker } from "./intent.ts";
import { followUps } from "./wip.ts";
import { focusMoves, naturalColumn, projectRows, driftCount, periodTitle } from "../web/src/bilan.ts";
import { emptyBilan } from "./state.ts";
import type { IntentSummary, ProjectCard } from "./types.ts";

const prices: Prices = {
  checked: "2026-11-08",
  webSearchPer1k: 10,
  eurPerUsd: 0.9,
  rateDate: "2026-11-13",
  models: {
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, fast: 2 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2, long: { above: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } },
  },
};
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const bucket = (b: Partial<UsageBucket>): UsageBucket => ({
  agent: "claude",
  project: "A",
  model: "claude-opus-5-5",
  long: false,
  fast: false,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  output: 0,
  webSearches: 0,
  requests: 1,
  ...b,
});
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `tb-9c-${name}-`));

test("step 9c: a bucket costs what its requests cost (long context, fast mode, web search)", () => {
  const reqs: Request[] = [
    { model: "claude-haiku-5-5", input: 200_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 1000, prompt: 200_000, fast: false, webSearches: 0 },
    { model: "claude-haiku-5-5", input: 150_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 500, prompt: 150_000, fast: false, webSearches: 0 },
  ];
  const long = bucket({ model: "claude-haiku-5-5", long: true, input: 350_000, output: 1500, requests: 2 });
  close(bucketCost(long, prices).cost, costOf(reqs[0], prices)! + costOf(reqs[1], prices)!);
  const fast = bucket({ fast: true, input: 1000, cacheWrite1h: 1000, output: 100, webSearches: 3 });
  close(bucketCost(fast, prices).cost, ((1000 * 4 + 1000 * 8 + 100 * 20) / 1e6) * 2 + 0.03);
  assert.deepEqual(bucketCost(bucket({ model: "mystery", output: 50 }), prices), { tokens: 50, cost: 0, unpriced: 50 });
});

test("step 9c: the euro rate is read from the price table, absent when not a positive number", () => {
  const dir = tmp("prices");
  writeFileSync(join(dir, "a.json"), JSON.stringify({ checked: "x", models: {}, eurPerUsd: 0.907, rateDate: "2026-11-13" }));
  writeFileSync(join(dir, "b.json"), JSON.stringify({ checked: "x", models: {}, eurPerUsd: "0.9", rateDate: "2026-11-13" }));
  assert.equal(loadPrices(join(dir, "a.json")).eurPerUsd, 0.907);
  assert.equal(loadPrices(join(dir, "a.json")).rateDate, "2026-11-13");
  assert.equal(loadPrices(join(dir, "b.json")).eurPerUsd, null);
  assert.equal(loadPrices(join(dir, "b.json")).rateDate, null);
});

test("step 9c: periods, one source per day: a day file for a finished day, the live scan otherwise", () => {
  const now = new Date("2026-11-18T10:00:00"); // a Wednesday
  const dir = tmp("book");
  const book = new UsageBook(prices, dir);
  // A day file of the previous month, and a stale copy of the same day in the live scan.
  writeFileSync(join(dir, "2026-10-30.json"), JSON.stringify({ v: 1, day: "2026-10-30", rows: [bucket({ output: 1000 })] }));
  book.load();
  const live = new Map([
    ["2026-10-30", [bucket({ output: 1 })]],
    ["2026-11-16", [bucket({ agent: "codex", project: null, model: "mystery", output: 300 })]],
    ["2026-11-18", [bucket({ output: 10 })]],
    ["2026-11-19", [bucket({ output: 99 })]],
  ]);
  const days = book.merged(live, now);
  assert.equal(days.get("2026-10-30")![0].output, 1000);
  assert.equal(days.has("2026-11-19"), false);
  const p = usagePeriods(days, now, prices, "idle");
  assert.equal(p.totals.day.all.tokens, 10);
  assert.equal(p.totals.week.all.tokens, 310);
  assert.equal(p.totals.month.all.tokens, 310);
  assert.equal(p.totals.total.all.tokens, 1310);
  assert.equal(p.totals.week.codex.unpriced, 300);
  assert.deepEqual(p.since, { claude: "2026-10-30", codex: "2026-11-16", antigravity: null, vibe: null });
  assert.deepEqual(p.unpriced, ["mystery"]);
  assert.deepEqual(p.byProject.map((r) => r.project), ["A", null]);
  // The header of step 7 reads the same buckets.
  const s = usageSummary(days, now, prices, () => "client", { error: null, scannedAt: now.toISOString() });
  assert.equal(s.week.tokens, p.totals.week.all.tokens);
  assert.equal(s.today.tokens, p.totals.day.all.tokens);
});

/** A Claude transcript line with usage. */
const claudeLine = (id: string, at: string | null, output: number) =>
  JSON.stringify({ type: "assistant", ...(at ? { timestamp: at } : {}), cwd: "/p/a", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: output } } }) + "\n";

test("step 9c: the history writes every missing finished day once (empty days too), never today, never again", async () => {
  const root = tmp("hist");
  const claude = join(root, "claude", "-p-a");
  const codex = join(root, "codex");
  mkdirSync(claude, { recursive: true });
  mkdirSync(codex, { recursive: true });
  const now = new Date();
  const ago = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12);
  const old = join(claude, "s-old.jsonl");
  // 20 and 18 days ago (outside the live scan), and one line without a time: dated by the file.
  writeFileSync(old, claudeLine("m1", ago(20).toISOString(), 100) + claudeLine("m2", ago(18).toISOString(), 50) + claudeLine("m3", null, 7));
  utimesSync(old, ago(18), ago(18));
  writeFileSync(join(claude, "s-new.jsonl"), claudeLine("m4", now.toISOString(), 5));
  const dirs = { claude: join(root, "claude"), codex };
  const usageDir = join(root, "usage");
  const book = new UsageBook(prices, usageDir, dirs);
  const live = new UsageScanner(prices, dirs);
  await live.refresh(now, true);
  const projectOf = () => "A";
  // No day file yet: nothing is written from the live scan before the history ran.
  assert.equal(await book.readHistory(projectOf), true);
  const files = readdirSync(usageDir).sort();
  assert.equal(files[0], `${dayOf(ago(20))}.json`);
  assert.equal(files.at(-1), `${dayOf(ago(1))}.json`);
  assert.equal(files.length, 20);
  assert.equal(files.includes(`${dayOf(now)}.json`), false);
  const day18 = JSON.parse(readFileSync(join(usageDir, `${dayOf(ago(18))}.json`), "utf8"));
  assert.equal(day18.rows[0].output, 57, "the undated line goes to the day of the file");
  assert.deepEqual(Object.keys(day18.rows[0]).sort(), ["agent", "cacheRead", "cacheWrite", "cacheWrite1h", "fast", "input", "long", "model", "output", "project", "requests", "webSearches"]);
  assert.equal(JSON.parse(readFileSync(join(usageDir, `${dayOf(ago(10))}.json`), "utf8")).rows.length, 0);
  // Transcripts deleted (Claude Code, 30 days): the day files stay as they were.
  writeFileSync(old, "");
  const again = new UsageBook(prices, usageDir, dirs);
  again.load();
  await again.readHistory(projectOf);
  assert.equal(JSON.parse(readFileSync(join(usageDir, `${dayOf(ago(18))}.json`), "utf8")).rows[0].output, 57);
  const days = again.merged(live.days(projectOf), now);
  assert.equal(usagePeriods(days, now, prices, "idle").totals.total.all.tokens, 157 + 5);
});

test("step 9c: yesterday is written from the live scan, after a complete scan only", async () => {
  const root = tmp("live");
  const claude = join(root, "claude", "-p-a");
  mkdirSync(claude, { recursive: true });
  const now = new Date();
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 15);
  writeFileSync(join(claude, "s.jsonl"), claudeLine("a", y.toISOString(), 40) + claudeLine("b", now.toISOString(), 2));
  const dirs = { claude: join(root, "claude"), codex: join(root, "codex") };
  const usageDir = join(root, "usage");
  mkdirSync(usageDir);
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2);
  writeFileSync(join(usageDir, `${dayOf(before)}.json`), JSON.stringify({ v: 1, day: dayOf(before), rows: [] }));
  const book = new UsageBook(prices, usageDir, dirs);
  book.load();
  const live = new UsageScanner(prices, dirs);
  await live.refresh(now, true);
  book.update(now, live, live.days(() => "A"), () => "A");
  assert.equal(book.history, "idle", "no older day missing: no history read");
  const file = JSON.parse(readFileSync(join(usageDir, `${dayOf(y)}.json`), "utf8"));
  assert.equal(file.rows[0].output, 40);
  assert.equal(readdirSync(usageDir).includes(`${dayOf(now)}.json`), false);
});

test("step 9c: time over the month and everything reads the older day files, one source per day", () => {
  const dir = tmp("time");
  const now = new Date("2026-11-18T10:00:00");
  const file = (day: string, minutes: Record<string, Record<string, number>>) => writeFileSync(join(dir, `${day}.json`), JSON.stringify({ v: 2, day, minutes }));
  file("2026-10-20", { A: { code: 30 }, "": { other: 5 } }); // out of a 3-day cache
  file("2026-11-02", { A: { code: 10 } });
  file("2026-11-16", { B: { design: 20 } });
  file("2026-11-18", { A: { code: 7 } });
  const t = new TimeTracker(dir, { cacheDays: 3 });
  t.load(now);
  const p = t.periods(now);
  assert.equal(p.since, "2026-10-20");
  assert.deepEqual(p.totals, { day: 7, week: 27, month: 37, total: 72 });
  assert.deepEqual(p.byProject.find((x) => x.project === "A")!.periods, { day: 7, week: 7, month: 17, total: 47 });
  assert.equal(p.byProject.find((x) => x.project === "")!.periods.total, 5);
});

test("step 9c: « Fait aujourd'hui » keeps today's done lines and their author", () => {
  const day = "2026-11-15";
  assert.deepEqual(doneLine("- 2026-11-15 — fait : tester 8b (sur le téléphone) (board)", day), { text: "tester 8b (sur le téléphone)", by: "board" });
  assert.deepEqual(doneLine("- 2026-11-15 — fait : migrer les notes (claude-code)", day), { text: "migrer les notes", by: "claude-code" });
  assert.deepEqual(doneLine("- 2026-11-15 — fait : rien à signaler (Mairie)", day), { text: "rien à signaler (Mairie)", by: null });
  assert.equal(doneLine("- 2026-11-14 — fait : hier (board)", day), null);
  assert.equal(doneLine("- 2026-11-15 — plan de l'étape 9 complété (claude-code)", day), null);
  assert.equal(doneLine("  - 2026-11-15 — fait : indenté", day), null);
  const dir = tmp("done");
  writeFileSync(join(dir, "Journal A.md"), "# Journal A\n\n- 2026-11-15 — fait : un (board)\n### titre\n- 2026-11-15 — fait : deux (codex)\n");
  const files = new Map([
    ["A", { entry: null, etat: null, journal: join(dir, "Journal A.md") }],
    ["B", { entry: null, etat: null, journal: null }],
    ["C", { entry: null, etat: null, journal: join(dir, "absent.md") }],
  ]);
  assert.deepEqual(readDoneToday(files, day), [
    { project: "A", text: "un", by: "board" },
    { project: "A", text: "deux", by: "codex" },
  ]);
});

const card = (name: string, c: Partial<ProjectCard> = {}): ProjectCard => ({
  name,
  nature: "perso",
  statut: null,
  column: "active",
  focus: false,
  nextAction: null,
  waitingFor: null,
  deadline: null,
  lastTouched: null,
  step: null,
  tracked: true,
  entryRev: "e",
  etatRev: "s",
  tasks: null,
  journal: true,
  ...c,
});

test("step 9c: « Garder ces Focus » removes first, back to the column of the statut, and adds only tracked open projects", () => {
  const cards = [
    card("A", { column: "focus", focus: true, statut: "attente" }),
    card("B", { column: "focus", focus: true, statut: "labo" }),
    card("C", { column: "focus", focus: true }),
    card("D"),
    card("E", { tracked: false }),
    card("F", { column: "closed", statut: "clos" }),
  ];
  assert.equal(naturalColumn(cards[0]), "waiting");
  assert.equal(naturalColumn(card("P", { statut: "Pause" })), "paused");
  const moves = focusMoves(cards, new Set(["C", "D", "E", "F"]));
  assert.deepEqual(moves.map((m) => [m.card.name, m.to]), [
    ["A", "waiting"],
    ["B", "active"],
    ["D", "focus"],
  ]);
  assert.deepEqual(focusMoves(cards, new Set(["A", "B", "C"])), []);
});

test("step 9c: « À relancer » lists waiting projects without activity for N days", () => {
  const cards = [
    card("Old", { column: "waiting", lastTouched: "2026-11-01" }),
    card("Recent", { column: "waiting", lastTouched: "2026-11-01" }),
    card("Focus with attente_de", { column: "focus", waitingFor: "Paul", lastTouched: "2026-11-10" }),
    card("Never", { column: "waiting" }),
    card("Paused", { column: "paused", waitingFor: "x" }),
    card("Active", { lastTouched: "2026-10-01" }),
  ];
  const activity = (p: string) => (p === "Recent" ? ["2026-11-14"] : []);
  const out = followUps(cards, activity, "2026-11-15", 5);
  assert.deepEqual(out.map((f) => [f.project, f.days]), [
    ["Never", null],
    ["Old", 14],
    ["Focus with attente_de", 5],
  ]);
});

test("step 9c: per-project rows join time and tokens, « hors projet » last", () => {
  const b = emptyBilan();
  const z = { tokens: 0, cost: 0, unpriced: 0 };
  const c = (tokens: number, cost: number) => ({ all: { tokens, cost, unpriced: 0 }, claude: { tokens, cost, unpriced: 0 }, codex: z, antigravity: z, vibe: z });
  const per = (x: ReturnType<typeof c>) => ({ day: c(0, 0), week: x, month: x, total: x });
  b.time.byProject = [
    { project: "", periods: { day: 1, week: 50, month: 50, total: 50 } },
    { project: "Cheap", periods: { day: 0, week: 90, month: 90, total: 90 } },
    { project: "Idle", periods: { day: 0, week: 0, month: 0, total: 5 } },
  ];
  b.usage.byProject = [
    { project: null, periods: per(c(10, 1)) },
    { project: "Dear", periods: per(c(100, 9)) },
  ];
  assert.deepEqual(projectRows(b, "week").map((r) => [r.project, r.minutes, r.usage?.all.tokens ?? 0]), [
    ["Dear", 0, 100],
    ["Cheap", 90, 0],
    [null, 50, 10],
  ]);
  assert.deepEqual(periodTitle("total", "2026-10-15"), { title: "Total", sub: "depuis le 15/10" });
});

test("step 9c: a block counts its drifts (once per run of driftMinutes), old blocks have none", () => {
  const file = join(tmp("intent"), "intent.json");
  const done: IntentSummary[] = [];
  const it = new IntentTracker(file, (s) => done.push(s), { driftMinutes: 2, pauseMinutes: 30, durations: [25] });
  const start = new Date("2026-11-15T10:00:00");
  it.start("A", 25, start);
  const minute = (hhmm: string, project: string) => it.minute({ key: `2026-11-15T${hhmm}`, project });
  for (const [m, p] of [["10:01", "B"], ["10:02", "B"], ["10:03", "B"], ["10:04", "A"], ["10:05", "C"], ["10:06", "C"]] as const) minute(m, p);
  it.stop(new Date("2026-11-15T10:10:00"));
  assert.equal(done[0].drifts, 2);
  assert.deepEqual(driftCount([done[0], { project: "x", start: "", end: "", planned: 25, on: 0, off: 0, none: 0 }]), { drifts: 2, unknown: 1 });
});

test("step 9c: the history reads the rollouts Codex compressed once finished (.jsonl.zst)", async () => {
  const { zstdCompressSync } = await import("node:zlib");
  const root = tmp("zst");
  const now = new Date();
  const old = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 40, 10);
  const dir = join(root, "codex", "2026", "08", "01");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, "claude"), { recursive: true });
  const at = old.toISOString();
  const rollout =
    [
      { timestamp: at, type: "session_meta", payload: { id: "z1", cwd: "/p/z" } },
      { timestamp: at, type: "turn_context", payload: { model: "gpt-6.1-sol" } },
      { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 2000, cached_input_tokens: 1000, output_tokens: 50 } } } },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n") + "\n";
  writeFileSync(join(dir, "rollout-2026-08-01T10-00-00-z1.jsonl.zst"), zstdCompressSync(Buffer.from(rollout)));
  const book = new UsageBook(prices, join(root, "usage"), { claude: join(root, "claude"), codex: join(root, "codex") });
  assert.equal(await book.readHistory(() => "Z"), true);
  const day = JSON.parse(readFileSync(join(root, "usage", `${dayOf(old)}.json`), "utf8"));
  assert.deepEqual(
    day.rows.map((r: UsageBucket) => [r.agent, r.project, r.input, r.cacheRead, r.output]),
    [["codex", "Z", 1000, 1000, 50]],
  );
});

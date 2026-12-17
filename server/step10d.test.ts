import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 10d: the reminder of the tasks validated by a click. Throwaway vault (its own git repo) and data dir.
const vault = mkdtempSync(join(tmpdir(), "tb-vault10d-"));
const data = mkdtempSync(join(tmpdir(), "tb-data10d-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = data;

const R = await import("./reminders.ts");
const { ValidatedStore } = await import("./validated.ts");
const { Alerts, taskReminderText } = await import("./alerts.ts");
const { Board } = await import("./state.ts");
const { readProposals } = await import("./collectors/proposals.ts");
const { readBriefQuestion } = await import("./collectors/brief.ts");
const { freeSlots, busyIntervals, DAY_FROM, DAY_TO } = await import("./freeslots.ts");
const dayplan = await import("../web/src/dayplan.ts");
const { viewFromHash } = await import("../web/src/views.ts");
import type { AgendaEvent, ProjectCard, Reminder } from "./types.ts";

const OPTS = { lateMs: 2 * 3_600_000, keepDays: 2, afterBlockMs: 15 * 60_000, minSlotMin: 25, windowMin: 10, maxPerDay: 2 };
const at = (h: number, m = 0, d = 20) => new Date(2026, 10, d, h, m);
const ev = (from: Date, to: Date): AgendaEvent => ({ id: String(from.getTime()), title: "RDV", calendar: "x", start: from.toISOString(), end: to.toISOString(), allDay: false, day: `2026-11-${String(from.getDate()).padStart(2, "0")}`, project: null });
const rem = (project: string, text: string, when: Date, snoozeUntil: Date | null = null): Reminder => ({ id: R.reminderId(project, text), project, text, at: when.toISOString(), snoozeUntil: snoozeUntil?.toISOString() ?? null });
const card = (name: string, tasks: { text: string; waiting?: string | null }[] | null, column: ProjectCard["column"] = "active") =>
  ({ name, column, tasks: tasks?.map((t, i) => ({ line: i + 1, text: t.text, waiting: t.waiting ?? null, multiline: false })) ?? null }) as unknown as ProjectCard;

test("free slots moved to a pure module, still exported by the page's dayplan", () => {
  assert.equal(dayplan.freeSlots, freeSlots);
  assert.equal(dayplan.busyIntervals, busyIntervals);
  assert.equal(dayplan.DAY_FROM, DAY_FROM);
  assert.deepEqual(freeSlots([{ from: 600, to: 660 }], DAY_FROM, DAY_TO, 25), [{ from: 480, to: 600 }, { from: 660, to: 1140 }]);
});

test("reminderId: stable, depends on project and text", () => {
  assert.equal(R.reminderId("A", "x"), R.reminderId("A", "x"));
  assert.notEqual(R.reminderId("A", "x"), R.reminderId("B", "x"));
  assert.notEqual(R.reminderId("A", "x"), R.reminderId("A", "y"));
  assert.match(R.reminderId("Édouard", "Tâche « z »"), /^[0-9a-z]+$/);
});

test("activeReminders: only tasks still open (not waiting, not done, not edited), in open projects, young enough", () => {
  const now = at(15);
  const items = [rem("A", "t1", at(9)), rem("A", "t2", at(9)), rem("A", "t3", at(9)), rem("B", "t1", at(9)), rem("C", "t1", at(9)), rem("A", "old", at(9, 0, 17))];
  const cards = [card("A", [{ text: "t1" }, { text: "t2", waiting: "Paul" }, { text: "old" }]), card("B", [{ text: "t1" }], "closed"), card("C", null)];
  assert.deepEqual(R.activeReminders(items, cards, now, 2).map((r) => r.project + ":" + r.text), ["A:t1"], "t2 waits, t3 gone, B closed, C no section, old is 3 days old");
});

test("pill: nothing during a block, oldest due first, + N, snooze hides, orange after 2 h, « Prochaine » after a block", () => {
  const items = [rem("B", "second", at(10)), rem("A", "first", at(9, 30))];
  assert.equal(R.pillOf(items, at(11), true, null, OPTS), null, "a block runs: quiet, whatever the project");
  const p = R.pillOf(items, at(11), false, null, OPTS)!;
  assert.equal(p.reminder.text, "first");
  assert.equal(p.more, 1);
  assert.equal(p.late, false);
  assert.equal(p.next, false);
  assert.equal(R.pillOf(items, at(11, 31), false, null, OPTS)!.late, true, "2 h after 9:30");
  // snoozed until 14 h: hidden, then back and neutral again (the clock restarts at the end of the snooze)
  const snoozed = [rem("A", "first", at(9, 30), at(14))];
  assert.equal(R.pillOf(snoozed, at(13), false, null, OPTS), null);
  const back = R.pillOf(snoozed, at(14, 5), false, null, OPTS)!;
  assert.equal(back.late, false, "neutral again after the snooze");
  assert.equal(R.pillOf(snoozed, at(16, 1), false, null, OPTS)!.late, true);
  // right after a block: « Prochaine : … ? », then back to « À faire »
  assert.equal(R.pillOf(items, at(11, 10), false, at(11).toISOString(), OPTS)!.next, true);
  assert.equal(R.pillOf(items, at(11, 20), false, at(11).toISOString(), OPTS)!.next, false);
});

test("laterTime: 14 h only while it is before, tomorrow at 9 h", () => {
  assert.equal(R.laterTime(at(11), "today", 14)!.getHours(), 14);
  assert.equal(R.laterTime(at(14), "today", 14), null);
  assert.equal(R.laterTime(at(16), "today", 14), null);
  const t = R.laterTime(at(16), "tomorrow", 14)!;
  assert.deepEqual([t.getDate(), t.getHours(), t.getMinutes()], [21, 9, 0]);
});

test("labels: « validée à 9 h 30 », « 14 h », yesterday, older", () => {
  assert.equal(R.hourLabel(at(9, 30)), "9 h 30");
  assert.equal(R.hourLabel(at(14)), "14 h");
  assert.equal(R.hourLabel(at(9, 5)), "9 h 05");
  assert.equal(R.validatedLabel(at(9, 30).toISOString(), at(15)), "validée à 9 h 30");
  assert.equal(R.validatedLabel(at(17, 10, 19).toISOString(), at(9)), "validée hier à 17 h 10");
  assert.equal(R.validatedLabel(at(17, 10, 17).toISOString(), at(9)), "validée le 17/11");
});

const input = (over: Partial<Parameters<typeof R.alertDue>[0]>): Parameters<typeof R.alertDue>[0] => ({ items: [], events: [], now: at(11, 5), block: false, lastBlockEnd: null, sentToday: 0, lastSentAt: 0, ...over });

test("alert: starts with the free slot once the task is late, within the window, once", () => {
  const items = [rem("Mairie", "Appeler le maire", at(8, 30))];
  const events = [ev(at(10), at(11))];
  assert.equal(R.alertDue(input({ items, events, now: at(11, 5) }), OPTS)?.project, "Mairie", "slot 11-19 started, task late since 10:30");
  assert.equal(R.alertDue(input({ items, events, now: at(10, 30) }), OPTS), null, "busy");
  assert.equal(R.alertDue(input({ items, events, now: at(11, 11) }), OPTS), null, "window of 10 min is over");
  assert.equal(R.alertDue(input({ items, events, now: at(11, 5), lastSentAt: at(11, 1).getTime() }), OPTS), null, "already sent for this start");
  assert.equal(R.alertDue(input({ items, events, now: at(11, 5), sentToday: 2 }), OPTS), null, "2 a day");
  assert.equal(R.alertDue(input({ items, events, now: at(11, 5), sentToday: 1 }), OPTS)?.project, "Mairie");
});

test("alert: not before the task is late, then when the lateness comes inside the free slot", () => {
  const items = [rem("A", "t", at(11, 20))];
  assert.equal(R.alertDue(input({ items, now: at(11, 25) }), OPTS), null, "fresh click, the user is right there");
  assert.equal(R.alertDue(input({ items, now: at(13, 25) }), OPTS)?.project, "A", "late at 13:20, slot open: sent within 10 min");
  assert.equal(R.alertDue(input({ items, now: at(13, 31) }), OPTS), null);
});

test("alert: never during a block, a « Plus tard », a short slot, outside the day line", () => {
  const items = [rem("A", "t", at(8, 30))];
  assert.equal(R.alertDue(input({ items, block: true }), OPTS), null);
  assert.equal(R.alertDue(input({ items: [rem("A", "t", at(8, 30), at(14))], now: at(11, 5) }), OPTS), null, "snoozed until 14 h");
  assert.equal(R.alertDue(input({ items: [rem("A", "t", at(8, 30), at(14))], now: at(15, 50) }), OPTS), null, "the snooze is over but the task is late again only at 16:00");
  assert.equal(R.alertDue(input({ items: [rem("A", "t", at(8, 30), at(14))], now: at(16, 5) }), OPTS)?.project, "A");
  assert.equal(R.alertDue(input({ items: [rem("A", "t", at(8, 30), at(14))], now: at(16, 11) }), OPTS), null, "window over");
  // a 20-minute gap is too short; a slot that has only 10 minutes left when the task turns late too
  assert.equal(R.alertDue(input({ items, events: [ev(at(8), at(9)), ev(at(9, 20), at(19))], now: at(9, 5) }), OPTS), null);
  assert.equal(R.alertDue(input({ items: [rem("A", "t", at(9, 30))], events: [ev(at(11, 40), at(19))], now: at(11, 32) }), OPTS), null, "late at 11:30, the slot ends 11:40");
  assert.equal(R.alertDue(input({ items, now: at(7, 30) }), OPTS), null, "before 8:00");
  assert.equal(R.alertDue(input({ items, now: at(19, 30) }), OPTS), null, "after 19:00");
});

test("alert: the end of a block inside a free slot starts the window", () => {
  const items = [rem("A", "t", at(8, 30))];
  assert.equal(R.alertDue(input({ items, now: at(11, 41), lastBlockEnd: at(11, 40).toISOString() }), OPTS)?.project, "A");
  assert.equal(R.alertDue(input({ items, now: at(11, 30), lastBlockEnd: at(11, 40).toISOString() }), OPTS), null);
});

test("Alerts.taskReminder: fixed text with the project name, its own kind", async () => {
  const sent: [string, string][] = [];
  new Alerts(async (t, k) => void sent.push([t, k])).taskReminder("Mairie de Val-Fleuri");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, [["Mairie de Val-Fleuri : une tâche validée t'attend", "task-reminder"]]);
  assert.equal(taskReminderText("X"), "X : une tâche validée t'attend");
});

test("snoozeLabel: today or tomorrow", () => {
  assert.equal(R.snoozeLabel(at(14).toISOString(), at(11)), "repoussée jusqu'à 14 h");
  assert.equal(R.snoozeLabel(at(9, 0, 21).toISOString(), at(16)), "repoussée jusqu'à demain 9 h");
});

test("#rappel opens Faire", () => {
  assert.equal(viewFromHash("#rappel"), "faire");
});

test("ValidatedStore: full text kept on disk, snooze, ntfy count of the day, old ones dropped, file private", () => {
  const file = join(data, "store-test.json");
  const s = new ValidatedStore(file, 2);
  const long = "Écrire le message de relance à Paul et lui demander la date exacte du tournage, en précisant le budget".repeat(2);
  s.add("Maison Orée", long, at(9, 30));
  s.add("Maison Orée", "autre", at(9, 31));
  s.add("Maison Orée", "autre", at(9, 40));
  assert.equal(s.items.length, 2, "same task validated again: one reminder, clock restarted");
  const id = s.items[0].id;
  assert.equal(s.snooze(id, at(14)), true);
  assert.equal(s.snooze("nope", at(14)), false);
  s.noteAlert(at(11));
  s.noteAlert(at(13));
  const again = new ValidatedStore(file, 2);
  again.load(at(15));
  assert.equal(again.items.find((r) => r.id === id)!.text, long, "full text, not cut at 70");
  assert.equal(again.items.find((r) => r.id === id)!.snoozeUntil, at(14).toISOString());
  assert.deepEqual(again.sentToday(at(16)).count, 2);
  assert.equal(again.sentToday(at(16, 0, 21)).count, 0, "a new day");
  const old = new ValidatedStore(file, 2);
  old.load(at(9, 0, 23));
  assert.equal(old.items.length, 0, "older than 2 days");
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

// ---- end to end on a throwaway vault ----

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const ENTRY = "Projects/Maison Orée/Maison Orée.md";
const TASK = "Relancer Paul sur la quotation (OVO-2026-011)";

put(ENTRY, ["---", "date: 2026-10-01", "project: Maison Orée", "statut: actif", "source: manuel", "tags: []", "---", "", "# Maison Orée", "", "## Tâches", "", `- [ ] ${TASK}`, "- [ ] Refaire la page « Prices » du site", "", "## Liens", ""].join("\n"));
put("Projects/Maison Orée/Journal Maison Orée.md", "---\ndate: 2026-10-01\nproject: Maison Orée\nsource: manuel\ntags: []\n---\n\n# Journal\n");
put("Superviseur/projets/etat-maison-oree.md", '---\ndate: 2026-11-04\nproject: Maison Orée\ntype: etat-projet\nnature: client\netape: \netapes: \netape_nom: ""\nfocus: false\nnext_action: "Ancienne"\nlast_touched: 2026-11-06\n---\n\n# État\n');
put(
  "Superviseur/daily/brief-2026-11-21.md",
  [
    "---",
    "date: 2026-11-21",
    "---",
    "",
    "## Question",
    "",
    "La relance de Paul est reportée pour la 3e fois.",
    "Que fait-on de cette tâche ?",
    "",
    `- **A. Découper** : Écrire d'abord le message. <!-- tb: effet=tache_modifier; projet="Maison Orée"; tache="${TASK}"; texte="Écrire le message de relance à Paul" -->`,
    `- **B. Attendre** : Paul est absent. <!-- tb: effet=tache_attente; projet="Maison Orée"; tache="${TASK}"; texte="Paul absent" -->`,
    "",
    "## Propositions",
    "",
    '- [ ] [Maison Orée] Appeler Paul pour la date de tournage. <!-- tb: next_action="Appeler Paul pour la date de tournage" -->',
    '- [ ] [Maison Orée] Mettre en attente de Paul. <!-- tb: attente_de="Paul" -->',
    "",
  ].join("\n"),
);
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

// Like start(): the store is read from disk, so a second board sees what the first one noted.
const newBoard = () => {
  const store = new ValidatedStore();
  store.load();
  return new Board(async () => ({ ok: true, running: true, terminals: [] }) as never, undefined, undefined, undefined, undefined, store);
};
const stored = () => JSON.parse(readFileSync(join(data, "validated.json"), "utf8")) as { items: Reminder[] };

test("a proposal that adds a task at the top: the task becomes a validated task, full text on disk, none in the vault", async () => {
  const b = newBoard();
  const props = readProposals(new Set(["Maison Orée"]), vault);
  const waitOnly = props.find((p) => p.text.includes("attente"))!;
  assert.ok(waitOnly && props.length === 2, "both proposals read");
  // a proposal that adds no task creates no reminder
  const r1 = await b.validateProposal(waitOnly.id, waitOnly.rev);
  assert.equal(r1.ok, true);
  assert.equal(b.state.reminders.items.length, 0);
  assert.equal(existsSync(join(data, "validated.json")), false, "nothing noted");
  const fresh = readProposals(new Set(["Maison Orée"]), vault).find((p) => p.text.includes("Appeler Paul"))!;
  const r2 = await b.validateProposal(fresh.id, fresh.rev);
  assert.equal(r2.ok, true);
  assert.match(read(ENTRY), /^- \[ \] Appeler Paul pour la date de tournage$/m);
  assert.deepEqual(b.state.reminders.items.map((r) => [r.project, r.text]), [["Maison Orée", "Appeler Paul pour la date de tournage"]]);
  assert.deepEqual(stored().items.map((r) => r.text), ["Appeler Paul pour la date de tournage"]);
  assert.equal(b.state.reminders.lateMinutes, 120);
});

test("an option that rewrites a task: validated task with the new text; « Plus tard »; done removes it", async () => {
  const b = newBoard();
  const q = readBriefQuestion(vault)!;
  const res = await b.answerBrief(q.day, q.rev, { choice: "A" });
  assert.equal(res.ok, true, res.ok ? "" : res.message);
  const items = b.state.reminders.items;
  assert.deepEqual(items.map((r) => r.text).sort(), ["Appeler Paul pour la date de tournage", "Écrire le message de relance à Paul"]);
  const mine = items.find((r) => r.text.startsWith("Écrire"))!;
  // « Plus tard »: tomorrow at 9 h is always allowed
  assert.equal(b.snoozeReminder(mine.id, "tomorrow"), true);
  const t = new Date(b.state.reminders.items.find((r) => r.id === mine.id)!.snoozeUntil!);
  assert.equal(t.getHours(), 9);
  assert.ok(t.getTime() > Date.now());
  assert.equal(b.snoozeReminder("inconnu", "tomorrow"), false);
  // « Fait » on the task: the reminder goes away
  const card = b.state.projects.find((p) => p.name === "Maison Orée")!;
  const line = card.tasks!.find((x) => x.text === "Écrire le message de relance à Paul")!.line;
  const done = await b.taskAction("Maison Orée", card.entryRev!, { action: "done", line });
  assert.equal(done.ok, true);
  assert.deepEqual(b.state.reminders.items.map((r) => r.text), ["Appeler Paul pour la date de tournage"]);
  // the vault journal-board keeps its short line; the full text lives in ~/.terminal-board only
  assert.ok(!read("Superviseur/journal-board.md").includes("validated.json"));
});

test("the board sends the alert only when the flag is on (on by default), counts it, and not twice in the same window", async () => {
  const { config } = await import("./config.ts");
  const sent: string[] = [];
  const store = new ValidatedStore(join(data, "alert-board.json"));
  store.add("Maison Orée", "Refaire la page « Prices » du site", at(8, 30));
  const b = new Board(async () => ({ ok: true, running: true, terminals: [] }) as never, undefined, undefined, new Alerts(async (t) => void sent.push(t)), undefined, store);
  (b as unknown as { refreshKanban: (f: boolean) => void }).refreshKanban(true);
  const check = (now: Date) => (b as unknown as { checkReminderAlert: (n: Date, i: object) => void }).checkReminderAlert(now, { current: null, last: null });
  const late = at(10, 35);
  config.ntfyTaskReminder = false;
  check(late);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, []);
  config.ntfyTaskReminder = true;
  try {
    check(late);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(sent, ["Maison Orée : une tâche validée t'attend"]);
    check(at(10, 36));
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.length, 1, "same window: once");
    assert.equal(store.sentToday(late).count, 1);
  } finally {
    config.ntfyTaskReminder = true;
  }
});

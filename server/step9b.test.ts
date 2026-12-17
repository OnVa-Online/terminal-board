import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgendaEvent, BriefQuestion, ProjectCard, Proposal, Terminal } from "./types.ts";
import { busyIntervals, elsewhere, eventSpan, freeSlots, lanes, managerReminder, summarize, weekPlan, DAY_FROM, DAY_TO } from "../web/src/dayplan.ts";
import { viewFromHash } from "../web/src/views.ts";

// Local times, like the page: 2026-11-16 is a Monday.
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00`);
const ev = (id: string, day: string, from: string | null, to: string | null, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id,
  title: id,
  calendar: "c",
  start: (from ? at(day, from) : at(day, "00:00")).toISOString(),
  end: to ? at(day, to).toISOString() : null,
  allDay: from === null,
  day,
  project: null,
  ...extra,
});
const OPTS = { blockMin: 50, minSlot: 25 };
const D = "2026-11-16";
const m = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

test("step 9b: busy time is clipped to 08:00-19:00 and overlaps are merged", () => {
  const events = [ev("a", D, "07:00", "09:00"), ev("b", D, "08:30", "10:00"), ev("c", D, "18:30", "20:00"), ev("d", D, "21:00", "22:00")];
  assert.deepEqual(busyIntervals(events, D), [
    { from: DAY_FROM, to: m("10:00") },
    { from: m("18:30"), to: DAY_TO },
  ]);
});

test("step 9b: an event with no end counts 30 minutes, all-day events never count", () => {
  const noEnd = ev("a", D, "10:00", null, { allDay: false });
  assert.deepEqual(eventSpan(noEnd, D), { from: m("10:00"), to: m("10:30") });
  assert.deepEqual(busyIntervals([noEnd, ev("j", D, null, null)], D), [{ from: m("10:00"), to: m("10:30") }]);
});

test("step 9b: free slots shorter than the smallest block are dropped", () => {
  const busy = [
    { from: m("09:00"), to: m("12:00") },
    { from: m("12:20"), to: m("17:00") },
  ];
  assert.deepEqual(freeSlots(busy, DAY_FROM, DAY_TO, 25), [
    { from: DAY_FROM, to: m("09:00") },
    { from: m("17:00"), to: DAY_TO },
  ]);
});

test("step 9b: a free day has 11 hours and 13 blocks of 50 minutes", () => {
  const s = summarize([], "2026-11-17", at(D, "10:00"), OPTS);
  assert.equal(s.freeMinutes, 11 * 60);
  assert.equal(s.free.length, 1);
  assert.equal(s.free[0].blocks, 13);
});

test("step 9b: today is counted from now, rounded up to 5 minutes", () => {
  const events = [ev("a", D, "14:00", "15:00")];
  const s = summarize(events, D, at(D, "10:02"), OPTS);
  assert.equal(s.from, m("10:05"));
  assert.deepEqual(s.free.map((f) => [f.from, f.to, f.blocks]), [
    [m("10:05"), m("14:00"), 4],
    [m("15:00"), DAY_TO, 4],
  ]);
  assert.equal(s.freeMinutes, 235 + 240);
  assert.equal(s.busyMinutes, 60);
});

test("step 9b: before 08:00 the whole window counts, after 19:00 nothing is left", () => {
  assert.equal(summarize([], D, at(D, "06:10"), OPTS).from, DAY_FROM);
  const late = summarize([], D, at(D, "19:40"), OPTS);
  assert.equal(late.freeMinutes, 0);
  assert.deepEqual(late.free, []);
});

test("step 9b: overlapping events get different lanes", () => {
  const l = lanes([ev("a", D, "10:00", "11:00"), ev("b", D, "10:30", "11:30"), ev("c", D, "11:00", "12:00")], D);
  assert.deepEqual(l.map((x) => [x.event.id, x.lane]), [["a", 0], ["b", 1], ["c", 0]]);
});

const card = (name: string, deadline: string | null, column: ProjectCard["column"] = "active"): ProjectCard =>
  ({ name, deadline, column, nature: "client", statut: null, focus: false, nextAction: null, waitingFor: null, lastTouched: null, step: null, tracked: true, entryRev: null, etatRev: null, tasks: null, journal: false }) as ProjectCard;

test("step 9b: the week has seven days, with appointments, projects and deadlines", () => {
  const now = at(D, "10:00");
  const events = [ev("a", "2026-11-17", "10:00", "11:00", { project: "Mairie" }), ev("b", "2026-11-17", "15:00", "16:00", { project: "Mairie" }), ev("c", "2026-11-17", null, null)];
  const projects = [card("Boutique", "2026-11-18"), card("Mairie", "2026-11-14"), card("Clos", "2026-11-18", "closed"), card("Loin", "2026-12-30")];
  const w = weekPlan(now, events, projects, OPTS);
  assert.deepEqual(w.map((d) => d.day), ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"]);
  assert.equal(w[0].today, true);
  // Overdue deadline at the head of today.
  assert.deepEqual(w[0].deadlines, [{ project: "Mairie", late: true }]);
  assert.equal(w[1].events, 2);
  assert.equal(w[1].allDay, 1);
  assert.deepEqual(w[1].projects, ["Mairie"]);
  assert.equal(w[1].summary.freeMinutes, 11 * 60 - 120);
  // Closed projects have no deadline; deadlines outside the week are not shown.
  assert.deepEqual(w[2].deadlines, [{ project: "Boutique", late: false }]);
  assert.equal(w.flatMap((d) => d.deadlines).length, 2);
});

const term = (project: string | null, state: Terminal["state"], agent: Terminal["agent"] = "claude"): Terminal => ({ project, state, agent }) as Terminal;

test("step 9b: elsewhere shows waiting or busy sessions and appointments within the hour, nothing else", () => {
  const now = at(D, "10:00");
  const events = [
    ev("soon", D, "10:40", "11:30", { project: "B" }),
    ev("later", D, "13:00", "14:00", { project: "C" }),
    ev("past", D, "08:00", "09:00", { project: "D" }),
    ev("mine", D, "10:10", "10:50", { project: "Cur" }),
    ev("running", D, "09:30", "10:30", { project: "E" }),
  ];
  const terminals = [term("A", "waiting"), term("A", "busy"), term("F", "idle"), term("Cur", "waiting"), term("G", "busy", "none"), term("H", "busy")];
  const e = elsewhere("Cur", terminals, events, now);
  assert.deepEqual(e.map((x) => x.project), ["A", "H", "B", "E"]);
  assert.equal(e[0].waiting, 1);
  assert.equal(e[0].busy, 1);
  assert.equal(e.find((x) => x.project === "B")?.event?.id, "soon");
  assert.equal(e.find((x) => x.project === "E")?.event?.id, "running");
});

const brief = (day: string, answers = 0): BriefQuestion => ({ day, file: "f", rev: "r", question: "Q ?", options: [], answers: Array.from({ length: answers }, () => ({ at: "09:00", text: "ok" })) });
const prop = () => ({}) as Proposal;

test("step 9b: Manager reminder counts only an unanswered question, shows an old brief date, hides when empty", () => {
  const now = at(D, "10:00");
  assert.equal(managerReminder(null, [], now), null);
  assert.equal(managerReminder(brief(D, 1), [], now), null);
  assert.deepEqual(managerReminder(brief("2026-11-13"), [prop(), prop()], now), { question: true, proposals: 2, briefDate: "13/11", href: "#question" });
  // Answered question, proposals left: the link opens the Manager block, the question is not counted.
  assert.deepEqual(managerReminder(brief(D, 1), [prop()], now), { question: false, proposals: 1, briefDate: null, href: "#manager" });
  assert.deepEqual(managerReminder(null, [prop()], now), { question: false, proposals: 1, briefDate: null, href: "#manager" });
});

test("step 9b: #manager opens Planifier", () => {
  assert.equal(viewFromHash("#manager"), "planifier");
});

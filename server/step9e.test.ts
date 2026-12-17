import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProjectCard, Terminal } from "./types.ts";
import { focusTasks, hashNeedsKanban, kanbanRest, sessionLine } from "../web/src/compact.ts";
import { whyLine } from "../web/src/views.ts";

const card = (name: string, over: Partial<ProjectCard> = {}): ProjectCard => ({
  name,
  nature: "client",
  statut: null,
  column: "active",
  focus: false,
  nextAction: null,
  waitingFor: null,
  deadline: null,
  lastTouched: null,
  step: null,
  tracked: true,
  entryRev: "r",
  etatRev: "e",
  tasks: null,
  journal: true,
  ...over,
});

const task = (line: number, text: string, waiting: string | null = null) => ({ line, text, waiting, multiline: false });

const term = (state: Terminal["state"], agent: Terminal["agent"] = "claude") => ({ agent, state }) as Terminal;

test("step 9e: a Focus card shows the next action and the two open tasks after it, waiting ones left out", () => {
  const p = card("A", {
    nextAction: "Un",
    tasks: [task(10, "Zéro", "Paul"), task(11, "Un"), task(12, "Deux"), task(13, "Trois", ""), task(14, "Quatre"), task(15, "Cinq")],
  });
  assert.deepEqual(focusTasks(p), { next: "Un", rest: ["Deux", "Quatre"] });
  // without a Tâches section: next_action of the Manager, nothing after
  assert.deepEqual(focusTasks(card("B", { nextAction: "Relancer" })), { next: "Relancer", rest: [] });
});

test("step 9e: the session line takes the most urgent state", () => {
  assert.equal(sessionLine([]), null);
  assert.equal(sessionLine([term("unknown", "none")]), null);
  assert.deepEqual(sessionLine([term("idle"), term("busy"), term("waiting")]), { tone: "wait", text: "1 session t'attend" });
  assert.deepEqual(sessionLine([term("idle"), term("busy"), term("busy")]), { tone: "busy", text: "2 sessions travaillent" });
  assert.deepEqual(sessionLine([term("idle"), term("unknown")]), { tone: "idle", text: "2 sessions au repos" });
  // « other » (a raw status of the registry) counts as waiting, as everywhere else
  assert.equal(sessionLine([term("other")])?.tone, "wait");
});

test("step 9e: the folded kanban has one line per column, Focus and Clos left out, empty columns dropped", () => {
  const rows = kanbanRest([
    card("Zeta"),
    card("Alpha"),
    card("Focus", { column: "focus" }),
    card("Maison Orée", { column: "waiting", waitingFor: "Paul : photos" }),
    card("Fini", { column: "closed" }),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.title, r.items.map((i) => i.name)]),
    [
      ["En cours", ["Alpha", "Zeta"]],
      ["En attente", ["Maison Orée"]],
    ],
  );
  assert.equal(rows[1].items[0].note, "Paul : photos");
});

test("step 9e: a link to a card outside Focus unfolds the kanban", () => {
  const projects = [card("Mairie de Val-Fleuri", { column: "focus" }), card("Maison Orée", { column: "waiting" })];
  assert.equal(hashNeedsKanban("#projet/Maison%20Or%C3%A9e", projects), true);
  assert.equal(hashNeedsKanban("#projet/Mairie%20de%20Val-Fleuri", projects), false);
  assert.equal(hashNeedsKanban("#projet/Inconnu", projects), false);
  assert.equal(hashNeedsKanban("#question", projects), false);
  assert.equal(hashNeedsKanban("#projet/%E0%A4%A", projects), false);
});

test("step 9e: the reason beside the pills, on two short lines", () => {
  assert.deepEqual(whyLine("faire", "auto", "Faire : un bloc est en cours sur X"), { title: "Choix auto · Faire", detail: "un bloc est en cours sur X" });
  assert.equal(whyLine("planifier", "auto", ""), null);
  assert.deepEqual(whyLine("bilan", "link", "Ouverte par le lien"), { title: "Ouverte par le lien", detail: null });
  assert.equal(whyLine("bilan", "manual", "")?.title, "Choisie à la main");
});

test("step 9e: Bilan bars, in a block = on minutes of today's blocks and the running one, capped, none for Hors projet", async () => {
  const { dayBars } = await import("../web/src/bilan.ts");
  const periods = (day: number) => ({ day, week: day, month: day, total: day });
  const bilan = {
    time: { since: null, totals: periods(0), byProject: [{ project: "A", periods: periods(60) }, { project: "", periods: periods(90) }, { project: "B", periods: periods(30) }, { project: "C", periods: periods(0) }] },
    blocks: [
      { project: "A", start: "", end: "", planned: 25, on: 20, off: 5, none: 0 },
      { project: "B", start: "", end: "", planned: 25, on: 25, off: 0, none: 0 },
      { project: "B", start: "", end: "", planned: 25, on: 25, off: 0, none: 0 },
    ],
  } as unknown as import("./types.ts").BilanState;
  const current = { project: "A", on: 15 } as unknown as import("./types.ts").IntentState["current"];
  assert.deepEqual(dayBars(bilan, current), [
    { project: "A", minutes: 60, inBlock: 35 },
    { project: "B", minutes: 30, inBlock: 30 },
    { project: null, minutes: 90, inBlock: 0 },
  ]);
  assert.equal(dayBars(bilan, null)[0].inBlock, 20);
});

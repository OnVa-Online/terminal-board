import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventProject, fold, fromCoreData, toCoreData, toEvents, type OccurrenceRow } from "./collectors/agenda.ts";
import { buildBilling, clientProject, invoiceStatus, listDriveDocs, parseDay, parseTables, quoteStatus } from "./collectors/billing.ts";
import { Alerts, alertText, blockEndText } from "./alerts.ts";
import type { DeskNow, Terminal } from "./types.ts";

const cfg = {
  exclude: new Set([fold("Holidays in France")]),
  match: [
    { text: fold("Val-F"), project: "Mairie de Val-Fleuri" },
    { text: fold("Studio Val-F"), project: "Location Studio Val-Fleuri" },
  ],
};

const row = (o: Partial<OccurrenceRow>): OccurrenceRow => ({
  id: 1,
  day: 0,
  occ: 0,
  occEnd: null,
  title: "Réunion",
  allDay: 0,
  start: null,
  end: null,
  status: 1,
  hidden: 0,
  calendar: "me@example.com",
  storeDisabled: 0,
  ...o,
});

test("agenda: Core Data dates round-trip", () => {
  const d = new Date(2026, 10, 6, 10, 0);
  assert.equal(fromCoreData(toCoreData(d)).getTime(), d.getTime());
});

test("agenda: timed and all-day events, local day, end, sort", () => {
  const midnight = toCoreData(new Date(2026, 10, 11));
  const ten = toCoreData(new Date(2026, 10, 11, 10, 0));
  const events = toEvents(
    [
      row({ id: 2, day: midnight, occ: ten, start: ten, end: ten + 5400, title: "Comité Val-F" }),
      // All-day: floating dates, the occurrence is local midnight; length 1 day - 1 s.
      row({ id: 3, day: midnight, occ: midnight, allDay: 1, start: 0, end: 86_399, title: "Férié" }),
    ],
    [],
    cfg,
  );
  assert.equal(events.length, 2);
  assert.equal(events[0].allDay, true);
  assert.equal(events[0].day, "2026-11-11");
  assert.equal(new Date(events[0].start).getHours(), 0);
  assert.equal(events[1].day, "2026-11-11");
  assert.equal(new Date(events[1].start).getHours(), 10);
  assert.equal(new Date(events[1].end!).getHours(), 11);
  assert.equal(new Date(events[1].end!).getMinutes(), 30);
  assert.equal(events[1].project, "Mairie de Val-Fleuri");
});

test("agenda: hidden, cancelled, excluded calendars, disabled stores and duplicates are left out", () => {
  const day = toCoreData(new Date(2026, 10, 12));
  const at = toCoreData(new Date(2026, 10, 12, 9, 0));
  const base = { day, occ: at, start: at, end: at + 3600 };
  const events = toEvents(
    [
      row({ ...base, id: 1 }),
      row({ ...base, id: 2, calendar: "work@example.com" }), // same event through another account
      row({ ...base, id: 3, hidden: 1, title: "Caché" }),
      row({ ...base, id: 4, status: 3, title: "Annulé" }),
      row({ ...base, id: 5, calendar: "Holidays in France", title: "Férié" }),
      row({ ...base, id: 6, storeDisabled: 1, title: "Compte coupé" }),
    ],
    [],
    cfg,
  );
  assert.deepEqual(events.map((e) => e.title), ["Réunion"]);
});

test("agenda: project from config rules, then the longest project name in the title", () => {
  const names = ["OnVa Online", "Maison Orée", "Mairie de Val-Fleuri"];
  assert.equal(eventProject("Point Val F budget", "x", names, cfg), "Mairie de Val-Fleuri");
  assert.equal(eventProject("Call Maison Orée (Paul)", "x", names, cfg), "Maison Orée");
  assert.equal(eventProject("Ménage studio Val-F", "x", names, cfg), "Location Studio Val-Fleuri", "longest rule wins");
  assert.equal(eventProject("Sport", "x", names, cfg), null);
  // Whole words only: "OnVa Onlineshop" is not OnVa Online.
  assert.equal(eventProject("OnVa Onlineshop", "x", names, cfg), null);
});

const REGISTER = `---
date: 2026-11-04
---
# Registre

## Devis

| N° | Client | Émis | Envoyé | Signé | Facture | Note |
|---|---|---|---|---|---|---|
| OVO-2026-003 | Mairie de Val-Fleuri | 05/05/2026 | ? | 11/05/2026 | FACT-OVO-2026-003 | Refonte |
| OVO-2026-005 | FNOC | 06/2026 | ? | oui (date ?) | — | |
| OVO-2026-006 | Maison Orée | ? | ? | — | — | Version intermédiaire ? |
| OVO-2026-010 | Maison Orée | 25/10/2026 | 26/10/2026 | en attente | — | Quotation |
| OVO-2026-011 | Maison Orée | 01/11/2026 | ? | ? | — | |

## Factures

| N° | Client | Émise | Devis | Envoi / dépôt | Payée | Note |
|---|---|---|---|---|---|---|
| FACT-OVO-2026-001 | FNOC | 23/07/2026 | OVO-2026-005 | ? | oui (date ?) | |
| FACT-OVO-2026-003 | Mairie de Val-Fleuri | 12/10/2026 | OVO-2026-003 | Chorus 12/10/2026 | ? | |
| FACT-OVO-2026-004 | Mairie de Val-Fleuri | 29/10/2026 | OVO-2026-004 | Chorus 29/10/2026 | 05/11/2026 | |

Texte après le tableau.
`;

test("billing: register tables, dates and statuses", () => {
  const t = parseTables(REGISTER);
  assert.equal(t.get("Devis")?.length, 5);
  assert.equal(t.get("Factures")?.length, 3);
  assert.equal(parseDay("Chorus 12/10/2026"), "2026-10-12");
  assert.equal(parseDay("06/2026"), "2026-06");
  assert.equal(parseDay("?"), null);
  const [d3, d5, d6, d10, d11] = t.get("Devis")!;
  assert.equal(quoteStatus(d3).status, "invoiced");
  assert.equal(quoteStatus(d5).status, "signed");
  assert.equal(quoteStatus(d6).status, "dropped");
  assert.equal(quoteStatus(d10).status, "pending");
  assert.equal(quoteStatus(d11).status, "draft");
  const [f1, f3, f4] = t.get("Factures")!;
  assert.equal(invoiceStatus(f1).status, "paid");
  assert.equal(invoiceStatus(f3).status, "unpaid");
  assert.deepEqual(invoiceStatus(f4), { status: "paid", doneDay: "2026-11-05" });
});

test("billing: projects, age, late invoices, Drive documents missing from the register", () => {
  const names = ["Mairie de Val-Fleuri", "Maison Orée", "Festival Nocturnes"];
  const manual = new Map([["fnoc", "Festival Nocturnes"], ["mairie val-fleuri", "Mairie de Val-Fleuri"]]);
  assert.equal(clientProject("Maison Orée", names, manual), "Maison Orée");
  assert.equal(clientProject("FNOC", names, manual), "Festival Nocturnes");
  assert.equal(clientProject("Inconnu", names, manual), null);
  const drive = [
    { number: "FACT-OVO-2026-003", kind: "invoice" as const, folder: "Mairie Val-Fleuri" },
    { number: "FACT-OVO-2026-009", kind: "invoice" as const, folder: "Mairie Val-Fleuri" },
  ];
  const b = buildBilling(REGISTER, drive, names, manual, new Date(2026, 10, 20), 30);
  const by = new Map(b.docs.map((d) => [d.number, d]));
  assert.equal(b.register, true);
  assert.equal(by.get("FACT-OVO-2026-003")!.age, 39);
  assert.equal(by.get("FACT-OVO-2026-003")!.late, true);
  assert.equal(by.get("FACT-OVO-2026-003")!.onDrive, true);
  assert.equal(by.get("FACT-OVO-2026-004")!.late, false);
  assert.equal(by.get("OVO-2026-010")!.age, 25);
  assert.equal(by.get("OVO-2026-010")!.late, false, "only invoices are late");
  assert.equal(by.get("OVO-2026-005")!.project, "Festival Nocturnes");
  const missing = by.get("FACT-OVO-2026-009")!;
  assert.equal(missing.inRegister, false);
  assert.equal(missing.project, "Mairie de Val-Fleuri");
  assert.equal(missing.status, "unpaid");
});

test("billing: Drive names only, OVO numbers only, quotes and invoices in their own folder", () => {
  const root = mkdtempSync(join(tmpdir(), "tb-billing-"));
  mkdirSync(join(root, "Devis", "Maison Orée"), { recursive: true });
  mkdirSync(join(root, "Factures", "Mairie Val-Fleuri"), { recursive: true });
  mkdirSync(join(root, "Factures", "À Trier"), { recursive: true });
  writeFileSync(join(root, "Devis", "Maison Orée", "OVO-2026-010_MaisonOree.pdf"), "");
  writeFileSync(join(root, "Factures", "Mairie Val-Fleuri", "FACT-OVO-2026-003_MairieValFleuri.pdf"), "");
  writeFileSync(join(root, "Factures", "Mairie Val-Fleuri", "FACT-OVO-2026-003_MairieValFleuri.html"), "");
  writeFileSync(join(root, "Factures", "À Trier", "Invoice_260106_2026-01-06.pdf"), "");
  assert.deepEqual(listDriveDocs(root), [
    { number: "OVO-2026-010", kind: "quote", folder: "Maison Orée" },
    { number: "FACT-OVO-2026-003", kind: "invoice", folder: "Mairie Val-Fleuri" },
  ]);
});

const waitingTerminal = (id: string, project: string | null, sessionId = `s-${id}`): Terminal =>
  ({ id, title: "x", cwd: "/x", tty: "", pid: 1, command: "claude", agent: "claude", rawStatus: null, state: "waiting", stateSource: "hook", since: null, project, sessionId, remoteControl: false, activity: null, waiting: null, sessionNote: null }) as Terminal;

const away: DeskNow = { present: false, locked: false, app: "Figma", kind: "design", detail: null, project: null, via: null, windowTitles: "ok" };
const atTerminal: DeskNow = { ...away, present: true, app: "Ghostty", kind: "terminal" };

test("alerts: nothing at startup, one alert per episode after the delay, minimal text", async () => {
  const sent: string[] = [];
  const alerts = new Alerts(async (t) => void sent.push(t));
  const t0 = 1_000_000;
  // Already waiting when the board starts: never alerts.
  alerts.update([waitingTerminal("a", "Maison Orée")], away, t0);
  alerts.update([waitingTerminal("a", "Maison Orée")], away, t0 + 60_000);
  assert.deepEqual(sent, []);
  // A new episode alerts once, after 30 s.
  alerts.update([waitingTerminal("a", "Maison Orée"), waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 61_000);
  alerts.update([waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 80_000);
  assert.deepEqual(sent, []);
  alerts.update([waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 92_000);
  alerts.update([waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 200_000);
  await Promise.resolve();
  assert.deepEqual(sent, ["Mairie de Val-Fleuri : une session t'attend"]);
  // It ends, then waits again: a new episode.
  alerts.update([], away, t0 + 210_000);
  alerts.update([waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 220_000);
  alerts.update([waitingTerminal("b", "Mairie de Val-Fleuri")], away, t0 + 260_000);
  await Promise.resolve();
  assert.equal(sent.length, 2);
  assert.equal(alertText(null), "Hors projet : une session t'attend");
});

test("alerts: held while the user is in a terminal, sent once he leaves it", async () => {
  const sent: string[] = [];
  const alerts = new Alerts(async (t) => void sent.push(t));
  alerts.update([], away, 0);
  alerts.update([waitingTerminal("c", "OnVa Online")], atTerminal, 1_000);
  alerts.update([waitingTerminal("c", "OnVa Online")], atTerminal, 60_000);
  assert.deepEqual(sent, []);
  alerts.update([waitingTerminal("c", "OnVa Online")], away, 61_000);
  await Promise.resolve();
  assert.deepEqual(sent, ["OnVa Online : une session t'attend"]);
});

test("alerts: Ghostty in front but no input for 30 s (the user left the Mac) does not hold the alert", async () => {
  const sent: string[] = [];
  const alerts = new Alerts(async (t) => void sent.push(t));
  alerts.update([], away, 0, 0);
  alerts.update([waitingTerminal("d", "OnVa Online")], atTerminal, 1_000, 2);
  alerts.update([waitingTerminal("d", "OnVa Online")], atTerminal, 31_500, 10); // typing: held
  assert.deepEqual(sent, []);
  alerts.update([waitingTerminal("d", "OnVa Online")], atTerminal, 45_000, 35); // still "present", but idle 35 s
  await Promise.resolve();
  assert.deepEqual(sent, ["OnVa Online : une session t'attend"]);
});


test("alerts: one ntfy drift alert per drift episode, none for a drift already on at startup", async () => {
  const sent: string[] = [];
  const alerts = new Alerts(async (t, kind) => void sent.push(`${kind}:${t}`));
  const block = (since: string | null) => ({
    project: "Formation Pro",
    startedAt: "2026-11-07T15:00:00.000Z",
    endsAt: null,
    planned: null,
    on: 0,
    off: 12,
    none: 0,
    inFocus: false,
    drift: since ? { project: "Terminal Board", minutes: 12, since } : null,
  });
  // Already drifting when the board starts: no alert.
  alerts.drift(block("2026-11-07T15:01:00.000Z"));
  alerts.drift(block("2026-11-07T15:01:00.000Z"));
  assert.equal(sent.length, 0);
  // Back on the project, then a new drift: one alert, not repeated.
  alerts.drift(block(null));
  alerts.drift(block("2026-11-07T15:30:00.000Z"));
  alerts.drift(block("2026-11-07T15:30:00.000Z"));
  alerts.drift(null);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ["drift:Dérive : retour à Formation Pro ?"]);
});

test("alerts: one ntfy alert when a timed block runs out, none if stopped or already ended at startup", async () => {
  const sent: string[] = [];
  const alerts = new Alerts(async (t, kind) => void sent.push(`${kind}:${t}`));
  const last = (start: string, end: string, timeUp: boolean) => ({ project: "Mairie de Val-Fleuri", start, end, planned: 25, on: 20, off: 3, none: 2, timeUp });
  // Ended before the board started: no alert.
  alerts.blockEnd(last("2026-11-08T08:00:00.000Z", "2026-11-08T08:25:00.000Z", true));
  alerts.blockEnd(last("2026-11-08T08:00:00.000Z", "2026-11-08T08:25:00.000Z", true));
  // Stopped by hand: no alert.
  alerts.blockEnd(last("2026-11-08T09:00:00.000Z", "2026-11-08T09:10:00.000Z", false));
  // Runs out: one alert, not repeated.
  alerts.blockEnd(null);
  alerts.blockEnd(last("2026-11-08T10:00:00.000Z", "2026-11-08T10:25:00.000Z", true));
  alerts.blockEnd(last("2026-11-08T10:00:00.000Z", "2026-11-08T10:25:00.000Z", true));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ["block-end:Mairie de Val-Fleuri : bloc terminé"]);
  assert.equal(blockEndText("A"), "A : bloc terminé");
});

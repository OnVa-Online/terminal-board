import "./testdata.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseListing, parseTitle } from "./collectors/ghostty.ts";
import { applyJob, pickSession } from "./collectors/claude.ts";
import { countMentions, isSpecificFolder, pathForms } from "./collectors/projects.ts";
import { mergeClosed, parseSessionLog } from "./collectors/history.ts";
import { shortCommand } from "./collectors/processes.ts";
import { Board, buildTerminal, findDuplicates, trackSessions, type Tracked } from "./state.ts";
import type { GhosttyResult } from "./collectors/ghostty.ts";
import type { RawTerminal } from "./types.ts";

const HOME = "/Users/me";

test("title glyphs give Claude's state", () => {
  assert.deepEqual(parseTitle("✳ Affiche du marché de Noël"), { title: "Affiche du marché de Noël", symbolState: "idle" });
  assert.deepEqual(parseTitle("◐ Interface graphique"), { title: "Interface graphique", symbolState: "busy" });
  assert.deepEqual(parseTitle("⠋ Thinking"), { title: "Thinking", symbolState: "busy" });
  assert.deepEqual(parseTitle("npm run dev"), { title: "npm run dev", symbolState: null });
});

test("listing is normalized to NFC", () => {
  const nfd = "/Users/me/Documents/Bloc-notes partagé";
  const { terminals } = parseListing(JSON.stringify({ running: true, terminals: [{ id: "A", name: "x", cwd: nfd + "/", tty: "/dev/ttys001", pid: 12 }] }));
  assert.equal(terminals[0].cwd, "/Users/me/Documents/Bloc-notes partagé");
});

test("registry: epoch ms -> ISO, unknown status kept, remote control flag", () => {
  const s = pickSession({ sessionId: "abc", cwd: "/x", status: "waiting", statusUpdatedAt: 1793830209102, bridgeSessionId: "session_1" });
  assert.equal(s?.statusUpdatedAt, new Date(1793830209102).toISOString());
  assert.equal(s?.status, "waiting");
  assert.equal(s?.remoteControl, true);
});

test("registry: a terminal attached to a background job takes the job's session and tempo", () => {
  const s = pickSession({ sessionId: "96900aa4-f17c-46ce-8694-f0b22b7f5402", cwd: "/x", status: "idle", statusUpdatedAt: 1, parkedJobId: "253c54e3" });
  assert.equal(s?.jobId, "253c54e3");
  const job = { sessionId: "253c54e3-61b3-4cf2-9114-168893cf20c2", state: "blocked", tempo: "active", updatedAt: "2026-11-10T13:56:43.439Z", detail: "secret" };
  const j = applyJob(s!, job);
  assert.equal(j.sessionId, "253c54e3-61b3-4cf2-9114-168893cf20c2");
  assert.equal(j.status, "busy");
  assert.equal(j.statusUpdatedAt, "2026-11-10T13:56:43.439Z");
  assert.equal(applyJob(s!, { ...job, tempo: "idle" }).status, "idle");
  assert.equal(applyJob(s!, { ...job, tempo: "blocked" }).status, "blocked");
  assert.deepEqual(applyJob(s!, null), s);
  assert.equal(pickSession({ sessionId: "a", parkedJobId: "../x" })?.jobId, null);
});

test("folder mentions stop at a path boundary", () => {
  const note = "Site `/Users/me/Sites/mairie-val-f/` et ~/Sites/mairie-val-f, pas /Users/me/Sites/mairie-val-f-old ni /Users/me/Sites/charte-mairie-val-f.";
  assert.equal(countMentions(note, "/Users/me/Sites/mairie-val-f", HOME), 2);
  assert.equal(countMentions(note, "/Users/me/Sites/charte-mairie-val-f", HOME), 1);
});

test("Drive folders are also searched by their WORK/… path", () => {
  const f = "/Users/me/Library/CloudStorage/GoogleDrive-x/My Drive/WORK/CLIENTS/Mairie Val-Fleuri/Affiches";
  assert.ok(pathForms(f, HOME).includes("WORK/CLIENTS/Mairie Val-Fleuri/Affiches"));
  assert.equal(isSpecificFolder("/Users/me/Library/CloudStorage/GoogleDrive-x/My Drive/WORK/CLIENTS", HOME), false);
  assert.equal(isSpecificFolder("/Users/me/Sites", HOME), false);
  assert.equal(isSpecificFolder("/Users/me/Sites/demo", HOME), true);
});

const raw = (id: string, name: string, cwd = "/Users/me/Sites/a", pid = 100): RawTerminal => ({ id, name, cwd, tty: "/dev/ttys001", pid });

test("terminal: registry wins, title is the fallback, other terminals are 'none'", () => {
  const reg = buildTerminal(raw("1", "✳ T"), { sessionId: "s1", cwd: "/x", status: "busy", statusUpdatedAt: null, remoteControl: false, jobId: null }, "claude", "P");
  assert.equal(reg.state, "busy");
  assert.equal(reg.stateSource, "registry");
  const title = buildTerminal(raw("2", "◐ T"), null, "claude", null);
  assert.equal(title.agent, "claude");
  assert.equal(title.stateSource, "title");
  const shell = buildTerminal(raw("3", "npm run dev"), null, "npm run dev", null);
  assert.equal(shell.agent, "none");
});

test("duplicates: two Claude sessions in the same folder", () => {
  const a = buildTerminal(raw("1", "✳ A"), null, null, "P");
  const b = buildTerminal(raw("2", "✳ B"), null, null, "P");
  const c = buildTerminal(raw("3", "npm run dev"), null, null, "P");
  assert.deepEqual(findDuplicates([a, b, c]), [{ cwd: "/Users/me/Sites/a", project: "P", count: 2 }]);
});

const sess = (sessionId: string | null) => ({ sessionId, cwd: "/x", status: "idle", statusUpdatedAt: null, remoteControl: false, jobId: null });
const run = (readings: ReturnType<typeof buildTerminal>[][]) => {
  let tracked: Tracked = new Map();
  const closed = [];
  for (const r of readings) {
    const res = trackSessions(tracked, r);
    tracked = res.tracked;
    closed.push(...res.closed);
  }
  return closed;
};

test("closed: terminal gone, or a new session in the same terminal (/clear)", () => {
  const a = buildTerminal(raw("1", "✳ A"), sess("s1"), "claude", "P");
  const b = buildTerminal(raw("2", "✳ B"), sess("s2"), "claude", "P");
  assert.deepEqual(run([[a, b], [b]]).map((c) => c.sessionId), ["s1"]);
  const a2 = buildTerminal(raw("1", "✳ A"), sess("s3"), "claude", "P");
  assert.deepEqual(run([[a, b], [a2, b]]).map((c) => c.sessionId), ["s1"]);
});

test("closed: a torn registry read closes nothing", () => {
  const a = buildTerminal(raw("1", "✳ A"), sess("s1"), "claude", "P");
  const torn = buildTerminal(raw("1", "✳ A"), null, "claude", "P");
  assert.equal(run([[a], [torn], [a]]).length, 0);
});

test("closed: title-only at startup, then the registry appears: nothing closed", () => {
  const early = buildTerminal(raw("1", "◐ A"), null, "claude", "P");
  const a = buildTerminal(raw("1", "✳ A"), sess("s1"), "claude", "P");
  assert.equal(run([[early], [a]]).length, 0);
});

test("closed: Claude exits, the glyph stays in the title: one closure with the sessionId", () => {
  const a = buildTerminal(raw("1", "✳ A"), sess("s1"), "claude", "P");
  const stale = buildTerminal(raw("1", "✳ A"), null, "zsh", "P");
  assert.equal(stale.agent, "none");
  const shell = buildTerminal(raw("1", "zsh"), null, "zsh", "P");
  const closed = run([[a], [stale], [shell]]);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].sessionId, "s1");
});

test("session log of the SessionEnd hook", () => {
  const text = "---\nsession_id: 1f8c1ea5-4efb\n---\nSession Claude Code terminée le 2026-11-04 à 08:53 (clear), 72 appel(s).\n- Dossier de travail : `/Users/me/Sites/mairie-val-f`\n";
  const e = parseSessionLog("261104-085322_session-mairie-val-f.md", text);
  assert.equal(e?.sessionId, "1f8c1ea5-4efb");
  assert.equal(e?.cwd, "/Users/me/Sites/mairie-val-f");
  assert.equal(e?.reason, "clear");
  assert.equal(new Date(e!.at).getHours(), 8);
});

test("merge: one line per session, board title + log reason", () => {
  const log = { at: "2026-11-04T08:00:00.000Z", title: null, cwd: "/x", project: "P", sessionId: "s1", source: "session-log" as const, reason: "clear" };
  const board = { ...log, title: "Affiche", source: "board" as const, reason: null, at: "2026-11-04T08:00:02.000Z" };
  const merged = mergeClosed([board], [log]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, "Affiche");
  assert.equal(merged[0].reason, "clear");
});

test("a failed Ghostty read never closes sessions", async () => {
  const listing = { ok: true, running: true, terminals: [raw("1", "✳ A", "/Users/me/Sites/a", 999_999)] } as GhosttyResult;
  const results: GhosttyResult[] = [listing, { ok: false, error: "timeout" }, listing];
  const board = new Board(async () => results.shift()!);
  // No start(): drive ticks by hand, without timers or the vault.
  await board.tick();
  await board.tick();
  assert.equal(board.state.ghostty.ok, false);
  assert.equal(board.state.terminals.length, 1, "last terminals kept");
  await board.tick();
  assert.equal(board.state.closedToday.filter((c) => c.source === "board").length, 0);
});

test("ps command shortening", () => {
  assert.equal(shortCommand("/opt/homebrew/bin/node /Users/me/x/node_modules/.bin/vite"), "node vite");
  assert.equal(shortCommand("-zsh"), "zsh");
});

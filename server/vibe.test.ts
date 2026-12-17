import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseVibeStateFile, parseVibeSummary, pickVibeState, readVibeSessions, vibeState } from "./collectors/vibe.ts";
import { parsePsLine } from "./collectors/processes.ts";
import { parseSessionLog } from "./collectors/history.ts";
import { agentOf, buildTerminal } from "./state.ts";
import type { RawTerminal } from "./types.ts";

const J = (o: unknown) => JSON.stringify(o);
const ID = "e93235b5-a9fc-6898-57fa-44b1bfa4f3c1";
const ID2 = "d67558cd-49eb-90d0-e603-ab033c68255d";
const VAULT = "/Users/me/Documents/Bloc-notes partagé";
const state = (o: Record<string, unknown>) =>
  J({ session_id: ID, state: "busy", since: "2026-12-15T16:40:00Z", updated_at: "2026-12-15T16:40:05Z", cwd: VAULT, model: "devstral-small", pid: 18013, ...o });

test("Vibe: the foreground `vibe` process is the agent", () => {
  const p = parsePsLine("18013 Tue Dec 15 17:34:40 2026 vibe");
  assert.equal(p?.[1].command, "vibe");
  assert.equal(agentOf("vibe"), "vibe");
  assert.equal(agentOf("vibe-app-server"), null);
  const raw: RawTerminal = { id: "t1", name: "vibe", cwd: VAULT, tty: "/dev/ttys001", pid: 18013 };
  const t = buildTerminal(raw, null, "vibe", "Vault");
  assert.equal(t.agent, "vibe");
  assert.equal(t.state, "unknown");
});

test("Vibe state file: fields kept, unsafe ids and unknown states refused", () => {
  const f = parseVibeStateFile(state({}));
  assert.equal(f?.id, ID);
  assert.equal(f?.state, "busy");
  assert.equal(f?.pid, 18013);
  assert.equal(f?.model, "devstral-small");
  assert.equal(parseVibeStateFile(state({ session_id: "../../etc" })), null);
  assert.equal(parseVibeStateFile("not json"), null);
  assert.equal(parseVibeStateFile(state({ state: "dancing" }))?.state, null);
});

test("Vibe summary: only status and time, never the preview", () => {
  const s = parseVibeSummary(J({ entry: { session: { preview: "secret prompt", status: { type: "idle" }, updatedAt: 1797352730380 } } }));
  assert.deepEqual(s, { status: "idle", at: 1797352730380 });
  assert.equal(parseVibeSummary("{}"), null);
});

test("Vibe: join by pid, latest session of the process (/clear), by folder only when alone", () => {
  const a = parseVibeStateFile(state({ updated_at: "2026-12-15T16:40:05Z" }))!;
  const b = parseVibeStateFile(state({ session_id: ID2, updated_at: "2026-12-15T16:45:00Z", state: "idle" }))!;
  const other = parseVibeStateFile(state({ session_id: ID2, pid: 999 }))!;
  assert.equal(pickVibeState([a, b, other], { pid: 18013, cwd: VAULT }, true)?.id, ID2);
  assert.equal(pickVibeState([other], { pid: 18013, cwd: VAULT }, true), null);
  const noPid = parseVibeStateFile(state({ pid: null }))!;
  assert.equal(pickVibeState([noPid], { pid: 18013, cwd: VAULT }, true)?.id, ID);
  assert.equal(pickVibeState([noPid], { pid: 18013, cwd: VAULT }, false), null);
});

test("Vibe: an interrupt (no hook) is corrected by the summary turning idle later", () => {
  const f = parseVibeStateFile(state({ state: "busy", updated_at: "2026-12-15T16:40:05Z" }))!;
  const later = Date.parse("2026-12-15T16:41:00Z");
  assert.equal(vibeState(f, { status: "idle", at: later }).state, "idle");
  assert.equal(vibeState(f, { status: "running", at: later }).state, "busy");
  // Summary written just before the hook's own write: the hook wins.
  assert.equal(vibeState(f, { status: "idle", at: Date.parse("2026-12-15T16:40:05Z") }).state, "busy");
  const w = parseVibeStateFile(state({ state: "waiting" }))!;
  assert.equal(vibeState(w, null).state, "waiting");
});

test("Vibe sessions from disk: state, waiting, fresh launch idle", async () => {
  const root = mkdtempSync(join(tmpdir(), "tb-vibe-"));
  const states = join(root, "sessions");
  const unified = join(root, "unified");
  mkdirSync(states);
  mkdirSync(join(unified, ID), { recursive: true });
  writeFileSync(join(states, `${ID}.json`), state({ state: "waiting" }));
  writeFileSync(join(unified, ID, "listing-summary.json"), J({ entry: { session: { status: { type: "running" }, updatedAt: Date.parse("2026-12-15T16:40:06Z") } } }));
  const got = await readVibeSessions(
    [
      { id: "t1", pid: 18013, cwd: VAULT, startedAt: null },
      { id: "t2", pid: 4242, cwd: "/tmp/elsewhere", startedAt: Date.parse("2026-12-15T16:00:00Z") },
    ],
    states,
    unified,
  );
  assert.equal(got.get("t1")?.state, "waiting");
  assert.equal(got.get("t1")?.id, ID);
  assert.equal(got.get("t1")?.activity.model, "devstral-small");
  assert.equal(got.get("t2")?.state, "idle");
  assert.equal(got.get("t2")?.id, null);
});

test("Vibe journals (rewritten each turn) are not closed sessions", () => {
  const text = `---\ndate: 2026-12-15\nproject:\nsource: vibe\nsession_id: ${ID}\ntags: [session-log]\n---\n\n- Dossier de travail : \`${VAULT}\`\n`;
  assert.equal(parseSessionLog("261215-174052_session-vault-e93235b5.md", text), null);
});

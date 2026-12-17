import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  conversationFor,
  waitsForApproval,
  parseAntigravityHistory,
  parseAntigravityTranscript,
  readAntigravitySessions,
  userRequest,
} from "./collectors/antigravity.ts";
import { parsePsLine } from "./collectors/processes.ts";
import { parseSessionLog } from "./collectors/history.ts";
import { agentOf, buildTerminal } from "./state.ts";
import type { RawTerminal } from "./types.ts";

const J = (o: unknown) => JSON.stringify(o);
const ID = "b837414d-9c00-4c16-b1a8-07b9911accdf";
const VAULT_NFD = "/Users/me/Documents/Bloc-notes partagé";
const VAULT_NFC = "/Users/me/Documents/Bloc-notes partagé";

test("Antigravity: the ps line of agy (wrapper exec) is recognised as the agent", () => {
  const p = parsePsLine("98041 Tue Dec 15 16:50:01 2026 /opt/homebrew/Caskroom/antigravity-cli/1.5.31,6688508300099584/antigravity");
  assert.equal(p?.[1].command, "antigravity");
  assert.equal(agentOf("antigravity"), "antigravity");
  assert.equal(agentOf("agy"), "antigravity");
  const raw: RawTerminal = { id: "t1", name: "agy", cwd: VAULT_NFC, tty: "/dev/ttys003", pid: 98041 };
  const t = buildTerminal(raw, null, "antigravity", "Vault");
  assert.equal(t.agent, "antigravity");
  assert.equal(t.state, "unknown");
});

test("Antigravity history: only workspace, id and time are kept; NFD and NFC folders match", () => {
  const hits = parseAntigravityHistory([
    J({ display: "/model", timestamp: 1000, workspace: VAULT_NFD, conversationId: "old", type: "slash_command" }),
    J({ display: "/exit", timestamp: 2000, workspace: "/tmp/x", conversationId: null, type: "slash_command" }),
    J({ display: "fais X", timestamp: 5000, workspace: VAULT_NFC, conversationId: ID, type: null }),
    "{torn",
  ]);
  assert.equal(hits.length, 2);
  assert.ok(hits.every((h) => !("display" in h)));
  assert.equal(conversationFor(hits, VAULT_NFD, 4000), ID);
  // The last prompt of the folder is older than the process: a new agy, no conversation yet.
  assert.equal(conversationFor(hits, VAULT_NFC, 60_000), null);
  assert.equal(conversationFor(hits, "/elsewhere", 0), null);
});

test("Antigravity transcript: idle after a final answer, busy on a tool call, prompt without metadata", () => {
  const prompt = J({
    type: "USER_INPUT",
    status: "DONE",
    content: "<USER_REQUEST>\nRange l'Inbox\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is…\n</ADDITIONAL_METADATA>",
    created_at: "2026-12-15T16:09:58Z",
  });
  const call = J({ type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-hydrogen-high", tool_calls: [{ name: "read_file" }], created_at: "2026-12-15T16:10:02Z" });
  const result = J({ type: "GENERIC", status: "DONE", content: "file", created_at: "2026-12-15T16:10:14Z" });
  const answer = J({ type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-hydrogen-high", content: "C'est **fait**.", created_at: "2026-12-15T16:10:15Z" });

  const done = parseAntigravityTranscript([prompt, call, result, answer]);
  assert.equal(done.state, "idle");
  assert.equal(done.since, "2026-12-15T16:10:15.000Z");
  assert.equal(done.activity.prompt, "Range l'Inbox");
  assert.equal(done.activity.reply, "C'est fait.");
  assert.equal(done.activity.replyPartial, false);
  assert.equal(done.activity.model, "gemini-4-hydrogen-high");

  assert.equal(parseAntigravityTranscript([prompt, call]).state, "busy");
  assert.equal(parseAntigravityTranscript([prompt, call, result]).state, "busy");
  assert.equal(parseAntigravityTranscript([prompt]).state, "busy");
  assert.equal(parseAntigravityTranscript([prompt, J({ type: "PLANNER_RESPONSE", status: "WAITING", tool_calls: [{}] })]).state, "waiting");
  assert.equal(parseAntigravityTranscript([]).state, null);
  assert.equal(userRequest("sans balise"), "sans balise");
});

test("Antigravity sessions: joined by folder through history.jsonl; two terminals in one folder = ambiguous", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tb-agy-"));
  writeFileSync(join(dir, "history.jsonl"), J({ display: "x", timestamp: 5000, workspace: VAULT_NFC, conversationId: ID }) + "\n");
  const logs = join(dir, "brain", ID, ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(
    join(logs, "transcript.jsonl"),
    [
      J({ type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>go</USER_REQUEST>", created_at: "2026-12-15T16:00:00Z" }),
      J({ type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "run_command" }], created_at: "2026-12-15T16:00:01Z" }),
    ].join("\n") + "\n",
  );
  const one = await readAntigravitySessions([{ id: "t1", cwd: VAULT_NFD, startedAt: 4000 }], dir);
  const s = one.get("t1");
  assert.ok(s && s !== "ambiguous");
  assert.equal(s.id, ID);
  assert.equal(s.state, "busy");
  assert.equal(s.activity.prompt, "go");

  // Permission prompt: the transcript still says busy; a step of the database is 9 (another queued after it).
  mkdirSync(join(dir, "conversations"));
  const db = new DatabaseSync(join(dir, "conversations", `${ID}.db`));
  db.exec("CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)");
  db.exec("INSERT INTO steps VALUES (0, 14, 3, NULL), (1, 15, 3, NULL), (2, 132, 9, NULL), (3, 132, 1, NULL)");
  db.close();
  assert.equal(waitsForApproval(dir, ID), true);
  assert.equal(waitsForApproval(dir, "00000000-0000-0000-0000-000000000000"), null);
  const waiting = (await readAntigravitySessions([{ id: "t1", cwd: VAULT_NFD, startedAt: 4000 }], dir)).get("t1");
  assert.ok(waiting && waiting !== "ambiguous");
  assert.equal(waiting.state, "waiting");

  const two = await readAntigravitySessions(
    [
      { id: "t1", cwd: VAULT_NFC, startedAt: 4000 },
      { id: "t2", cwd: VAULT_NFD, startedAt: 4000 },
    ],
    dir,
  );
  assert.equal(two.get("t1"), "ambiguous");
  assert.equal(two.get("t2"), "ambiguous");

  // Only slash commands so far: the conversation exists, no transcript → idle.
  writeFileSync(join(dir, "history.jsonl"), J({ display: "/model", timestamp: 9000, workspace: "/projet", conversationId: "d54174b4-0966-452e-af82-95036892731e" }) + "\n");
  const fresh = (await readAntigravitySessions([{ id: "t4", cwd: "/projet", startedAt: 8000 }], dir)).get("t4");
  assert.ok(fresh && fresh !== "ambiguous");
  assert.equal(fresh.state, "idle");

  // agy just started (or `agy -c`), nothing typed yet: idle, no conversation.
  const none = (await readAntigravitySessions([{ id: "t3", cwd: "/ailleurs", startedAt: Date.parse("2026-12-15T16:25:04Z") }], dir)).get("t3");
  assert.ok(none && none !== "ambiguous");
  assert.equal(none.state, "idle");
  assert.equal(none.id, null);
  assert.equal(none.since, "2026-12-15T16:25:04.000Z");
});

test("Antigravity journals in Memory/Sessions are not closed sessions (rewritten at every turn)", () => {
  const name = "261215-170746_session-agytest-a0285aab.md";
  const agy = "---\nsource: antigravity\nsession_id: a0285aab-1459-46ea-a8fb-983d05a31f3a\n---\n\nSession Antigravity, dernier tour terminé le 2026-12-15 à 17:07 (NO_TOOL_CALL)\n";
  assert.equal(parseSessionLog(name, agy), null);
  const claude = "---\nsource: claude-code\nsession_id: 9f427019-aaaa\n---\n\nSession Claude Code terminée le 2026-12-15 à 11:48 (exit)\n- Dossier de travail : `/x`\n";
  assert.equal(parseSessionLog(name, claude)?.reason, "exit");
});

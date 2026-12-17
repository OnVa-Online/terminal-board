import { test } from "node:test";
import assert from "node:assert/strict";
import { parseClaudeTranscript } from "./collectors/claude.ts";
import { isInteractive, matchThreadsByTitle, parseCodexRollout, pickMeta } from "./collectors/codex.ts";
import { modelLabel, parseOpencodeMessages } from "./collectors/opencode.ts";
import { agentChild, isLauncher, parsePsLine } from "./collectors/processes.ts";
import { chunkLines, excerpt } from "./collectors/tail.ts";
import { WaitingStore, pickHookInput } from "./waiting.ts";
import { buildTerminal, trackSessions, withAgentSession, withClaudeDetail, type Tracked } from "./state.ts";
import type { RawTerminal, Terminal } from "./types.ts";

const J = (o: unknown) => JSON.stringify(o);
const user = (content: unknown, extra: object = {}) => J({ type: "user", timestamp: "2026-11-06T08:00:00.000Z", message: { role: "user", content }, ...extra });
const assistant = (content: unknown, stop: string, at = "2026-11-06T08:00:05.000Z", extra: object = {}) =>
  J({ type: "assistant", timestamp: at, message: { role: "assistant", content, stop_reason: stop }, ...extra });

test("excerpt: Markdown stripped, cut with an ellipsis", () => {
  assert.equal(excerpt("## Titre\n- les **serifs ronds** (`Cooper`)", 100), "Titre les serifs ronds (Cooper)");
  assert.equal(excerpt("abcdefghij", 5), "abcd…");
});

test("tail chunk: the first (partial) line is dropped unless the chunk starts the file", () => {
  assert.deepEqual(chunkLines('ial"}\n{"a":1}\n{"b":2}\n', false), ['{"a":1}', '{"b":2}']);
  assert.deepEqual(chunkLines('{"a":1}\n', true), ['{"a":1}']);
});

test("Claude transcript: real prompt, final reply after it; meta, commands, tool results and sidechains skipped", () => {
  const lines = [
    user("ancienne question"),
    assistant([{ type: "text", text: "ancienne réponse" }], "end_turn"),
    user("<local-command-caveat>…</local-command-caveat>", { isMeta: true }),
    user("<command-name>/model</command-name>"),
    user("This session is being continued from a previous conversation…", { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    user("Change la couleur du jour"),
    assistant([{ type: "text", text: "Now save the .af." }], "tool_use"),
    user([{ type: "tool_result", content: "ok" }]),
    assistant([{ type: "text", text: "sous-agent" }], "end_turn", "2026-11-06T08:00:06.000Z", { isSidechain: true }),
    assistant([{ type: "text", text: "La date est   maintenant en bleu." }], "end_turn", "2026-11-06T08:00:09.000Z"),
    J({ type: "last-prompt", sessionId: "x" }), // lastPrompt missing: must not crash
  ];
  const { value, needMore } = parseClaudeTranscript(lines);
  assert.equal(value.prompt, "Change la couleur du jour");
  assert.equal(value.reply, "La date est maintenant en bleu.");
  assert.equal(value.replyPartial, false);
  assert.equal(value.lastRecordAt, "2026-11-06T08:00:09.000Z");
  assert.equal(needMore, false);
});

test("Claude transcript: turn in progress → partial reply; no prompt in the window → read further", () => {
  const busy = parseClaudeTranscript([user("Fais le brouillon"), assistant([{ type: "text", text: "Je cherche la fiche." }], "tool_use")]).value;
  assert.equal(busy.reply, "Je cherche la fiche.");
  assert.equal(busy.replyPartial, true);
  const noPrompt = parseClaudeTranscript([assistant([{ type: "tool_use" }], "tool_use"), J({ type: "last-prompt", lastPrompt: "vieux prompt" })]);
  assert.equal(noPrompt.needMore, true);
  assert.equal(noPrompt.value.prompt, "vieux prompt");
  assert.equal(parseClaudeTranscript([], true).needMore, false);
});

test("Codex rollout: busy until task_complete; injected context is not a prompt", () => {
  const ev = (type: string, payload: object, at: string) => J({ timestamp: at, type: "event_msg", payload: { type, ...payload } });
  const msg = (role: string, text: string, at: string, phase?: string) =>
    J({ timestamp: at, type: "response_item", payload: { type: "message", role, phase, content: [{ type: "input_text", text }] } });
  const lines = [
    J({ type: "turn_context", payload: { model: "gpt-6.1-sol" } }),
    ev("task_started", {}, "2026-11-06T08:00:00Z"),
    msg("user", "# AGENTS.md instructions for /x", "2026-11-06T08:00:00Z"),
    msg("user", "comment faire l'appairage ?", "2026-11-06T08:00:01Z"),
    msg("assistant", "Je vérifie la procédure", "2026-11-06T08:00:02Z", "commentary"),
  ];
  const busy = parseCodexRollout(lines).value;
  assert.equal(busy.state, "busy");
  assert.equal(busy.activity.prompt, "comment faire l'appairage ?");
  assert.equal(busy.activity.replyPartial, true);
  assert.equal(busy.activity.model, "gpt-6.1-sol");
  const done = parseCodexRollout([...lines, ev("task_complete", { last_agent_message: "Pour connecter ton téléphone…" }, "2026-11-06T08:00:30Z")]).value;
  assert.equal(done.state, "idle");
  assert.equal(done.since, "2026-11-06T08:00:30Z");
  assert.equal(done.activity.reply, "Pour connecter ton téléphone…");
  assert.equal(done.activity.replyPartial, false);
});

test("Codex: guardian reviews and exec threads are not terminal sessions", () => {
  const meta = (payload: object) => pickMeta({ type: "session_meta", payload: { id: "a", cwd: "/x/", ...payload } })!;
  assert.equal(meta({}).cwd, "/x");
  assert.equal(isInteractive(meta({ originator: "codex-tui", source: "vscode", thread_source: "user" })), true);
  assert.equal(isInteractive(meta({ originator: "codex-tui", source: { subagent: { other: "guardian" } }, thread_source: "guardian_review" })), false);
  assert.equal(isInteractive(meta({ originator: "codex_exec", source: "exec", thread_source: "user" })), false);
});

test("OpenCode: newest message decides the state; model label", () => {
  const row = (type: string, data: object, t: number) => ({ type, data: J(data), time_created: t });
  const idle = parseOpencodeMessages([
    row("idle", { outcome: "succeeded" }, 3),
    row("assistant", { content: [{ type: "text", text: "Voici le SVG" }], time: { completed: 2 } }, 2),
    row("user", { text: "Generate an SVG" }, 1),
    row("user", { text: "older" }, 0),
  ]);
  assert.equal(idle.state, "idle");
  assert.equal(idle.activity.prompt, "Generate an SVG");
  assert.equal(idle.activity.reply, "Voici le SVG");
  assert.equal(parseOpencodeMessages([row("user", { text: "go" }, 5), row("idle", {}, 4)]).state, "busy");
  assert.equal(modelLabel('{"id":"qwen3.5:4b","providerID":"ollama"}'), "ollama · qwen3.5:4b");
});

test("ps line: pid, start time, short command", () => {
  const [pid, info] = parsePsLine("  4321 Fri Nov  6 08:22:01 2026 /opt/homebrew/bin/codex --yolo")!;
  assert.equal(pid, 4321);
  assert.equal(info.command, "codex --yolo");
  assert.equal(new Date(info.startedAt!).getHours(), 8);
});

test("launcher: the agent child of the foreground group stands for the terminal", () => {
  // ps -o pid=,pgid=,lstart=,command= -t ttys002 (17/11: OpenCode started from the ollama menu).
  const ps = [
    "31582 31582 Mon Nov 16 08:02:42 2026 /usr/bin/login -flp max /bin/bash --noprofile --norc -c exec -l /bin/zsh",
    "31583 31583 Mon Nov 16 08:02:42 2026 -/bin/zsh",
    "41165 41165 Tue Nov 17 10:52:50 2026 ollama",
    "42787 41165 Tue Nov 17 10:58:29 2026 /opt/homebrew/bin/opencode --standalone",
  ].join("\n");
  const child = agentChild(ps, 41165)!;
  assert.equal(child.command, "opencode --standalone");
  assert.equal(new Date(child.startedAt!).getMinutes(), 58);
  // Menu only, another group, or a non-agent child: nothing.
  assert.equal(agentChild(ps.split("\n").slice(0, 3).join("\n"), 41165), null);
  assert.equal(agentChild(ps, 31583), null);
  assert.equal(agentChild("41165 41165 Tue Nov 17 10:52:50 2026 ollama\n42790 41165 Tue Nov 17 10:59:00 2026 ollama runner --model x", 41165), null);
  assert.equal(isLauncher({ command: "ollama launch opencode", startedAt: null }), true);
  assert.equal(isLauncher({ command: "opencode", startedAt: null }), false);
  assert.equal(isLauncher(null), false);
});

test("hook input: only Notification, valid session id, three fields kept", () => {
  assert.equal(pickHookInput({ hook_event_name: "Stop", session_id: "1f8c1ea5-4efb" }), null);
  assert.equal(pickHookInput({ session_id: "../../etc" }), null);
  assert.deepEqual(pickHookInput({ hook_event_name: "Notification", session_id: "1f8c1ea5-4efb", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash", transcript_path: "/x" }), {
    sessionId: "1f8c1ea5-4efb",
    kind: "permission_prompt",
    message: "Claude needs your permission to use Bash",
  });
});

test("waiting: set by permission_prompt (not idle_prompt), cleared once the session moves on", () => {
  const store = new WaitingStore();
  const t0 = new Date("2026-11-06T08:00:00.000Z");
  assert.equal(store.notify({ sessionId: "s1", kind: "idle_prompt", message: null }, t0), false);
  assert.equal(store.notify({ sessionId: "s1", kind: "permission_prompt", message: "Bash" }, t0), true);
  const before = { lastRecordAt: "2026-11-06T07:59:59.000Z", statusUpdatedAt: "2026-11-06T07:59:58.000Z", status: "busy" };
  assert.equal(store.get("s1", before, t0)?.kind, "permission_prompt");
  // A record written just around the notification (async transcript write) does not clear it.
  assert.ok(store.get("s1", { ...before, lastRecordAt: "2026-11-06T08:00:00.500Z" }, t0));
  // The tool result after approval does.
  assert.equal(store.get("s1", { ...before, lastRecordAt: "2026-11-06T08:00:12.000Z" }, t0), null);
  assert.equal(store.get("s1", before, t0), null, "stays cleared");
  store.notify({ sessionId: "s2", kind: "elicitation_dialog", message: null }, t0);
  assert.equal(store.get("s2", { lastRecordAt: null, statusUpdatedAt: "2026-11-06T08:00:20.000Z", status: "idle" }, t0), null);
});

const raw = (id: string, name: string, cwd = "/Users/me/Sites/a", pid = 100): RawTerminal => ({ id, name, cwd, tty: "/dev/ttys001", pid });

test("terminal: codex and opencode are agents; their session is joined or flagged", () => {
  const codex = buildTerminal(raw("1", "⠋ codex"), null, "codex", "P");
  assert.equal(codex.agent, "codex");
  assert.equal(codex.state, "unknown");
  const joined = withAgentSession(codex, { id: "r1", path: "/r", state: "busy", since: "x", activity: { prompt: "p", promptAt: null, reply: null, replyAt: null, replyPartial: false, model: null } }, "rollout");
  assert.equal(joined.state, "busy");
  assert.equal(joined.sessionId, "r1");
  assert.match(withAgentSession(codex, "ambiguous", "rollout").sessionNote!, /plusieurs sessions Codex/);
  assert.equal(buildTerminal(raw("2", "opencode"), null, "opencode", null).agent, "opencode");
});

test("terminal: hook waiting wins over the registry state", () => {
  const t = buildTerminal(raw("1", "◐ T"), { sessionId: "s1", cwd: "/x", status: "busy", statusUpdatedAt: null, remoteControl: false, jobId: null }, "claude", "P");
  const w = withClaudeDetail(t, null, { since: "2026-11-06T08:00:00.000Z", kind: "permission_prompt", message: null });
  assert.equal(w.state, "waiting");
  assert.equal(w.stateSource, "hook");
  const reg = buildTerminal(raw("1", "◐ T"), { sessionId: "s1", cwd: "/x", status: "waiting", statusUpdatedAt: null, remoteControl: false, jobId: null }, "claude", "P");
  assert.equal(reg.state, "waiting");
});

test("closed: a Codex session closes when Codex exits; an unjoined reading closes nothing", () => {
  const codex = (session: string | null): Terminal => {
    const t = buildTerminal(raw("1", "codex"), null, "codex", "P");
    return session ? { ...t, sessionId: session } : t;
  };
  let tracked: Tracked = new Map();
  const closed = [];
  for (const r of [[codex("r1")], [codex(null)], [codex("r1")], [buildTerminal(raw("1", "zsh"), null, "zsh", "P")]]) {
    const res = trackSessions(tracked, r);
    tracked = res.tracked;
    closed.push(...res.closed);
  }
  assert.deepEqual(closed.map((c) => c.sessionId), ["r1"]);
});

test("codex: terminals sharing a folder are joined by the thread name in their title", () => {
  const cwd = "/Users/x/Sites/Site démo architecte";
  const threads = [
    { id: "a", cwd, name: "Planifier le site démo architectes" },
    { id: "b", cwd, name: "Commencer la copie du site" },
    { id: "c", cwd: "/elsewhere", name: "Commencer la copie du site" },
    { id: "d", cwd: "/Users/x/o", name: "Auditer le projet avant mise en\u000033f7" },
  ];
  const m = matchThreadsByTitle(
    [
      { id: "t1", cwd, title: "Planifier le site démo architectes | Site démo architecte" },
      { id: "t2", cwd, title: "⠋ Commencer la copie du site | Site démo architecte" },
      { id: "t3", cwd, title: "codex" },
      { id: "t4", cwd: "/Users/x/o", title: "Auditer le projet avant mise en33f7 | o" },
    ],
    threads,
  );
  assert.deepEqual([...m].sort(), [["t1", "a"], ["t2", "b"], ["t4", "d"]]);
  // Same name twice (two threads, or two terminals): no guessing.
  const dup = [...threads, { id: "e", cwd, name: "Commencer la copie du site" }];
  assert.equal(matchThreadsByTitle([{ id: "t2", cwd, title: "Commencer la copie du site | Site démo architecte" }], dup).size, 0);
  const twice = matchThreadsByTitle(
    [
      { id: "t1", cwd, title: "Commencer la copie du site | Site démo architecte" },
      { id: "t2", cwd, title: "Commencer la copie du site | Site démo architecte" },
    ],
    threads,
  );
  assert.equal(twice.size, 0);
});

test("Codex rollout: task start outside the window but activity in it → busy", () => {
  const tool = J({ timestamp: "2026-11-08T19:26:49Z", type: "response_item", payload: { type: "custom_tool_call", name: "x" } });
  const done = J({ timestamp: "2026-11-08T19:27:00Z", type: "event_msg", payload: { type: "task_complete" } });
  const cut = parseCodexRollout([tool]);
  assert.equal(cut.value.state, "busy");
  assert.equal(cut.value.since, null);
  assert.equal(cut.needMore, true); // still widens to look for the real start
  assert.equal(parseCodexRollout([tool, done]).value.state, "idle");
  assert.equal(parseCodexRollout([J({ type: "turn_context", payload: { model: "m" } })], true).value.state, null);
});

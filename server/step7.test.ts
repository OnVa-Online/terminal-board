import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usageSummary } from "./usagebook.ts";
import { UsageScanner, claudeRequest, codexStep, costOf, priceOf, type Prices, type Request } from "./collectors/usage.ts";

const prices: Prices = {
  checked: "2026-11-08",
  eurPerUsd: null,
  rateDate: null,
  webSearchPer1k: 10,
  models: {
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8, fast: 2 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2, long: { above: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } },
    "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, long: { above: 272000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 } },
  },
};
const req = (r: Partial<Request>): Request => ({ model: "gpt-6.1-sol", input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, prompt: 0, fast: false, webSearches: 0, ...r });
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("prices: exact id, else the longest prefix; unknown model has no price", () => {
  assert.equal(priceOf(prices, "claude-opus-5-5-20261001"), prices.models["claude-opus-5-5"]);
  assert.equal(priceOf(prices, "codex-auto-review"), null);
  assert.equal(costOf(req({ model: "codex-auto-review", output: 10 }), prices), null);
});

test("Codex: counters are nested (cached ⊂ input, reasoning ⊂ output), one session ≈ 1,16 $ not 13 $", () => {
  const info = (input: number, cached: number, output: number) => ({
    total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 4399 },
    last_token_usage: { input_tokens: 142079 },
  });
  const { request } = codexStep(null, info(6357459, 6248832, 31799), "gpt-6.1-sol");
  assert.equal(request!.input, 108627);
  assert.equal(request!.cacheRead, 6248832);
  close(costOf(request!, prices)!, (108627 * 2 + 6248832 * 0.1 + 31799 * 10) / 1e6);
});

test("Codex: repeated token_count adds nothing; a drop (resume) restarts the count", () => {
  const info = (input: number, output: number, last = 1000) => ({ total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output }, last_token_usage: { input_tokens: last } });
  const a = codexStep(null, info(1000, 10), "m");
  const b = codexStep(a.total, info(1000, 10), "m");
  assert.equal(b.request, null);
  const c = codexStep(b.total, info(3000, 30, 2000), "m");
  assert.equal(c.request!.input, 2000);
  assert.equal(c.request!.output, 20);
  assert.equal(c.request!.prompt, 2000);
  const d = codexStep(c.total, info(500, 5), "m");
  assert.equal(d.request!.input, 500);
  // Long context is decided per request: 300 k prompt on gpt-6.1-sol.
  close(costOf(req({ input: 300_000, prompt: 300_000 }), prices)!, 300_000 * 4 / 1e6);
});

test("Claude: cache writes split 5 min / 1 h, fast mode, web search, long prompt on Haiku", () => {
  const line = (usage: object, model = "claude-opus-5-5") => ({ type: "assistant", timestamp: "2026-11-08T10:00:00Z", cwd: "/x", message: { id: "msg_1", model, usage } });
  const hit = claudeRequest(line({ input_tokens: 2, cache_creation_input_tokens: 578, cache_read_input_tokens: 112318, output_tokens: 114, cache_creation: { ephemeral_1h_input_tokens: 578, ephemeral_5m_input_tokens: 0 } }))!;
  assert.equal(hit.request.cacheWrite1h, 578);
  assert.equal(hit.request.cacheWrite, 0);
  close(costOf(hit.request, prices)!, (2 * 4 + 578 * 8 + 112318 * 0.2 + 114 * 20) / 1e6);
  const fast = claudeRequest(line({ input_tokens: 1000, output_tokens: 100, speed: "fast", server_tool_use: { web_search_requests: 2 } }))!;
  close(costOf(fast.request, prices)!, ((1000 * 4 + 100 * 20) / 1e6) * 2 + 0.02);
  const long = claudeRequest(line({ input_tokens: 150_000, output_tokens: 10 }, "claude-haiku-5-5"))!;
  close(costOf(long.request, prices)!, (150_000 * 0.5 + 10 * 2.5) / 1e6);
  assert.equal(claudeRequest({ type: "assistant", message: { id: "x", model: "<synthetic>", usage: { output_tokens: 3 } } }), null);
  assert.equal(claudeRequest({ type: "user", message: { id: "x", model: "m", usage: { output_tokens: 3 } } }), null);
});

test("scanner: whole files then new bytes only, last line of a message wins, totals by day, agent and project", async () => {
  const root = mkdtempSync(join(tmpdir(), "tb-usage-"));
  const claudeDir = join(root, "claude");
  const codexRoot = join(root, "codex");
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const codexDir = join(codexRoot, String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate()));
  mkdirSync(join(claudeDir, "-x", "s1", "subagents"), { recursive: true });
  mkdirSync(codexDir, { recursive: true });
  const at = now.toISOString();
  const cl = (id: string, out: number) => JSON.stringify({ type: "assistant", timestamp: at, cwd: "/p/a", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1000, output_tokens: out } } }) + "\n";
  writeFileSync(join(claudeDir, "-x", "s1.jsonl"), cl("m1", 10) + cl("m1", 100) + '{"type":"user","message":{"content":"secret"}}\n');
  writeFileSync(join(claudeDir, "-x", "s1", "subagents", "agent-a.jsonl"), cl("m2", 0));
  const cx = (o: object) => JSON.stringify({ timestamp: at, ...o }) + "\n";
  const rollout = join(codexDir, "rollout-x-t1.jsonl");
  writeFileSync(
    rollout,
    cx({ type: "session_meta", payload: { id: "t1", cwd: "/p/b" } }) +
      cx({ type: "turn_context", payload: { model: "gpt-6.1-sol" } }) +
      cx({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 2000, cached_input_tokens: 1000, output_tokens: 50 }, last_token_usage: { input_tokens: 2000 } } } }),
  );
  const scanner = new UsageScanner(prices, { claude: claudeDir, codex: codexRoot });
  await scanner.refresh(now, true);
  const s1 = scanner.sessions().get("s1")!;
  assert.equal(s1.tokens, 1100 + 1000);
  close(s1.cost, (1000 * 4 + 100 * 20 + 1000 * 4) / 1e6);
  close(scanner.sessions().get("t1")!.cost, (1000 * 2 + 1000 * 0.1 + 50 * 10) / 1e6);
  // A torn last line is read again once complete.
  appendFileSync(rollout, '{"timestamp":"' + at + '","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":3000,"cached_input_tokens":1000,"output_tokens":60}');
  await scanner.refresh(now, true);
  assert.equal(scanner.sessions().get("t1")!.tokens, 2050);
  appendFileSync(rollout, ',"last_token_usage":{"input_tokens":1000}}}}\n');
  await scanner.refresh(now, true);
  assert.equal(scanner.sessions().get("t1")!.tokens, 3060);
  const days = scanner.days((cwd) => (cwd === "/p/a" ? "A" : null));
  const sum = usageSummary(days, now, prices, () => "client", { error: null, scannedAt: now.toISOString() });
  assert.equal(sum.today.tokens, 2100 + 3060);
  assert.deepEqual(sum.byAgent.map((a) => a.agent).sort(), ["claude", "codex"]);
  assert.deepEqual(sum.byProject.map((p) => p.project).sort(), ["A", null].sort());
  assert.equal(sum.byProject.find((p) => p.project === "A")!.nature, "client");
});

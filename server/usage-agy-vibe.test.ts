import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBuckets, usagePeriods, usageSummary } from "./usagebook.ts";
import { UsageScanner, antigravityRequest, costOf, vibeRequest, type Prices } from "./collectors/usage.ts";

// 17/12/2026: AI cost of Antigravity (transcript steps) and Mistral Vibe (vault hook's post_llm lines).

const prices: Prices = {
  checked: "2026-12-17",
  eurPerUsd: null,
  rateDate: null,
  webSearchPer1k: 10,
  models: {
    "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.5 },
    "zai-glm-5-3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0.15 },
    local: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
};
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

test("antigravity: input excludes the cache, priced by prefix (-high), other steps ignored", () => {
  const hit = antigravityRequest({ type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-high", status: "DONE", step_index: 4, created_at: "2026-12-15T16:00:07Z", input_tokens: 3506, cache_read_tokens: 11773, output_tokens: 179, content: "secret", thinking: "secret" })!;
  assert.equal(hit.step, 4);
  assert.equal(hit.request.input, 3506);
  assert.equal(hit.request.cacheRead, 11773);
  assert.equal(hit.request.prompt, 3506 + 11773);
  assert.ok(!JSON.stringify(hit).includes("secret"));
  close(costOf(hit.request, prices)!, (3506 * 1.5 + 11773 * 0.075 + 179 * 7.5) / 1e6);
  assert.equal(antigravityRequest({ type: "USER_INPUT", content: "x", input_tokens: 5 }), null);
  assert.equal(antigravityRequest({ type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-high", status: "CANCELED" }), null);
});

test("vibe: cached and written input are part of input, the free model is priced at the API rate, local is 0", () => {
  const hit = vibeRequest({ at: "2026-12-17T08:59:59Z", session_id: "s", cwd: "/p/a/", model: "zai-glm-5-3-flash-vibe-free", sub: false, input: 1200, cached: 1000, cache_write: 50, output: 80, reasoning: 5 })!;
  assert.equal(hit.request.input, 150);
  assert.equal(hit.request.cacheRead, 1000);
  assert.equal(hit.request.cacheWrite, 50);
  assert.equal(hit.cwd, "/p/a");
  close(costOf(hit.request, prices)!, (150 * 0.15 + 1000 * 0.03 + 50 * 0.15 + 80 * 0.5) / 1e6);
  assert.equal(costOf(vibeRequest({ model: "local", input: 5000, output: 100 })!.request, prices), 0);
  // Inconsistent counters never go negative.
  assert.equal(vibeRequest({ model: "local", input: 10, cached: 50, output: 0 })!.request.input, 0);
  assert.equal(vibeRequest({ model: "local", input: 0, output: 0 }), null);
});

test("scanner: Antigravity by conversation (folder from history.jsonl), Vibe by root session, new bytes only, buckets by agent", async () => {
  const root = mkdtempSync(join(tmpdir(), "tb-usage-agy-"));
  const now = new Date();
  const at = now.toISOString();
  const agy = join(root, "agy");
  const conv = "ed96d972-ea29-4d0e-90c0-c08d5f2eabd8";
  const logs = join(agy, "brain", conv, ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(agy, "history.jsonl"), JSON.stringify({ display: "secret prompt", workspace: "/p/a", conversationId: conv, timestamp: Date.now() }) + "\n");
  const step = (i: number, out: number) => JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-hydrogen-high", status: "DONE", step_index: i, created_at: at, input_tokens: 1000, cache_read_tokens: 0, output_tokens: out, content: "secret" }) + "\n";
  const transcript = join(logs, "transcript.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "USER_INPUT", step_index: 0, content: "secret" }) + "\n" + step(1, 10));
  const vibe = join(root, "vibe");
  mkdirSync(vibe);
  const vl = (o: object) => JSON.stringify({ at, session_id: "v1", cwd: "/p/b", model: "zai-glm-5-3-flash-vibe-free", sub: false, cached: 0, cache_write: 0, reasoning: 0, ...o }) + "\n";
  const vfile = join(vibe, "v1.jsonl");
  writeFileSync(vfile, vl({ input: 100, output: 1 }));
  writeFileSync(join(vibe, "bad name.jsonl"), vl({ input: 999, output: 0 }));

  const scanner = new UsageScanner(prices, { claude: join(root, "none"), codex: join(root, "none"), antigravity: agy, vibe });
  await scanner.refresh(now, true);
  assert.equal(scanner.sessions().get(conv)!.tokens, 1010);
  assert.equal(scanner.sessions().get("v1")!.tokens, 101);
  // New lines: a step written again keeps one entry; a torn last line waits.
  appendFileSync(transcript, step(1, 20) + step(2, 5));
  appendFileSync(vfile, vl({ input: 200, output: 2, sub: true }) + '{"at":"' + at + '","input":7');
  await scanner.refresh(now, true);
  assert.equal(scanner.sessions().get(conv)!.tokens, 1020 + 1005);
  assert.equal(scanner.sessions().get("v1")!.tokens, 101 + 202);
  const days = scanner.days((cwd) => (cwd === "/p/a" ? "A" : cwd === "/p/b" ? "B" : null));
  const rows = days.get([...days.keys()][0])!;
  assert.deepEqual(rows.map((r) => [r.agent, r.project, r.model]).sort(), [
    ["antigravity", "A", "gemini-4-hydrogen-high"],
    ["vibe", "B", "zai-glm-5-3-flash-vibe-free"],
  ]);
  assert.ok(!JSON.stringify(rows).includes("secret"));
  // Day files accept the new agents (read back), totals per agent.
  assert.equal(readBuckets(JSON.parse(JSON.stringify({ v: 1, rows })))!.length, 2);
  const sum = usageSummary(days, now, prices, () => null, { error: null, scannedAt: at });
  assert.deepEqual(sum.byAgent.map((a) => a.agent).sort(), ["antigravity", "vibe"]);
  const p = usagePeriods(days, now, prices, "idle");
  assert.equal(p.totals.day.antigravity.tokens, 2025);
  assert.equal(p.totals.day.vibe.tokens, 303);
  assert.equal(p.totals.day.claude.tokens, 0);
  assert.ok(p.since.antigravity && p.since.vibe);
  assert.ok(readFileSync(transcript, "utf8").includes("secret")); // source untouched
});

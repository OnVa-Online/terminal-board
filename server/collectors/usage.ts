import { createReadStream, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import { dayOf, mondayOf } from "../timelog.ts";
import { parseAntigravityHistory } from "./antigravity.ts";
import type { TokenCost, UsageAgent, UsageState } from "../types.ts";

/**
 * Step 7: tokens of each Claude Code and Codex session, and what they would
 * cost at standard API rates (config/prices.json, kept by hand).
 *
 * Every Claude transcript (~/.claude/projects/<dir>/<session>.jsonl and
 * <session>/subagents/*.jsonl) and Codex rollout written since Monday (and
 * since yesterday, for the day files) is read in full once, then only its new
 * bytes (offset per file, in memory). Only lines that carry usage are parsed;
 * from them only the model, the counters, the message id, the time and the
 * folder are kept, in memory. No text is kept or written.
 *
 * 17/12/2026, Antigravity and Mistral Vibe, same rules (counters, model, time, folder):
 * - Antigravity: `brain/<conversation>/.system_generated/logs/transcript.jsonl`, from the
 *   `PLANNER_RESPONSE` steps only `model`, `input_tokens`, `cache_read_tokens`,
 *   `output_tokens`, `created_at` and `step_index` (never `content` nor `thinking`). Folder:
 *   `workspace` of `history.jsonl`, joined by `conversationId` (only these two fields kept).
 * - Vibe: `~/.vibe/vault-log/usage/<session>.jsonl`, one line of counters per model
 *   response, written by the vault hook (`.tools/vibe-hook.sh`, `post_llm`; no text).
 *
 * Step 9c: `days()` groups the requests into day buckets (agent, project,
 * model, rate class, counters); usagebook.ts writes the finished days to
 * ~/.terminal-board/usage/ (counters only). A scanner made with `all: true`
 * reads every file still on disk once, to rebuild the missing days.
 */

// ---------- prices ----------

type Rates = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number };
export type Price = Rates & { long?: Rates & { above: number }; fast?: number };
export type Prices = {
  checked: string | null;
  webSearchPer1k: number;
  models: Record<string, Price>;
  /** Step 9c: fixed EUR per USD rate and the day of the quote (kept by hand, no network call). */
  eurPerUsd: number | null;
  rateDate: string | null;
};

export function loadPrices(path = config.pricesFile): Prices {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Prices>;
    const rate = typeof raw.eurPerUsd === "number" && raw.eurPerUsd > 0 && Number.isFinite(raw.eurPerUsd) ? raw.eurPerUsd : null;
    return {
      checked: raw.checked ?? null,
      webSearchPer1k: raw.webSearchPer1k ?? 0,
      models: raw.models ?? {},
      eurPerUsd: rate,
      rateDate: rate && typeof raw.rateDate === "string" ? raw.rateDate : null,
    };
  } catch (e) {
    console.warn(`[usage] price table not read (${(e as Error).message})`);
    return { checked: null, webSearchPer1k: 0, models: {}, eurPerUsd: null, rateDate: null };
  }
}

/** Exact id, else the longest key the id starts with ("claude-opus-4-7-2026…" → "claude-opus-4-7"). */
export function priceOf(prices: Prices, model: string): Price | null {
  if (prices.models[model]) return prices.models[model];
  let best: string | null = null;
  for (const k of Object.keys(prices.models)) if (model.startsWith(k) && (!best || k.length > best.length)) best = k;
  return best ? prices.models[best] : null;
}

/** One API request, counters split so that each part has its own rate. */
export type Request = {
  model: string;
  /** Uncached input. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  output: number;
  /** Whole prompt of the request (decides the long-context rate). */
  prompt: number;
  fast: boolean;
  webSearches: number;
};

export const tokensOf = (r: Request) => r.input + r.cacheRead + r.cacheWrite + r.cacheWrite1h + r.output;

/** USD at API rates, null when the model has no price. */
export function costOf(r: Request, prices: Prices): number | null {
  const p = priceOf(prices, r.model);
  if (!p) return null;
  const rates: Rates = p.long && r.prompt > p.long.above ? p.long : p;
  const usd =
    (r.input * rates.input +
      r.cacheRead * rates.cacheRead +
      r.cacheWrite * rates.cacheWrite +
      r.cacheWrite1h * (rates.cacheWrite1h ?? rates.cacheWrite) +
      r.output * rates.output) /
    1e6;
  return usd * (r.fast ? (p.fast ?? 1) : 1) + (r.webSearches * prices.webSearchPer1k) / 1000;
}

// ---------- parsing ----------

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);

export type ClaudeHit = { id: string; at: string; cwd: string | null; request: Request };

/** An assistant line of a Claude transcript → its request (null for other lines and synthetic messages). */
export function claudeRequest(o: Record<string, unknown>): ClaudeHit | null {
  if (o.type !== "assistant") return null;
  const m = obj(o.message);
  const u = obj(m?.usage);
  if (!m || !u || typeof m.id !== "string" || typeof m.model !== "string" || m.model.startsWith("<")) return null;
  // Writes split by TTL (5 min / 1 h); older lines without the split: all 5 min.
  const creation = obj(u.cache_creation);
  const write1h = creation ? num(creation.ephemeral_1h_input_tokens) : 0;
  const write5m = creation ? num(creation.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens);
  const request: Request = {
    model: m.model,
    input: num(u.input_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: write5m,
    cacheWrite1h: write1h,
    output: num(u.output_tokens),
    prompt: 0,
    fast: u.speed === "fast",
    webSearches: num(obj(u.server_tool_use)?.web_search_requests),
  };
  request.prompt = request.input + request.cacheRead + request.cacheWrite + request.cacheWrite1h;
  if (tokensOf(request) === 0) return null;
  return { id: m.id, at: typeof o.timestamp === "string" ? o.timestamp : "", cwd: typeof o.cwd === "string" ? o.cwd : null, request };
}

type Totals = { input: number; cached: number; write: number; output: number };
const totalsOf = (v: unknown): Totals | null => {
  const t = obj(v);
  if (!t) return null;
  return { input: num(t.input_tokens), cached: num(t.cached_input_tokens), write: num(t.cache_write_input_tokens), output: num(t.output_tokens) };
};

/**
 * One Codex `token_count` event → the request it adds, from the step of the
 * cumulative `total_token_usage` (events repeat; a drop means a resumed
 * session that restarted its count). Codex counters are nested: cached and
 * written input are part of `input_tokens`, reasoning is part of `output_tokens`.
 */
export function codexStep(prev: Totals | null, info: Record<string, unknown>, model: string): { request: Request | null; total: Totals | null } {
  const total = totalsOf(info.total_token_usage);
  if (!total) return { request: null, total: prev };
  const reset = !prev || total.input < prev.input || total.output < prev.output;
  const base = reset ? { input: 0, cached: 0, write: 0, output: 0 } : prev;
  const d = { input: total.input - base.input, cached: Math.max(0, total.cached - base.cached), write: Math.max(0, total.write - base.write), output: total.output - base.output };
  if (d.input + d.output === 0) return { request: null, total };
  const cached = Math.min(d.cached, d.input);
  const write = Math.min(d.write, d.input - cached);
  const last = totalsOf(info.last_token_usage);
  return {
    total,
    request: {
      model,
      input: d.input - cached - write,
      cacheRead: cached,
      cacheWrite: write,
      cacheWrite1h: 0,
      output: d.output,
      prompt: last?.input ?? d.input,
      fast: false,
      webSearches: 0,
    },
  };
}

/** Step of an Antigravity transcript with counters → its request. `input_tokens` excludes the cache (checked 17/12). */
export function antigravityRequest(o: Record<string, unknown>): { step: number | null; at: string; request: Request } | null {
  if (o.type !== "PLANNER_RESPONSE" || typeof o.model !== "string" || !o.model) return null;
  const request: Request = {
    model: o.model,
    input: num(o.input_tokens),
    cacheRead: num(o.cache_read_tokens),
    cacheWrite: 0,
    cacheWrite1h: 0,
    output: num(o.output_tokens),
    prompt: 0,
    fast: false,
    webSearches: 0,
  };
  request.prompt = request.input + request.cacheRead;
  if (tokensOf(request) === 0) return null;
  return { step: typeof o.step_index === "number" ? o.step_index : null, at: typeof o.created_at === "string" ? o.created_at : "", request };
}

/**
 * Line of the Vibe hook (one model response) → its request. Vibe counters are nested
 * like Codex's: cached and written input are part of `input`, reasoning of `output`.
 */
export function vibeRequest(o: Record<string, unknown>): { at: string; cwd: string | null; request: Request } | null {
  const total = num(o.input);
  const cached = Math.min(num(o.cached), total);
  const write = Math.min(num(o.cache_write), total - cached);
  const request: Request = {
    model: typeof o.model === "string" && o.model ? o.model : "inconnu",
    input: total - cached - write,
    cacheRead: cached,
    cacheWrite: write,
    cacheWrite1h: 0,
    output: num(o.output),
    prompt: total,
    fast: false,
    webSearches: 0,
  };
  if (tokensOf(request) === 0) return null;
  const cwd = typeof o.cwd === "string" && o.cwd ? o.cwd.normalize("NFC").replace(/\/+$/, "") || "/" : null;
  return { at: typeof o.at === "string" ? o.at : "", cwd, request };
}

// ---------- scanner ----------

const zero = (): TokenCost => ({ tokens: 0, cost: 0, unpriced: 0 });
function add(to: TokenCost, from: TokenCost) {
  to.tokens += from.tokens;
  to.cost += from.cost;
  to.unpriced += from.unpriced;
}

export type Agent = UsageAgent;
/** Folders read; an agent without a folder is not read (tests). */
export type UsageDirs = { claude: string; codex: string; antigravity?: string; vibe?: string };
const defaultDirs = (): UsageDirs => ({ claude: config.claudeProjectsDir, codex: config.codexSessionsDir, antigravity: config.antigravityDir, vibe: config.vibeUsageDir });
/** What a request adds to a day bucket. */
export type Counters = { input: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number; output: number; webSearches: number };
const COUNTERS: (keyof Counters)[] = ["input", "cacheRead", "cacheWrite", "cacheWrite1h", "output", "webSearches"];

/**
 * Step 9c: the requests of one day with the same agent, project, model and rate class, summed.
 * `long`: prompt above the long-context threshold of the price table when it was read; `fast`: Claude fast mode.
 * Counters only: no text, no message id, no path.
 */
export type UsageBucket = Counters & { agent: Agent; project: string | null; model: string; long: boolean; fast: boolean; requests: number };

/** Tokens and cost of a bucket, priced now (a change of the price table applies to the past too). */
export function bucketCost(b: UsageBucket, prices: Prices): TokenCost {
  const tokens = b.input + b.cacheRead + b.cacheWrite + b.cacheWrite1h + b.output;
  const usd = costOf({ ...b, prompt: b.long ? Number.MAX_SAFE_INTEGER : 0 }, prices);
  return usd === null ? { tokens, cost: 0, unpriced: tokens } : { tokens, cost: usd, unpriced: 0 };
}

export function addBucket(list: UsageBucket[], b: Omit<UsageBucket, "requests"> & { requests?: number }) {
  const same = list.find((x) => x.agent === b.agent && x.project === b.project && x.model === b.model && x.long === b.long && x.fast === b.fast);
  if (!same) {
    list.push({ ...b, requests: b.requests ?? 1 });
    return;
  }
  for (const k of COUNTERS) same[k] += b[k];
  same.requests += b.requests ?? 1;
}

/** One priced request, reduced to what the totals need. */
type Entry = { file: string; day: string; cwd: string | null; model: string; cost: TokenCost; long: boolean; fast: boolean; counters: Counters };

type ClaudeFile = { kind: "claude"; offset: number; mtimeMs: number; session: string; cwd: string | null; ids: Set<string> };
type CodexFile = {
  kind: "codex";
  offset: number;
  mtimeMs: number;
  session: string | null;
  cwd: string | null;
  model: string;
  prev: Totals | null;
  entries: Entry[];
};
/** Antigravity transcript (session = conversation id) or Vibe hook file (session = root session id). */
type StepFile = { kind: "antigravity" | "vibe"; offset: number; mtimeMs: number; session: string; lines: number; entries: Map<number, Entry> };
type FileState = ClaudeFile | CodexFile | StepFile;
type Found = { kind: "claude" | "codex" | "antigravity" | "vibe"; path: string; session?: string };
const SAFE_ID = /^[0-9A-Za-z-]{1,80}$/;

const CHUNK = 8 * 1024 * 1024;
const pad = (n: number) => String(n).padStart(2, "0");

export class UsageScanner {
  private prices: Prices;
  private files = new Map<string, FileState>();
  /** Claude requests by message id, across files (a resumed session can copy earlier lines). */
  private claude = new Map<string, Entry>();
  private busy = false;
  private lastAt = 0;
  private error: string | null = null;
  private scannedAt: string | null = null;

  private dirs: UsageDirs;
  /** Antigravity conversation id → folder (history.jsonl), read at each refresh. */
  private agyWorkspace = new Map<string, string>();
  /** Step 9c: every file still on disk (history), not only this week's. */
  private all: boolean;

  constructor(prices?: Prices, dirs: UsageDirs = defaultDirs(), opts: { all?: boolean } = {}) {
    this.prices = prices ?? loadPrices();
    this.dirs = dirs;
    this.all = opts.all ?? false;
  }

  /** Files modified before this are not read: Monday, or yesterday on a Monday (its day file is written from this scan). */
  scopeStart(now: Date): Date {
    if (this.all) return new Date(0);
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const monday = mondayOf(now);
    return yesterday < monday ? yesterday : monday;
  }

  /** The last refresh read every file without an error. */
  get complete(): boolean {
    return this.scannedAt !== null && this.error === null;
  }

  /** Re-reads the new bytes of every file written this week. Never overlaps itself. */
  async refresh(now = new Date(), force = false): Promise<boolean> {
    if (this.busy || (!force && Date.now() - this.lastAt < config.usageRefreshMs)) return false;
    this.busy = true;
    try {
      const since = this.scopeStart(now).getTime();
      const found: Found[] = [...(await this.claudeFiles()), ...(await this.codexFiles(now)), ...(await this.antigravityFiles()), ...(await this.vibeFiles())];
      if (this.dirs.antigravity) await this.readAgyHistory(this.dirs.antigravity);
      const keep = new Set<string>();
      for (const f of found) {
        const st = await stat(f.path).catch(() => null);
        if (!st || st.mtimeMs < since) continue;
        keep.add(f.path);
        let state = this.files.get(f.path);
        if (state && st.size < state.offset) {
          this.forget(f.path);
          state = undefined;
        }
        if (!state) {
          state = f.kind === "claude"
            ? { kind: "claude", offset: 0, mtimeMs: 0, session: f.session!, cwd: null, ids: new Set() }
            : f.kind === "codex"
              ? { kind: "codex", offset: 0, mtimeMs: 0, session: null, cwd: null, model: "", prev: null, entries: [] }
              : { kind: f.kind, offset: 0, mtimeMs: 0, session: f.session!, lines: 0, entries: new Map() };
          this.files.set(f.path, state);
        }
        if (st.size === state.offset && st.mtimeMs === state.mtimeMs) continue;
        if (f.path.endsWith(".zst")) await this.readCompressed(f.path, state, st.size, new Date(st.mtimeMs).toISOString());
        else await this.readNew(f.path, state, st.size, new Date(st.mtimeMs).toISOString());
        state.mtimeMs = st.mtimeMs;
      }
      for (const path of [...this.files.keys()]) if (!keep.has(path)) this.forget(path);
      this.error = null;
      this.scannedAt = now.toISOString();
      return true;
    } catch (e) {
      this.error = (e as Error).message;
      console.warn(`[usage] scan failed: ${this.error}`);
      return false;
    } finally {
      this.lastAt = Date.now();
      this.busy = false;
    }
  }

  private forget(path: string) {
    const s = this.files.get(path);
    if (s?.kind === "claude") for (const id of s.ids) if (this.claude.get(id)?.file === path) this.claude.delete(id);
    this.files.delete(path);
  }

  private async claudeFiles(): Promise<{ kind: "claude"; path: string; session: string }[]> {
    const out: { kind: "claude"; path: string; session: string }[] = [];
    const dirs = await readdir(this.dirs.claude, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = join(this.dirs.claude, d.name);
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith(".jsonl")) out.push({ kind: "claude", path: join(dir, e.name), session: e.name.slice(0, -6) });
        else if (e.isDirectory()) {
          const sub = join(dir, e.name, "subagents");
          for (const n of await readdir(sub).catch(() => [] as string[])) {
            if (n.endsWith(".jsonl")) out.push({ kind: "claude", path: join(sub, n), session: e.name });
          }
        }
      }
    }
    return out;
  }

  /** Rollouts of the last 14 days of folders (a session started last week can still be written to); all of them for the history. */
  private async codexFiles(now: Date): Promise<{ kind: "codex"; path: string }[]> {
    const out: { kind: "codex"; path: string }[] = [];
    if (this.all) {
      const list = async (dir: string) => (await readdir(dir).catch(() => [] as string[])).filter((n) => /^\d+$/.test(n));
      for (const y of await list(this.dirs.codex)) {
        for (const m of await list(join(this.dirs.codex, y))) {
          for (const d of await list(join(this.dirs.codex, y, m))) {
            const dir = join(this.dirs.codex, y, m, d);
            for (const n of await readdir(dir).catch(() => [] as string[])) {
              if (isRollout(n)) out.push({ kind: "codex", path: join(dir, n) });
            }
          }
        }
      }
      return out;
    }
    for (let back = 0; back < 14; back++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
      const dir = join(this.dirs.codex, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
      for (const n of await readdir(dir).catch(() => [] as string[])) {
        if (isRollout(n)) out.push({ kind: "codex", path: join(dir, n) });
      }
    }
    return out;
  }

  /** Transcripts of the Antigravity conversations (folder names checked). */
  private async antigravityFiles(): Promise<Found[]> {
    if (!this.dirs.antigravity) return [];
    const brain = join(this.dirs.antigravity, "brain");
    const out: Found[] = [];
    for (const id of await readdir(brain).catch(() => [] as string[])) {
      if (SAFE_ID.test(id)) out.push({ kind: "antigravity", path: join(brain, id, ".system_generated", "logs", "transcript.jsonl"), session: id });
    }
    return out;
  }

  /** Counter files of the Vibe hook, one per root session. */
  private async vibeFiles(): Promise<Found[]> {
    if (!this.dirs.vibe) return [];
    const out: Found[] = [];
    for (const n of await readdir(this.dirs.vibe).catch(() => [] as string[])) {
      if (n.endsWith(".jsonl") && SAFE_ID.test(n.slice(0, -6))) out.push({ kind: "vibe", path: join(this.dirs.vibe, n), session: n.slice(0, -6) });
    }
    return out;
  }

  /** history.jsonl of Antigravity → conversation id → folder (only `workspace` and `conversationId` kept). */
  private async readAgyHistory(dir: string) {
    const text = await readFile(join(dir, "history.jsonl"), "utf8").catch(() => null);
    if (text === null) return;
    const map = new Map<string, string>();
    for (const h of parseAntigravityHistory(text.split("\n"))) if (!map.has(h.conversationId)) map.set(h.conversationId, h.workspace.replace(/\/+$/, "") || "/");
    this.agyWorkspace = map;
  }

  /**
   * A rollout Codex compressed once finished (`.jsonl.zst`): read whole, streamed line by line,
   * once (a compressed file does not grow; a new size means a new file: read again from scratch).
   */
  private async readCompressed(path: string, state: FileState, size: number, fallbackAt: string) {
    if (state.offset) {
      this.forget(path);
      return;
    }
    const lines = createInterface({ input: createReadStream(path).pipe(createZstdDecompress()), crlfDelay: Infinity });
    for await (const line of lines) this.line(path, state, line, fallbackAt);
    state.offset = size;
  }

  /** Reads complete lines from the stored offset; an unfinished last line is read again next time. */
  private async readNew(path: string, state: FileState, size: number, fallbackAt: string) {
    const fh = await open(path, "r");
    try {
      let pos = state.offset;
      let len = CHUNK;
      while (pos < size) {
        const n = Math.min(len, size - pos);
        const buf = Buffer.alloc(n);
        const { bytesRead } = await fh.read(buf, 0, n, pos);
        const nl = buf.subarray(0, bytesRead).lastIndexOf(10);
        if (nl < 0) {
          if (pos + n >= size) break;
          len *= 2; // a line longer than the chunk (screenshots: several MB)
          continue;
        }
        const text = buf.subarray(0, nl).toString("utf8");
        for (const line of text.split("\n")) this.line(path, state, line, fallbackAt);
        pos += nl + 1;
        len = CHUNK;
      }
      state.offset = pos;
    } finally {
      await fh.close();
    }
  }

  /** `fallbackAt`: mtime of the file, for a line without a time (never "now": a history read would put old tokens on today). */
  private line(path: string, state: FileState, line: string, fallbackAt: string) {
    if (state.kind === "antigravity" || state.kind === "vibe") {
      if (!line.trim()) return;
      const key = state.lines++;
      if (state.kind === "antigravity" && !line.includes('"output_tokens"')) return;
      const o = parse(line);
      if (!o) return;
      if (state.kind === "antigravity") {
        const hit = antigravityRequest(o);
        // A step written again (status update) keeps one entry: the last line wins.
        if (hit) state.entries.set(hit.step ?? -1 - key, this.entry(path, hit.at || fallbackAt, null, hit.request));
      } else {
        const hit = vibeRequest(o);
        if (hit) state.entries.set(key, this.entry(path, hit.at || fallbackAt, hit.cwd, hit.request));
      }
      return;
    }
    if (state.kind === "claude") {
      if (!line.includes('"usage"')) return;
      const o = parse(line);
      const hit = o && claudeRequest(o);
      if (!hit) return;
      state.cwd ??= hit.cwd;
      const owner = this.claude.get(hit.id);
      // The last line of a message carries its final counters; a copy in another file keeps its first owner.
      if (owner && owner.file !== path) return;
      state.ids.add(hit.id);
      this.claude.set(hit.id, this.entry(path, hit.at || fallbackAt, hit.cwd ?? state.cwd, hit.request));
      return;
    }
    if (state.kind !== "codex") return;
    if (state.offset === 0 && state.session === null && line.includes('"session_meta"')) {
      const p = obj(parse(line)?.payload);
      if (p && typeof p.id === "string") {
        state.session = p.id;
        state.cwd = typeof p.cwd === "string" ? p.cwd.normalize("NFC").replace(/\/+$/, "") : null;
      }
      return;
    }
    if (line.includes('"turn_context"')) {
      const p = obj(parse(line)?.payload);
      if (p && typeof p.model === "string") state.model = p.model;
      return;
    }
    if (!line.includes('"token_count"')) return;
    const o = parse(line);
    const p = obj(o?.payload);
    const info = obj(p?.info);
    if (!o || p?.type !== "token_count" || !info) return;
    const { request, total } = codexStep(state.prev, info, state.model || "inconnu");
    state.prev = total;
    if (request) state.entries.push(this.entry(path, typeof o.timestamp === "string" && o.timestamp ? o.timestamp : fallbackAt, state.cwd, request));
  }

  private entry(file: string, at: string, cwd: string | null, r: Request): Entry {
    const tokens = tokensOf(r);
    const usd = costOf(r, this.prices);
    const d = new Date(at);
    const p = priceOf(this.prices, r.model);
    return {
      file,
      day: dayOf(Number.isNaN(d.getTime()) ? new Date() : d),
      cwd,
      model: r.model,
      cost: usd === null ? { tokens, cost: 0, unpriced: tokens } : { tokens, cost: usd, unpriced: 0 },
      long: !!p?.long && r.prompt > p.long.above,
      fast: r.fast,
      counters: { input: r.input, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite, cacheWrite1h: r.cacheWrite1h, output: r.output, webSearches: r.webSearches },
    };
  }

  private *entries(): Generator<Entry & { agent: Agent }> {
    for (const e of this.claude.values()) yield { ...e, agent: "claude" };
    for (const s of this.files.values()) {
      if (s.kind === "codex") for (const e of s.entries) yield { ...e, agent: "codex" };
      else if (s.kind === "vibe") for (const e of s.entries.values()) yield { ...e, agent: "vibe" };
      else if (s.kind === "antigravity") {
        const cwd = this.agyWorkspace.get(s.session) ?? null;
        for (const e of s.entries.values()) yield { ...e, cwd, agent: "antigravity" };
      }
    }
  }

  /** Whole-session totals by session id: Claude (with its sub-agents), Codex threads, Antigravity conversations, Vibe sessions (with their sub-agents). */
  sessions(): Map<string, TokenCost> {
    const out = new Map<string, TokenCost>();
    const bump = (id: string | null, c: TokenCost) => {
      if (!id) return;
      if (!out.has(id)) out.set(id, zero());
      add(out.get(id)!, c);
    };
    for (const e of this.claude.values()) {
      const s = this.files.get(e.file);
      bump(s?.kind === "claude" ? s.session : null, e.cost);
    }
    for (const s of this.files.values()) {
      if (s.kind === "codex") for (const e of s.entries) bump(s.session, e.cost);
      else if (s.kind === "antigravity" || s.kind === "vibe") for (const e of s.entries.values()) bump(s.session, e.cost);
    }
    return out;
  }

  /** Step 9c: the requests read, grouped by day (project resolved now, from the folder). */
  days(projectOf: (cwd: string) => string | null): Map<string, UsageBucket[]> {
    const out = new Map<string, UsageBucket[]>();
    const cwdProject = new Map<string, string | null>();
    for (const e of this.entries()) {
      let project: string | null = null;
      if (e.cwd) {
        if (!cwdProject.has(e.cwd)) cwdProject.set(e.cwd, projectOf(e.cwd));
        project = cwdProject.get(e.cwd)!;
      }
      if (!out.has(e.day)) out.set(e.day, []);
      addBucket(out.get(e.day)!, { agent: e.agent, project, model: e.model, long: e.long, fast: e.fast, ...e.counters });
    }
    return out;
  }

  get scanError(): string | null {
    return this.error;
  }

  get lastScan(): string | null {
    return this.scannedAt;
  }

  get checked(): string | null {
    return this.prices.checked;
  }
}

/** Codex rollout, plain or compressed by Codex once finished. */
const isRollout = (n: string) => n.startsWith("rollout-") && (n.endsWith(".jsonl") || n.endsWith(".jsonl.zst"));

const parse = (line: string): Record<string, unknown> | null => {
  try {
    return obj(JSON.parse(line));
  } catch {
    return null;
  }
};

export function emptyUsage(error: string | null = "starting"): UsageState {
  return { ok: false, error, checked: null, scannedAt: null, today: zero(), week: zero(), byAgent: [], byProject: [], unpriced: [] };
}

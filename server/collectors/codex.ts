import { open, readdir, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";
import { config } from "../config.ts";
import { cachedByFile, excerpt, parseLine } from "./tail.ts";
import type { Activity } from "../types.ts";

/**
 * Codex CLI (0.166) writes one rollout per thread:
 * ~/.codex/sessions/YYYY/MM/DD/rollout-<date>-<id>.jsonl. There is no pid
 * registry, so a terminal running `codex` is joined to the newest interactive
 * rollout of the same folder that was written after the process started.
 * Two codex terminals in one folder are told apart by their title: the TUI
 * sets it to "<thread name> | <folder>", and the thread name lives in
 * ~/.codex/state_<n>.sqlite (`threads`, named columns only).
 * Read-only; ~/.codex/ is never modified (its `notify` belongs to Computer Use).
 */

export type CodexState = "busy" | "idle" | "waiting" | null;
export type CodexSession = {
  id: string;
  path: string;
  state: CodexState;
  since: string | null;
  activity: Activity;
};

type Meta = { id: string; cwd: string; originator: string; subagent: boolean };
const metas = new Map<string, Meta | null>();

/** First line of a rollout (session_meta, can be 30+ KB: base instructions). */
async function readMeta(path: string): Promise<Meta | null> {
  if (metas.has(path)) return metas.get(path)!;
  let meta: Meta | null = null;
  const fh = await open(path, "r").catch(() => null);
  if (fh) {
    try {
      const buf = Buffer.alloc(256 * 1024);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      const text = buf.subarray(0, bytesRead).toString("utf8");
      const nl = text.indexOf("\n");
      if (nl > 0) meta = pickMeta(parseLine(text.slice(0, nl)));
    } finally {
      await fh.close();
    }
  }
  metas.set(path, meta);
  return meta;
}

export function pickMeta(o: Record<string, unknown> | null): Meta | null {
  if (!o || o.type !== "session_meta") return null;
  const p = o.payload as Record<string, unknown> | undefined;
  if (!p || typeof p.id !== "string" || typeof p.cwd !== "string") return null;
  return {
    id: p.id,
    cwd: p.cwd.normalize("NFC").replace(/\/+$/, ""),
    originator: typeof p.originator === "string" ? p.originator : "",
    // Guardian reviews and other sub-agents: { source: { subagent: … }, thread_source: "guardian_review" }.
    subagent: (typeof p.source === "object" && p.source !== null) || (typeof p.thread_source === "string" && p.thread_source !== "user"),
  };
}

/** Threads that are not a terminal session: `codex exec`, sub-agents (guardian reviews). */
export const isInteractive = (m: Meta) => !m.subagent && !m.originator.includes("exec");

const pad = (n: number) => String(n).padStart(2, "0");

/** Rollout files of today and the two previous days, with their mtime. */
async function recentRollouts(now = new Date()): Promise<{ path: string; mtimeMs: number }[]> {
  const out: { path: string; mtimeMs: number }[] = [];
  for (let back = 0; back < 3; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const dir = join(config.codexSessionsDir, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith("rollout-") || !name.endsWith(".jsonl")) continue;
      const path = join(dir, name);
      const st = await stat(path).catch(() => null);
      if (st) out.push({ path, mtimeMs: st.mtimeMs });
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

const textOf = (content: unknown): string | null => {
  if (!Array.isArray(content)) return null;
  const parts = content
    .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : null))
    .filter((t): t is string => !!t);
  return parts.length ? parts.join("\n") : null;
};

/** Injected context Codex sends as a "user" message (AGENTS.md, environment). */
const isInjected = (t: string) => /^\s*(# AGENTS\.md|<environment_context>|<user_instructions>|<permissions|<skills_instructions>)/.test(t);

/** Parses the tail of a rollout (oldest line first). */
export function parseCodexRollout(lines: string[], whole = false): { value: Omit<CodexSession, "id" | "path">; needMore: boolean } {
  let state: CodexState = null;
  let since: string | null = null;
  let prompt: string | null = null;
  let promptAt: string | null = null;
  let reply: string | null = null;
  let replyAt: string | null = null;
  let replyFinal = false;
  let model: string | null = null;
  // Turn activity seen in the window (reasoning, tool calls, replies, token counts).
  let activity = false;

  for (const line of lines) {
    const o = parseLine(line);
    if (!o) continue;
    const at = typeof o.timestamp === "string" ? o.timestamp : null;
    const p = o.payload as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object") continue;
    const kind = p.type;
    if (o.type === "turn_context" && typeof p.model === "string") model = p.model;
    if (o.type === "response_item" || (o.type === "event_msg" && (kind === "item_completed" || kind === "token_count" || kind === "agent_message"))) activity = true;
    if (o.type === "event_msg") {
      if (kind === "task_started") {
        state = "busy";
        since = at;
      } else if (kind === "task_complete" || kind === "turn_aborted") {
        state = "idle";
        since = at;
        if (kind === "task_complete" && typeof p.last_agent_message === "string" && p.last_agent_message.trim()) {
          reply = p.last_agent_message;
          replyAt = at;
          replyFinal = true;
        }
      } else if (typeof kind === "string" && (kind.endsWith("approval_request") || kind === "request_user_input")) {
        // Never observed in a rollout yet (06/11): kept in case Codex persists it.
        state = "waiting";
        since = at;
      } else if (kind === "user_message" && typeof p.message === "string" && !isInjected(p.message)) {
        prompt = p.message;
        promptAt = at;
        reply = null;
        replyFinal = false;
      }
    } else if (o.type === "response_item" && kind === "message") {
      const text = textOf(p.content);
      if (!text) continue;
      if (p.role === "user" && !isInjected(text)) {
        if (text !== prompt) {
          prompt = text;
          promptAt = at;
          reply = null;
          replyFinal = false;
        }
      } else if (p.role === "assistant") {
        reply = text;
        replyAt = at;
        replyFinal = p.phase === "final_answer";
      }
    }
  }
  // No task boundary in the window but turn activity: the task started before
  // the window (a single screenshot line can weigh 4 MB) and has not ended,
  // since its task_complete would come after that activity. Start time unknown.
  const bounded = state !== null;
  if (!bounded && activity) {
    state = "busy";
    since = null;
  }
  return {
    value: {
      state,
      since,
      activity: {
        prompt: prompt ? excerpt(prompt, 280) : null,
        promptAt,
        reply: reply ? excerpt(reply, 400) : null,
        replyAt,
        replyPartial: !!reply && !replyFinal,
        model,
      },
    },
    needMore: (!prompt || !bounded) && !whole,
  };
}

type Thread = { id: string; cwd: string; name: string; rolloutPath: string };

/** Newest state database (`state_5.sqlite` in Codex 0.166). */
async function stateDbPath(): Promise<string | null> {
  if (config.codexStateDb) return config.codexStateDb;
  const names = await readdir(config.codexDir).catch(() => [] as string[]);
  let best: { n: number; name: string } | null = null;
  for (const name of names) {
    const m = /^state_(\d+)\.sqlite$/.exec(name);
    if (m && (!best || Number(m[1]) > best.n)) best = { n: Number(m[1]), name };
  }
  return best ? join(config.codexDir, best.name) : null;
}

/** Named user threads updated since `sinceMs`. Opened read-only, closed right away. */
async function readThreads(sinceMs: number): Promise<Thread[]> {
  const path = await stateDbPath();
  if (!path) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 500 });
    const rows = db
      .prepare(
        `SELECT id, cwd, name, rollout_path FROM threads
         WHERE archived = 0 AND name IS NOT NULL AND name != '' AND updated_at >= ?
           AND (thread_source IS NULL OR thread_source = 'user')`,
      )
      .all(Math.floor(sinceMs / 1000)) as { id: string; cwd: string; name: string; rollout_path: string }[];
    return rows.map((r) => ({ id: r.id, cwd: r.cwd.normalize("NFC").replace(/\/+$/, ""), name: r.name, rolloutPath: r.rollout_path }));
  } catch (e) {
    console.warn(`[codex] cannot read the thread names (${(e as Error).message})`);
    return [];
  } finally {
    db?.close();
  }
}

/** Title or name without spinner, control characters (Codex names can hold a NUL) or extra spaces. */
const cleanTitle = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Terminals sharing a folder → thread whose name is in the terminal title
 * ("<name> | <folder>" or "<name>"). Only one-to-one matches are kept.
 */
export function matchThreadsByTitle(
  terminals: { id: string; cwd: string; title: string }[],
  threads: { id: string; cwd: string; name: string }[],
): Map<string, string> {
  const hits = new Map<string, string[]>();
  for (const t of terminals) {
    const title = cleanTitle(t.title);
    const suffix = ` | ${cleanTitle(basename(t.cwd))}`;
    const head = title.endsWith(suffix) ? title.slice(0, -suffix.length) : title;
    const ids = threads.filter((th) => th.cwd === t.cwd && cleanTitle(th.name) === head).map((th) => th.id);
    hits.set(t.id, [...new Set(ids)]);
  }
  const claims = new Map<string, number>();
  for (const ids of hits.values()) if (ids.length === 1) claims.set(ids[0], (claims.get(ids[0]) ?? 0) + 1);
  const out = new Map<string, string>();
  for (const [term, ids] of hits) if (ids.length === 1 && claims.get(ids[0]) === 1) out.set(term, ids[0]);
  return out;
}

/** Rollout of a thread named by the state database, checked against its own first line. */
async function sessionFromRollout(path: string, cwd: string): Promise<CodexSession | null> {
  if (!path.startsWith(config.codexSessionsDir + "/") || !path.endsWith(".jsonl")) return null;
  const meta = await readMeta(path);
  if (!meta || meta.cwd !== cwd || !isInteractive(meta)) return null;
  const res = await cachedByFile(path, parseCodexRollout);
  return res ? { id: meta.id, path, ...res.value } : null;
}

/**
 * Joins Codex terminals to rollouts. `terminals`: those whose foreground
 * process is codex, with the process start time and the terminal title.
 * Alone in its folder: newest interactive rollout written since the process
 * started. Several in one folder: the thread named in the title, else no
 * session ("ambiguous", no guessing).
 */
export async function readCodexSessions(
  terminals: { id: string; cwd: string; title: string; startedAt: number | null }[],
): Promise<Map<string, CodexSession | "ambiguous" | null>> {
  const out = new Map<string, CodexSession | "ambiguous" | null>();
  if (!terminals.length) return out;
  const perCwd = new Map<string, number>();
  for (const t of terminals) perCwd.set(t.cwd, (perCwd.get(t.cwd) ?? 0) + 1);
  const files = await recentRollouts();
  const keep = new Set(files.map((f) => f.path));
  for (const p of metas.keys()) if (!keep.has(p)) metas.delete(p);

  const shared = terminals.filter((t) => (perCwd.get(t.cwd) ?? 0) > 1);
  if (shared.length) {
    // Threads touched since the oldest of these processes started (3 days when unknown).
    const starts = shared.map((t) => t.startedAt ?? Date.now() - 3 * 86_400_000);
    const threads = await readThreads(Math.min(...starts) - 2_000);
    const byId = new Map(threads.map((th) => [th.id, th]));
    const matched = matchThreadsByTitle(shared, threads);
    for (const t of shared) {
      const th = byId.get(matched.get(t.id) ?? "");
      const session = th ? await sessionFromRollout(th.rolloutPath, t.cwd).catch(() => null) : null;
      out.set(t.id, session ?? "ambiguous");
    }
  }

  for (const t of terminals) {
    if (out.has(t.id)) continue;
    let found: CodexSession | null = null;
    for (const f of files) {
      // Written after the process started (2 s margin for clock rounding).
      if (t.startedAt !== null && f.mtimeMs < t.startedAt - 2_000) break;
      const meta = await readMeta(f.path);
      if (!meta || meta.cwd !== t.cwd || !isInteractive(meta)) continue;
      const res = await cachedByFile(f.path, parseCodexRollout);
      if (!res) continue;
      found = { id: meta.id, path: f.path, ...res.value };
      break;
    }
    out.set(t.id, found);
  }
  return out;
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.ts";
import { cachedByFile, excerpt, parseLine } from "./tail.ts";
import type { Activity } from "../types.ts";

/**
 * Antigravity CLI (`agy`, 1.5.31, 15/12/2026). Read-only, by the tail:
 * - `history.jsonl`: one line per prompt or slash command typed in the TUI, with
 *   `workspace` (the folder `agy` runs in), `conversationId` and `timestamp` (ms).
 *   Only these three fields are kept; `display` (the typed text) is never read.
 * - `brain/<conversation>/.system_generated/logs/transcript.jsonl`: the steps of
 *   the conversation, written live (`type`, `status`, `content`, `model`, `created_at`, `tool_calls`).
 * - `conversations/<conversation>.db` (SQLite): only the integer `status` column of
 *   `steps` (indexed), read while the transcript says busy. The transcript does not show a
 *   permission prompt (last step = the tool call, DONE); the database does: 9 = waiting
 *   for the user's approval (seen on 15/12 with `--mode accept-edits`), 3 = done, 6 = canceled,
 *   1 = queued behind it (two tool calls in one answer: the waiting one is not the last row).
 *   Opened read-only and closed right away; never the blob columns.
 * `conversation_summaries.db` is only written at the end of a run: not used.
 */

export type AntigravityState = "busy" | "idle" | "waiting" | null;
export type AntigravitySession = { id: string | null; state: AntigravityState; since: string | null; activity: Activity };

type HistoryHit = { workspace: string; conversationId: string; at: number };

const nfc = (s: string) => s.normalize("NFC");

/** history.jsonl lines → the conversation ids seen, oldest first. */
export function parseAntigravityHistory(lines: string[]): HistoryHit[] {
  const out: HistoryHit[] = [];
  for (const line of lines) {
    const o = parseLine(line);
    if (!o || typeof o.workspace !== "string" || typeof o.conversationId !== "string" || typeof o.timestamp !== "number") continue;
    out.push({ workspace: nfc(o.workspace), conversationId: o.conversationId, at: o.timestamp });
  }
  return out;
}

/** Latest conversation of `cwd` whose last prompt is not older than the process. */
export function conversationFor(hits: HistoryHit[], cwd: string, startedAt: number | null): string | null {
  const want = nfc(cwd);
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (h.workspace !== want) continue;
    return h.at >= (startedAt ?? 0) - 2_000 ? h.conversationId : null;
  }
  return null;
}

const iso = (s: unknown) => (typeof s === "string" && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

/** "<USER_REQUEST>\n…\n</USER_REQUEST>\n<ADDITIONAL_METADATA>…" → the request alone. */
export function userRequest(content: string): string {
  const m = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return (m ? m[1] : content).trim();
}

/**
 * Transcript steps (oldest first) → state, last prompt, last reply.
 * Last step: a model answer without tool call and DONE = idle; a step waiting
 * (status containing WAIT, e.g. a permission prompt) = waiting; anything else = busy.
 */
export function parseAntigravityTranscript(lines: string[]): Pick<AntigravitySession, "state" | "since" | "activity"> {
  const steps = lines.map(parseLine).filter((o): o is Record<string, unknown> => !!o && typeof o.type === "string");
  let state: AntigravityState = null;
  let since: string | null = null;
  const last = steps[steps.length - 1];
  if (last) {
    const status = typeof last.status === "string" ? last.status : "";
    const calls = Array.isArray(last.tool_calls) ? last.tool_calls.length : 0;
    if (/WAIT/i.test(status)) state = "waiting";
    else if (last.type === "PLANNER_RESPONSE" && status === "DONE" && calls === 0) state = "idle";
    else state = "busy";
    since = iso(last.created_at);
  }
  let prompt: string | null = null;
  let promptAt: string | null = null;
  let reply: string | null = null;
  let replyAt: string | null = null;
  let model: string | null = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!model && typeof s.model === "string" && s.model) model = s.model;
    if (s.type === "PLANNER_RESPONSE" && reply === null && prompt === null && typeof s.content === "string" && s.content.trim()) {
      reply = s.content;
      replyAt = iso(s.created_at);
    }
    if (s.type === "USER_INPUT" && typeof s.content === "string" && s.content.trim()) {
      prompt = userRequest(s.content);
      promptAt = iso(s.created_at);
      break;
    }
  }
  return {
    state,
    since,
    activity: {
      prompt: prompt ? excerpt(prompt, 280) : null,
      promptAt,
      reply: reply ? excerpt(reply, 400) : null,
      replyAt,
      replyPartial: !!reply && state !== "idle",
      model,
    },
  };
}

export const STEP_WAITING_APPROVAL = 9;

/** True when a step of conversations/<id>.db waits for approval, null when unreadable. */
export function waitsForApproval(dir: string, id: string): boolean | null {
  const path = join(dir, "conversations", `${id}.db`);
  if (!existsSync(path)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 300 });
    return db.prepare("SELECT 1 AS w FROM steps WHERE status = ? LIMIT 1").get(STEP_WAITING_APPROVAL) !== undefined;
  } catch {
    return null; // no -wal/-shm when agy is not running: nothing to wait for anyway
  } finally {
    db?.close();
  }
}

const transcriptPath = (dir: string, id: string) => join(dir, "brain", id, ".system_generated", "logs", "transcript.jsonl");
const SAFE_ID = /^[0-9a-f-]{36}$/;

/**
 * `terminals`: those whose foreground process is antigravity. Each is joined to
 * the latest conversation of its folder in history.jsonl, typed since the
 * process started; none yet = idle, no session id. Two agy terminals in one
 * folder: no session (no guessing).
 */
export async function readAntigravitySessions(
  terminals: { id: string; cwd: string; startedAt: number | null }[],
  dir = config.antigravityDir,
): Promise<Map<string, AntigravitySession | "ambiguous" | null>> {
  const out = new Map<string, AntigravitySession | "ambiguous" | null>();
  if (!terminals.length) return out;
  const perCwd = new Map<string, number>();
  for (const t of terminals) perCwd.set(nfc(t.cwd), (perCwd.get(nfc(t.cwd)) ?? 0) + 1);
  const history = await cachedByFile(join(dir, "history.jsonl"), (lines) => ({ value: parseAntigravityHistory(lines) }));
  for (const t of terminals) {
    if ((perCwd.get(nfc(t.cwd)) ?? 0) > 1) {
      out.set(t.id, "ambiguous");
      continue;
    }
    const id = history ? conversationFor(history.value, t.cwd, t.startedAt) : null;
    const empty: Activity = { prompt: null, promptAt: null, reply: null, replyAt: null, replyPartial: false, model: null };
    // Nothing typed since agy started (fresh launch, or `agy -c` before the first prompt):
    // history.jsonl only gets a line with the first prompt. agy waits for the user: idle.
    if (!id || !SAFE_ID.test(id)) {
      out.set(t.id, { id: null, state: "idle", since: t.startedAt ? new Date(t.startedAt).toISOString() : null, activity: empty });
      continue;
    }
    const parsed = await cachedByFile(transcriptPath(dir, id), (lines, whole) => ({
      value: parseAntigravityTranscript(lines),
      needMore: !whole && !lines.some((l) => l.includes('"USER_INPUT"')),
    })).catch(() => null);
    // A conversation with only slash commands (/model…) has no transcript yet: agy waits for a first prompt.
    if (!parsed) {
      out.set(t.id, { id, state: "idle", since: null, activity: empty });
      continue;
    }
    const session: AntigravitySession = { id, ...parsed.value };
    if (session.state === "busy" && waitsForApproval(dir, id) === true) session.state = "waiting";
    out.set(t.id, session);
  }
  return out;
}

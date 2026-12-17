import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.ts";
import { excerpt, parseLine } from "./tail.ts";
import type { Activity } from "../types.ts";

/**
 * OpenCode (2.2.5) keeps its sessions in SQLite: ~/.local/share/opencode/opencode.db.
 * Opened read-only, only while an opencode terminal is open, and closed right
 * after each reading (a long-held reader would stall WAL checkpoints).
 * Only named columns of `session_v2` and `session_message` are read: never
 * `credential`, `account` or `control_account`.
 */

export type OpencodeSession = {
  id: string;
  state: "busy" | "idle" | null;
  since: string | null;
  title: string | null;
  activity: Activity;
};

type MessageRow = { type: string; data: string; time_created: number };

const iso = (ms: unknown) => (typeof ms === "number" && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

export function modelLabel(json: unknown): string | null {
  const m = typeof json === "string" ? parseLine(json) : null;
  if (!m || typeof m.id !== "string") return null;
  return typeof m.providerID === "string" ? `${m.providerID} · ${m.id}` : m.id;
}

/** Messages newest first → state, last prompt, last reply. */
export function parseOpencodeMessages(rows: MessageRow[]): Pick<OpencodeSession, "state" | "since" | "activity"> {
  let state: OpencodeSession["state"] = null;
  let since: string | null = null;
  let prompt: string | null = null;
  let promptAt: string | null = null;
  let reply: string | null = null;
  let replyAt: string | null = null;
  let replyFinal = false;
  for (const r of rows) {
    const d = parseLine(r.data) ?? {};
    if (state === null && (r.type === "idle" || r.type === "user" || r.type === "assistant")) {
      state = r.type === "idle" ? "idle" : "busy";
      since = iso(r.time_created);
    }
    if (r.type === "assistant" && reply === null && prompt === null) {
      const content = Array.isArray(d.content) ? d.content : [];
      const text = content
        .map((c) => (c && typeof c === "object" && (c as { type?: unknown }).type === "text" ? (c as { text?: unknown }).text : null))
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .join("\n");
      if (text) {
        reply = text;
        replyAt = iso(r.time_created);
        replyFinal = !!(d.time && typeof d.time === "object" && (d.time as { completed?: unknown }).completed);
      }
    }
    if (r.type === "user" && prompt === null && typeof d.text === "string" && d.text.trim()) {
      prompt = d.text;
      promptAt = iso(r.time_created);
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
      replyPartial: !!reply && !replyFinal,
      model: null,
    },
  };
}

/**
 * `terminals`: those whose foreground process is opencode. Each is joined to
 * the latest top-level session of its folder updated since the process
 * started. Two opencode terminals in one folder: no session (no guessing).
 */
export function readOpencodeSessions(
  terminals: { id: string; cwd: string; startedAt: number | null }[],
  dbPath = config.opencodeDb,
): Map<string, OpencodeSession | "ambiguous" | null> {
  const out = new Map<string, OpencodeSession | "ambiguous" | null>();
  if (!terminals.length || !existsSync(dbPath)) return out;
  const perCwd = new Map<string, number>();
  for (const t of terminals) perCwd.set(t.cwd, (perCwd.get(t.cwd) ?? 0) + 1);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 500 });
    const findSession = db.prepare(
      `SELECT id, title, model, time_updated FROM session_v2
       WHERE directory = ? AND parent_id IS NULL AND time_archived IS NULL AND time_updated >= ?
       ORDER BY time_updated DESC LIMIT 1`,
    );
    const lastMessages = db.prepare(
      `SELECT type, data, time_created FROM session_message WHERE session_id = ? ORDER BY seq DESC LIMIT 60`,
    );
    for (const t of terminals) {
      if ((perCwd.get(t.cwd) ?? 0) > 1) {
        out.set(t.id, "ambiguous");
        continue;
      }
      const s = findSession.get(t.cwd, (t.startedAt ?? 0) - 2_000) as
        | { id: string; title: string | null; model: string | null; time_updated: number }
        | undefined;
      if (!s) {
        out.set(t.id, null);
        continue;
      }
      const parsed = parseOpencodeMessages(lastMessages.all(s.id) as MessageRow[]);
      out.set(t.id, {
        id: s.id,
        title: s.title,
        ...parsed,
        activity: { ...parsed.activity, model: modelLabel(s.model) },
      });
    }
  } catch (e) {
    console.warn(`[opencode] cannot read the session database (${(e as Error).message})`);
  } finally {
    db?.close();
  }
  return out;
}

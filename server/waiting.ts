import type { Waiting } from "./types.ts";

/**
 * "T'attend" for Claude Code: set by the Notification hook (HTTP POST from
 * Claude Code, matcher permission_prompt|elicitation_dialog|agent_needs_input),
 * cleared by evidence that the session moved on. No other hook is installed:
 * a PostToolUse hook would POST on every tool call and, with the board
 * stopped, leave a "hook error" notice in every session.
 */

/** Notification types that mean "Claude waits for the user". idle_prompt is not one (fires after ~60 s idle). */
export const WAITING_TYPES = new Set(["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"]);

/** A record written this long after the notification means the session moved on. */
const MOVED_ON_MS = 1_500;
/** Without any sign of life, forget a notification after a day (session long gone). */
const MAX_AGE_MS = 24 * 3600_000;

export type HookInput = { sessionId: string; kind: string; message: string | null };

/** Validates the hook body: keeps three fields, nothing else. */
export function pickHookInput(body: unknown): HookInput | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.hook_event_name !== undefined && b.hook_event_name !== "Notification") return null;
  if (typeof b.session_id !== "string" || !/^[0-9a-f-]{8,64}$/i.test(b.session_id)) return null;
  const kind = typeof b.notification_type === "string" ? b.notification_type : "notification";
  const message = typeof b.message === "string" ? b.message.replace(/\s+/g, " ").trim().slice(0, 160) : null;
  return { sessionId: b.session_id, kind, message };
}

export class WaitingStore {
  private bySession = new Map<string, Waiting>();

  /** Returns true when the notification marks the session as waiting. */
  notify(input: HookInput, now = new Date()): boolean {
    if (!WAITING_TYPES.has(input.kind)) return false;
    this.bySession.set(input.sessionId, { since: now.toISOString(), kind: input.kind, message: input.message });
    return true;
  }

  /**
   * The waiting state of a session, after applying the clearing rules:
   * a user/assistant record or a registry status change clearly after the
   * notification means the user answered (or the turn went on).
   */
  get(sessionId: string, evidence: { lastRecordAt: string | null; statusUpdatedAt: string | null; status: string | null }, now = new Date()): Waiting | null {
    const w = this.bySession.get(sessionId);
    if (!w) return null;
    const at = Date.parse(w.since);
    const after = (iso: string | null) => iso !== null && Date.parse(iso) > at + MOVED_ON_MS;
    const statusMovedOn = after(evidence.statusUpdatedAt) && (evidence.status === "busy" || evidence.status === "idle");
    if (after(evidence.lastRecordAt) || statusMovedOn || now.getTime() - at > MAX_AGE_MS) {
      this.bySession.delete(sessionId);
      return null;
    }
    return w;
  }

  /** Drops sessions that are no longer on the board. */
  prune(live: Set<string>) {
    for (const id of this.bySession.keys()) if (!live.has(id)) this.bySession.delete(id);
  }
}

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import type { Activity } from "../types.ts";

/**
 * Mistral Vibe CLI (`vibe`, 3.2.3, 15/12/2026). Read-only, two small JSON files per session:
 * - `~/.vibe/vault-log/sessions/<session>.json`, written by the vault's Vibe hook
 *   (`.tools/vibe-hook.sh`, wired in `~/.vibe/hooks.toml`) from Vibe's documented hook
 *   protocol: `state` (busy on pre_llm / post_tool, waiting on the approval_requested and
 *   question_asked notifications, idle on turn_completed), `since`, `updated_at`, `cwd`,
 *   `model`, and `pid`, the `vibe` process the hook descends from = Ghostty's foreground pid.
 *   No prompt or answer text. Removed at session_end.
 * - `~/.vibe/logs/session/unified/<session>/listing-summary.json` (Vibe's own, internal):
 *   only `entry.session.status.type` and `entry.session.updatedAt` are kept. Vibe fires no
 *   hook on an interrupt (Esc): the summary turning `idle` after the hook's last write
 *   corrects a stale "busy" or "waiting". The `preview` (prompt text) is never kept.
 * Vibe's session store itself (journal/, chunks/) is undocumented: never read.
 */

export type VibeState = "busy" | "idle" | "waiting" | null;
export type VibeSession = { id: string | null; state: VibeState; since: string | null; activity: Activity };
export type VibeStateFile = { id: string; state: VibeState; since: string | null; updatedAt: number; cwd: string | null; model: string | null; pid: number | null };

const SAFE_ID = /^[0-9a-f-]{36}$/;
const STATES = new Set(["busy", "idle", "waiting"]);
const nfc = (s: string) => s.normalize("NFC");
const iso = (s: unknown) => (typeof s === "string" && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

export function parseVibeStateFile(text: string): VibeStateFile | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || typeof o.session_id !== "string" || !SAFE_ID.test(o.session_id)) return null;
  const updated = typeof o.updated_at === "string" ? Date.parse(o.updated_at) : NaN;
  return {
    id: o.session_id,
    state: typeof o.state === "string" && STATES.has(o.state) ? (o.state as VibeState) : null,
    since: iso(o.since),
    updatedAt: Number.isNaN(updated) ? 0 : updated,
    cwd: typeof o.cwd === "string" ? nfc(o.cwd) : null,
    model: typeof o.model === "string" && o.model ? o.model : null,
    pid: typeof o.pid === "number" && Number.isInteger(o.pid) ? o.pid : null,
  };
}

/** listing-summary.json → status type and its time (ms), nothing else. */
export function parseVibeSummary(text: string): { status: string; at: number } | null {
  try {
    const s = JSON.parse(text)?.entry?.session;
    if (typeof s?.status?.type !== "string" || typeof s?.updatedAt !== "number") return null;
    return { status: s.status.type, at: s.updatedAt };
  } catch {
    return null;
  }
}

/**
 * Session of one terminal: the state file whose `pid` is the terminal's foreground pid
 * (latest one: /clear starts a new session in the same process). A state file without a
 * pid joins by folder, only when a single vibe terminal runs there. None = Vibe was just
 * launched (it opens its session on the first message): idle, no id.
 */
export function pickVibeState(files: VibeStateFile[], t: { pid: number; cwd: string }, soleInCwd: boolean): VibeStateFile | null {
  const mine = files.filter((f) => f.pid === t.pid || (f.pid === null && soleInCwd && f.cwd === nfc(t.cwd)));
  return mine.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

/** Hook state, corrected by Vibe's summary when it turned idle after the hook's last write. */
export function vibeState(f: VibeStateFile, summary: { status: string; at: number } | null): { state: VibeState; since: string | null } {
  if (summary && summary.status === "idle" && f.state !== "idle" && summary.at > f.updatedAt + 500) {
    return { state: "idle", since: new Date(summary.at).toISOString() };
  }
  return { state: f.state, since: f.since };
}

async function readStateFiles(dir: string): Promise<VibeStateFile[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: VibeStateFile[] = [];
  for (const n of names) {
    if (!n.endsWith(".json") || !SAFE_ID.test(n.slice(0, -5))) continue;
    const f = parseVibeStateFile(await readFile(join(dir, n), "utf8").catch(() => ""));
    if (f) out.push(f);
  }
  return out;
}

export async function readVibeSessions(
  terminals: { id: string; pid: number; cwd: string; startedAt: number | null }[],
  stateDir = config.vibeStateDir,
  sessionDir = config.vibeSessionDir,
): Promise<Map<string, VibeSession | null>> {
  const out = new Map<string, VibeSession | null>();
  if (!terminals.length) return out;
  const files = await readStateFiles(stateDir);
  const perCwd = new Map<string, number>();
  for (const t of terminals) perCwd.set(nfc(t.cwd), (perCwd.get(nfc(t.cwd)) ?? 0) + 1);
  for (const t of terminals) {
    const f = pickVibeState(files, t, perCwd.get(nfc(t.cwd)) === 1);
    const empty: Activity = { prompt: null, promptAt: null, reply: null, replyAt: null, replyPartial: false, model: null };
    if (!f) {
      out.set(t.id, { id: null, state: "idle", since: t.startedAt ? new Date(t.startedAt).toISOString() : null, activity: empty });
      continue;
    }
    const summary = parseVibeSummary(await readFile(join(sessionDir, f.id, "listing-summary.json"), "utf8").catch(() => ""));
    out.set(t.id, { id: f.id, ...vibeState(f, summary), activity: { ...empty, model: f.model } });
  }
  return out;
}

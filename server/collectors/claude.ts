import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config } from "../config.ts";
import { cachedByFile, excerpt, parseLine } from "./tail.ts";
import type { Activity } from "../types.ts";

/**
 * Claude Code keeps one file per running session: ~/.claude/sessions/<pid>.json.
 * Internal, undocumented format (observed on 2.1.316). We only ever open the
 * file of a pid Ghostty reported, never list the folder (it also holds .key
 * files), and keep a handful of fields. The raw JSON is never logged.
 */
export type ClaudeSession = {
  sessionId: string | null;
  cwd: string | null;
  status: string | null;
  statusUpdatedAt: string | null;
  remoteControl: boolean;
  /** Background job this terminal is attached to (`claude --bg`, run by `claude daemon`). */
  jobId: string | null;
};

const JOB_ID = /^[0-9a-f]{8}$/;

const warned = new Set<string>();
function warnOnce(key: string, msg: string) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[claude] ${msg}`);
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function toIso(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v).toISOString();
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return null;
}

export function pickSession(raw: unknown): ClaudeSession | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const status = typeof r.status === "string" ? r.status : null;
  if (status && status !== "busy" && status !== "idle") {
    warnOnce(`status:${status}`, `unseen registry status "${status}" (shown as is; for step 2)`);
  }
  if (typeof r.sessionId !== "string") warnOnce("format", "registry format changed: no sessionId (falling back to the title)");
  return {
    sessionId: typeof r.sessionId === "string" ? r.sessionId : null,
    cwd: typeof r.cwd === "string" ? r.cwd.normalize("NFC") : null,
    status,
    statusUpdatedAt: toIso(r.statusUpdatedAt ?? r.updatedAt),
    remoteControl: typeof r.bridgeSessionId === "string" && r.bridgeSessionId.length > 0,
    jobId: typeof r.parkedJobId === "string" && JOB_ID.test(r.parkedJobId) ? r.parkedJobId : null,
  };
}

/**
 * A terminal attached to a background job: the pid's registry file keeps its
 * own sessionId (no transcript) and an `idle` status written at launch. The
 * conversation and its state live in ~/.claude/jobs/<id>/state.json (internal
 * format, observed on 2.1.319): `sessionId` names the transcript, `tempo` is
 * the runtime (`active` while a turn runs, `idle` after it, `blocked`), and
 * `state` is the job's own report (working / blocked / done / failed). Only
 * these fields are kept: `detail` holds conversation text and is never read.
 */
export function applyJob(session: ClaudeSession, raw: unknown): ClaudeSession {
  if (!raw || typeof raw !== "object") return session;
  const r = raw as Record<string, unknown>;
  const tempo = typeof r.tempo === "string" ? r.tempo : null;
  const status = tempo === "active" ? "busy" : tempo;
  if (tempo && tempo !== "active" && tempo !== "idle") warnOnce(`tempo:${tempo}`, `unseen job tempo "${tempo}" (shown as is)`);
  return {
    ...session,
    sessionId: typeof r.sessionId === "string" && SESSION_ID.test(r.sessionId) ? r.sessionId : session.sessionId,
    status: status ?? session.status,
    statusUpdatedAt: toIso(r.updatedAt) ?? session.statusUpdatedAt,
  };
}

async function readJob(session: ClaudeSession): Promise<ClaudeSession> {
  if (!session.jobId) return session;
  try {
    const text = await readFile(join(dirname(config.claudeSessionsDir), "jobs", session.jobId, "state.json"), "utf8");
    return applyJob(session, JSON.parse(text));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnOnce(`job:${code}`, `cannot read job state (${code ?? "parse error"})`);
    return session;
  }
}

export async function readClaudeSession(pid: number): Promise<ClaudeSession | null> {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return null;
  try {
    const text = await readFile(join(config.claudeSessionsDir, `${pid}.json`), "utf8");
    const session = pickSession(JSON.parse(text));
    return session ? await readJob(session) : null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnOnce(`read:${code}`, `cannot read session file (${code ?? "parse error"})`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Transcript: last prompt and start of the last reply (step 2).
// ~/.claude/projects/<slug>/<sessionId>.jsonl, internal format (2.1.316).
// Found by sessionId (the slug depends on Unicode normalization), read from
// the end only. Prompt text stays in memory: never logged, never written.

const PROMPT_MAX = 280;
const REPLY_MAX = 400;
const SESSION_ID = /^[0-9a-f-]{8,64}$/i;

const transcriptPaths = new Map<string, { path: string | null; at: number }>();

export async function findTranscript(sessionId: string, projectsDir = config.claudeProjectsDir): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const hit = transcriptPaths.get(sessionId);
  // A missing transcript (brand new session) is looked for again after 20 s.
  if (hit && (hit.path || Date.now() - hit.at < 20_000)) return hit.path;
  let path: string | null = null;
  try {
    for (const dir of await readdir(projectsDir)) {
      const candidate = join(projectsDir, dir, `${sessionId}.jsonl`);
      if (await stat(candidate).then((s) => s.isFile(), () => false)) {
        path = candidate;
        break;
      }
    }
  } catch {
    path = null;
  }
  transcriptPaths.set(sessionId, { path, at: Date.now() });
  return path;
}

export function forgetTranscripts(keep: Set<string>) {
  for (const id of transcriptPaths.keys()) if (!keep.has(id)) transcriptPaths.delete(id);
}

export type ClaudeActivity = Activity & {
  /** Timestamp of the last user/assistant record: used to clear "waiting". */
  lastRecordAt: string | null;
};

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text);
  return parts.length ? parts.join("\n") : null;
};

/** A real prompt typed by the user (not a tool result, a slash command, or an injected meta message). */
function promptText(o: Record<string, unknown>): string | null {
  // isCompactSummary: the "This session is being continued…" summary after a compaction.
  if (o.type !== "user" || o.isMeta || o.isSidechain || o.isCompactSummary || o.isVisibleInTranscriptOnly) return null;
  const m = o.message as { content?: unknown } | undefined;
  const text = textOf(m?.content);
  if (!text) return null;
  const t = text.trim();
  if (!t || t.startsWith("<command-") || t.startsWith("<local-command") || t.startsWith("<system-reminder>") || t.startsWith("<bash-")) return null;
  return t;
}

/** Parses the tail of a transcript (oldest line first). */
export function parseClaudeTranscript(lines: string[], whole = false): { value: ClaudeActivity; needMore: boolean } {
  let prompt: string | null = null;
  let promptAt: string | null = null;
  let promptIndex = -1;
  let lastPromptRecord: string | null = null;
  let lastRecordAt: string | null = null;
  const texts: { i: number; text: string; at: string | null; final: boolean }[] = [];

  lines.forEach((line, i) => {
    // Cheap pre-filter: most lines are tool results, attachments, api requests.
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('"type":"last-prompt"')) return;
    const o = parseLine(line);
    if (!o) return;
    const at = typeof o.timestamp === "string" ? o.timestamp : null;
    if (o.type === "last-prompt") {
      if (typeof o.lastPrompt === "string") lastPromptRecord = o.lastPrompt;
      return;
    }
    if (o.isSidechain) return;
    if (o.type === "user" || o.type === "assistant") lastRecordAt = at ?? lastRecordAt;
    const p = promptText(o);
    if (p) {
      prompt = p;
      promptAt = at;
      promptIndex = i;
      return;
    }
    if (o.type === "assistant") {
      const m = o.message as { content?: unknown; stop_reason?: unknown } | undefined;
      const text = Array.isArray(m?.content) ? textOf(m.content) : null;
      if (text && text.trim()) texts.push({ i, text, at, final: m?.stop_reason === "end_turn" });
    }
  });

  if (!prompt && lastPromptRecord) prompt = lastPromptRecord;
  const after = texts.filter((t) => t.i > promptIndex);
  const final = [...after].reverse().find((t) => t.final);
  const latest = after[after.length - 1];
  const reply = final ?? latest ?? null;
  return {
    value: {
      prompt: prompt ? excerpt(prompt, PROMPT_MAX) : null,
      promptAt,
      reply: reply ? excerpt(reply.text, REPLY_MAX) : null,
      replyAt: reply?.at ?? null,
      replyPartial: !!reply && !final,
      model: null,
      lastRecordAt,
    },
    // No real prompt in this window: read further back (unless already whole).
    needMore: promptIndex < 0 && !whole,
  };
}

export async function readClaudeActivity(sessionId: string): Promise<ClaudeActivity | null> {
  const path = await findTranscript(sessionId);
  if (!path) return null;
  const res = await cachedByFile(path, parseClaudeTranscript);
  return res?.value ?? null;
}

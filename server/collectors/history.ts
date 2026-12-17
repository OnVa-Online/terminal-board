import { appendFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { config, paths } from "../config.ts";
import type { ClosedSession } from "../types.ts";

/** Local calendar day "YYYY-MM-DD". */
export function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Sessions the board saw open, then saw disappear (persisted in ~/.terminal-board/history.jsonl). */
export function appendClosed(entry: ClosedSession) {
  try {
    mkdirSync(config.dataDir, { recursive: true });
    appendFileSync(paths.history, JSON.stringify(entry) + "\n");
  } catch (e) {
    console.warn(`[history] cannot write ${paths.history}: ${(e as Error).message}`);
  }
}

export function readBoardHistory(day = localDay()): ClosedSession[] {
  let text = "";
  try {
    text = readFileSync(paths.history, "utf8");
  } catch {
    return [];
  }
  const out: ClosedSession[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as ClosedSession;
      if (e.at && localDay(new Date(e.at)) === day) out.push(e);
    } catch {
      /* skip a broken line */
    }
  }
  return out;
}

/**
 * Logs written by the global SessionEnd hook in the vault:
 * Memory/Sessions/YYMMDD-HHMMSS_session-<folder>.md, frontmatter `session_id`,
 * a "Dossier de travail : `…`" line and "terminée le … à HH:MM (reason)".
 */
export function parseSessionLog(fileName: string, text: string): ClosedSession | null {
  const m = fileName.match(/^(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})_session-.+\.md$/);
  if (!m) return null;
  // Antigravity journals (Stop hook, 15/12) are rewritten at every turn end, while the
  // conversation is still open: not a closure. The board sees agy close by its process.
  // Same for Vibe journals (vault .tools/vibe-hook.sh, 15/12): rewritten at every turn end.
  if (/^source:\s*(antigravity|vibe)\s*$/m.test(text)) return null;
  const [, yy, mo, dd, hh, mi, ss] = m;
  const at = new Date(2000 + Number(yy), Number(mo) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  const sessionId = text.match(/^session_id:\s*([\w-]+)\s*$/m)?.[1] ?? null;
  const cwd = text.match(/Dossier de travail\s*:\s*`([^`]+)`/)?.[1]?.normalize("NFC") ?? null;
  const reason = text.match(/terminée le .*?\(([^)]+)\)/)?.[1] ?? null;
  return { at: at.toISOString(), title: null, cwd, project: null, sessionId, source: "session-log", reason };
}

export function readSessionLogs(day = localDay()): ClosedSession[] {
  const dir = join(config.vault, "Memory", "Sessions");
  const prefix = day.slice(2).replaceAll("-", ""); // 2026-11-04 -> 261104
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix + "-") && n.includes("_session-"));
  } catch {
    return [];
  }
  const out: ClosedSession[] = [];
  for (const name of names) {
    try {
      const head = readFileSync(join(dir, name), "utf8").slice(0, 4_000);
      const entry = parseSessionLog(name, head);
      if (entry) out.push(entry);
    } catch {
      /* unreadable log */
    }
  }
  return out;
}

/**
 * Merge both sources, one line per session. When the board and the session
 * log both know a session, keep the board's title and the log's reason.
 */
export function mergeClosed(board: ClosedSession[], logs: ClosedSession[]): ClosedSession[] {
  const byKey = new Map<string, ClosedSession>();
  const keyOf = (e: ClosedSession, i: number, src: string) => e.sessionId ?? `${src}:${i}:${e.at}`;
  logs.forEach((e, i) => byKey.set(keyOf(e, i, "log"), e));
  board.forEach((e, i) => {
    const k = keyOf(e, i, "board");
    const prev = byKey.get(k);
    byKey.set(k, prev ? { ...prev, ...e, reason: prev.reason, cwd: e.cwd ?? prev.cwd } : e);
  });
  return [...byKey.values()].sort((a, b) => b.at.localeCompare(a.at));
}

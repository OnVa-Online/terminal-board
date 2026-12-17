import { execFile } from "node:child_process";

export type ProcessInfo = { command: string; startedAt: number | null };

/**
 * Command line and start time of the foreground process of each terminal.
 * `ps` is costly (≈50 ms of CPU per call, measured on 04/11), so a pid's
 * command is read once and cached; `ps` only runs when a new pid shows up.
 */
const cache = new Map<number, ProcessInfo | null>();
/** Agent child of a launcher pid (see `LAUNCHERS`), null when only the launcher runs. */
const launched = new Map<number, ProcessInfo | null>();

/** "  123 Fri Nov  6 08:22:01 2026 /opt/homebrew/bin/codex" (ps with LC_ALL=C). */
export function parsePsLine(line: string): [number, ProcessInfo] | null {
  const m = line.trim().match(/^(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/);
  if (!m) return null;
  const t = Date.parse(m[2]);
  return [Number(m[1]), { command: shortCommand(m[3]), startedAt: Number.isNaN(t) ? null : t }];
}

function runPs(pids: number[]): Promise<Map<number, ProcessInfo>> {
  return new Promise((resolve) => {
    const opts = { timeout: 2_000, env: { ...process.env, LC_ALL: "C" } };
    execFile("ps", ["-o", "pid=,lstart=,command=", "-p", pids.join(",")], opts, (_err, stdout) => {
      // ps exits 1 when some pids are gone: still parse what it printed.
      const map = new Map<number, ProcessInfo>();
      for (const line of (stdout ?? "").split("\n")) {
        const parsed = parsePsLine(line);
        if (parsed) map.set(parsed[0], parsed[1]);
      }
      resolve(map);
    });
  });
}

/**
 * Launchers: a foreground command that starts an agent as its own child, in
 * the same foreground process group (`ollama` → menu → `opencode --standalone`,
 * 17/11). Ghostty only gives the group leader's pid, so the agent is looked for
 * among the terminal's processes of that group. The agent shows up after the
 * menu and the menu comes back when it quits: a launcher is read again every
 * `LAUNCHER_RECHECK_MS` instead of being cached for good.
 */
export const LAUNCHERS = new Set(["ollama"]);
const AGENTS = new Set(["opencode", "codex", "claude", "antigravity", "vibe"]);
export const LAUNCHER_RECHECK_MS = 10_000;
const checkedAt = new Map<number, number>();

const firstWord = (command: string) => command.split(" ")[0];
export const isLauncher = (info: ProcessInfo | null | undefined) => !!info && LAUNCHERS.has(firstWord(info.command));

/** "  123   120 Fri Nov  6 08:22:01 2026 /opt/homebrew/bin/opencode" (ps -o pid=,pgid=,lstart=,command=). */
export function agentChild(psOutput: string, leader: number): ProcessInfo | null {
  for (const line of psOutput.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m || Number(m[2]) !== leader || Number(m[1]) === leader) continue;
    const parsed = parsePsLine(`${m[1]} ${m[3]}`);
    if (parsed && AGENTS.has(firstWord(parsed[1].command))) return parsed[1];
  }
  return null;
}

function runPsTty(tty: string): Promise<string> {
  const name = tty.replace(/^\/dev\//, "");
  if (!/^ttys\d+$/.test(name)) return Promise.resolve("");
  return new Promise((resolve) => {
    const opts = { timeout: 2_000, env: { ...process.env, LC_ALL: "C" } };
    execFile("ps", ["-o", "pid=,pgid=,lstart=,command=", "-t", name], opts, (_err, stdout) => resolve(stdout ?? ""));
  });
}

/**
 * `terminals`: pid and tty of each Ghostty terminal. For a launcher, the
 * agent child (command and start time) stands for the terminal when there is one.
 */
export async function readProcesses(
  terminals: { pid: number; tty: string }[],
  now = Date.now(),
): Promise<Map<number, ProcessInfo | null>> {
  const ttyOf = new Map(terminals.filter((t) => Number.isInteger(t.pid) && t.pid > 0).map((t) => [t.pid, t.tty]));
  const valid = [...ttyOf.keys()];
  const missing = valid.filter((p) => !cache.has(p));
  if (missing.length) {
    const found = await runPs(missing);
    for (const p of missing) cache.set(p, found.get(p) ?? null);
  }
  // Forget pids no terminal uses any more (pids get reused).
  for (const p of cache.keys()) if (!ttyOf.has(p)) cache.delete(p);
  for (const p of launched.keys()) if (!ttyOf.has(p)) launched.delete(p);
  for (const p of checkedAt.keys()) if (!ttyOf.has(p)) checkedAt.delete(p);
  const due = valid.filter((p) => isLauncher(cache.get(p)) && now - (checkedAt.get(p) ?? 0) >= LAUNCHER_RECHECK_MS);
  await Promise.all(
    due.map(async (p) => {
      checkedAt.set(p, now);
      launched.set(p, agentChild(await runPsTty(ttyOf.get(p) ?? ""), p));
    }),
  );
  return new Map(valid.map((p) => [p, launched.get(p) ?? cache.get(p) ?? null]));
}

/** "/opt/homebrew/bin/node /x/y/vite" -> "node vite"; "-zsh" -> "zsh". */
export function shortCommand(cmd: string): string {
  const parts = cmd.trim().split(/\s+/).slice(0, 4);
  return parts
    .map((p, i) => (i === 0 || p.startsWith("/") ? p.replace(/^-/, "").split("/").pop() ?? p : p))
    .join(" ")
    .slice(0, 60);
}

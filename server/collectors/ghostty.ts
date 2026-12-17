import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { config } from "../config.ts";
import type { DeskSample, RawTerminal } from "../types.ts";

/**
 * Read-only listing of every Ghostty terminal surface.
 *
 * One long-running `osascript` prints a JSON line every `pollMs`: launching
 * osascript on every read cost ≈1.3 % of a core on its own (measured 04/11).
 * It uses the application-level `terminals` element with bulk property reads
 * (5 Apple events per reading). The `tab` class is NOT used: in Ghostty 1.4
 * it does not reflect the real tabs (see vault Stack/Ghostty.md).
 * `app.running()` is checked first, so the board never launches Ghostty.
 * Step 4: the same loop reads the front app, the idle time, the focused Ghostty
 * terminal and (with the Accessibility permission) the front window title.
 * Each part has its own try/catch: a failure never breaks the terminal listing.
 */
const LOOP_SCRIPT = `
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run(argv) {
  const every = Number(argv[0]) || 2, max = Number(argv[1]) || 1800;
  const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
  const app = Application("Ghostty");
  let se = null, ax = "unknown";
  for (let n = 0; n < max; n++) {
    const line = {};
    let front = null;
    try {
      const f = $.NSWorkspace.sharedWorkspace.frontmostApplication;
      front = { app: ObjC.unwrap(f.localizedName) || null, bundle: ObjC.unwrap(f.bundleIdentifier) || null, pid: Number(f.processIdentifier) || 0 };
      front.idle = Math.round($.CGEventSourceSecondsSinceLastEventType(1, 0xFFFFFFFF));
    } catch (e) {
      front = front || { error: String(e) };
    }
    try {
      if (!app.running()) {
        line.running = false;
        line.terminals = [];
      } else {
        const t = app.terminals;
        const ids = t.id(), names = t.name(), cwds = t.workingDirectory(), ttys = t.tty(), pids = t.pid();
        const out = [];
        for (let i = 0; i < ids.length; i++) out.push({ id: ids[i], name: names[i], cwd: cwds[i], tty: ttys[i], pid: pids[i] });
        line.running = true;
        line.terminals = out;
        if (front && front.bundle === "com.mitchellh.ghostty") {
          try {
            const w = app.frontWindow();
            const ft = w.selectedTab().focusedTerminal();
            front.focus = { id: ft.id(), name: ft.name(), win: w.name() };
          } catch (e) {}
        }
      }
    } catch (e) {
      line.error = String(e);
    }
    // Front window title: System Events, needs the "Accessibility" permission.
    // Tried once per loop: after a refusal it is not asked again (no dialog loop).
    if (front && front.pid && front.bundle !== "com.mitchellh.ghostty" && front.bundle !== "com.apple.loginwindow" && ax !== "denied") {
      try {
        if (!se) se = Application("System Events");
        const ws = se.processes.whose({ unixId: front.pid })[0].windows;
        if (ws.length) {
          const w = ws[0];
          front.title = w.name();
          try { front.doc = w.attributes.byName("AXDocument").value(); } catch (e) {}
        }
        ax = "ok";
      } catch (e) {
        if (/-1719|-1743|-25211|assistive|not allowed|autoris/i.test(String(e))) ax = "denied";
      }
    }
    if (front) front.ax = ax;
    line.desk = front;
    stdout.writeData($(JSON.stringify(line) + "\\n").dataUsingEncoding($.NSUTF8StringEncoding));
    // Run loop, not delay(): NSWorkspace only learns about app switches from run loop notifications.
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(every));
  }
  return "";
}
`;

export type GhosttyResult =
  | { ok: true; running: boolean; terminals: RawTerminal[] }
  | { ok: false; error: string };

export function runJxa(script: string, args: string[] = [], timeoutMs = config.ghosttyTimeoutMs): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "osascript",
      ["-l", "JavaScript", "-e", script, ...args],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const reason = (err as NodeJS.ErrnoException & { killed?: boolean }).killed ? "timeout" : stderr.trim() || err.message;
          reject(new Error(reason));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

const nfc = (s: unknown) => (typeof s === "string" ? s.normalize("NFC") : "");

type LoopLine = { running?: boolean; terminals?: Record<string, unknown>[]; error?: string; desk?: Record<string, unknown> | null };

export function parseListing(line: string | LoopLine): { running: boolean; terminals: RawTerminal[] } {
  const data = (typeof line === "string" ? JSON.parse(line) : line) as LoopLine;
  if (data.error) throw new Error(data.error);
  return {
    running: Boolean(data.running),
    terminals: (data.terminals ?? []).map((t) => ({
      id: nfc(t.id),
      name: nfc(t.name),
      cwd: nfc(t.cwd).replace(/\/+$/, "") || "/",
      tty: nfc(t.tty),
      pid: Number(t.pid) || 0,
    })),
  };
}

const str = (v: unknown) => (typeof v === "string" && v ? v.normalize("NFC") : null);

/** The front app part of a loop line (null when the loop could not read it). */
export function parseDesk(data: LoopLine): DeskSample | null {
  const d = data.desk;
  if (!d || typeof d !== "object" || d.error) return null;
  const f = d.focus as Record<string, unknown> | undefined;
  return {
    app: str(d.app),
    bundle: str(d.bundle),
    pid: Number(d.pid) || 0,
    idle: typeof d.idle === "number" && Number.isFinite(d.idle) ? d.idle : null,
    title: str(d.title),
    doc: str(d.doc),
    ax: d.ax === "ok" || d.ax === "denied" ? d.ax : "unknown",
    focus: f && str(f.id) ? { id: str(f.id)!, name: str(f.name) ?? "", win: str(f.win) ?? "" } : null,
  };
}

/**
 * Keeps the osascript loop alive and hands out its latest reading.
 * A reading older than one period + the timeout counts as a failure
 * ("timeout"); after three periods without news the loop is restarted.
 * The loop also exits by itself after `max` readings (≈1 h), to stay small.
 */
export class GhosttyWatcher {
  private child: ChildProcess | null = null;
  private latest: { at: number; result: GhosttyResult } | null = null;
  private latestDesk: { at: number; desk: DeskSample | null } | null = null;
  private startedAt = 0;
  private stopped = false;
  private restartTimer: NodeJS.Timeout | null = null;

  start() {
    this.stopped = false;
    this.spawnLoop();
  }

  stop() {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.child?.kill();
    this.child = null;
  }

  private spawnLoop() {
    const every = String(config.pollMs / 1000);
    const child = spawn("osascript", ["-l", "JavaScript", "-e", LOOP_SCRIPT, every, "1800"], { stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    this.startedAt = Date.now();
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const at = Date.now();
      let data: LoopLine;
      try {
        data = JSON.parse(line) as LoopLine;
      } catch (e) {
        this.latest = { at, result: { ok: false, error: (e as Error).message } };
        return;
      }
      this.latestDesk = { at, desk: parseDesk(data) };
      try {
        this.latest = { at, result: { ok: true, ...parseListing(data) } };
      } catch (e) {
        this.latest = { at, result: { ok: false, error: (e as Error).message } };
      }
    });
    let stderr = "";
    child.stderr!.on("data", (d) => (stderr = (stderr + d).slice(-500)));
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null;
      if (code && stderr.trim()) this.latest = { at: Date.now(), result: { ok: false, error: stderr.trim().split("\n").pop()! } };
      if (!this.stopped) this.restartTimer = setTimeout(() => this.spawnLoop(), code ? 5_000 : 200);
    });
  }

  /** Latest front app reading, if fresh. */
  desk(now = Date.now()): DeskSample | null {
    const maxAge = config.pollMs + config.ghosttyTimeoutMs;
    return this.latestDesk && now - this.latestDesk.at <= maxAge ? this.latestDesk.desk : null;
  }

  read(now = Date.now()): GhosttyResult {
    const maxAge = config.pollMs + config.ghosttyTimeoutMs;
    if (this.latest && now - this.latest.at <= maxAge) return this.latest.result;
    if (this.child && now - Math.max(this.latest?.at ?? 0, this.startedAt) > 3 * config.pollMs + config.ghosttyTimeoutMs) {
      this.child.kill(); // stuck: the exit handler restarts it
    }
    if (!this.latest) return { ok: false, error: "starting" };
    return { ok: false, error: "timeout" };
  }
}

/**
 * Claude Code writes its state in the terminal title: "✳" at rest, a spinner
 * glyph ("◐", braille, …) while working.
 */
const IDLE_GLYPHS = ["✳"];
const BUSY_GLYPHS = ["◐", "◓", "◑", "◒", "✻", "✽", "✶", "✢"];
const BRAILLE = /^[⠀-⣿]/u;

export function parseTitle(name: string): { title: string; symbolState: "busy" | "idle" | null } {
  const trimmed = name.trim();
  const first = [...trimmed][0] ?? "";
  let symbolState: "busy" | "idle" | null = null;
  if (IDLE_GLYPHS.includes(first)) symbolState = "idle";
  else if (BUSY_GLYPHS.includes(first) || BRAILLE.test(first)) symbolState = "busy";
  const title = symbolState ? trimmed.slice(first.length).trim() : trimmed;
  return { title: title || trimmed, symbolState };
}

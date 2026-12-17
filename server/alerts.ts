import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { config } from "./config.ts";
import type { AlertsState, DeskNow, IntentState, Terminal } from "./types.ts";

/**
 * Step 5: ntfy alerts when a session waits for the user ("Mairie de Val-Fleuri : une session t'attend").
 * - Off unless `TB_NTFY=1` (nothing leaves the Mac by default). The click opens the page through
 *   Tailscale when TB_TAILSCALE=1, otherwise the alert has no link.
 * - Topic: macOS keychain, account `terminal-board`, service `ntfy-topic` (the user adds it; separate from
 *   the Manager's). No topic → alerts off. The topic is never logged nor sent to the page.
 * - ntfy.sh is a public service: the text is the project name and a fixed phrase, never a prompt,
 *   a reply, a title or a path.
 * - One alert per waiting episode (terminal + session), after `alertAfterMs`, and only while the user
 *   is not at the Mac in a terminal. Sessions already waiting when the board starts never alert.
 * - Step 6: one ntfy drift alert per drift episode (block + run elsewhere). Never held: drift
 *   happens at the Mac. Text: the projet du moment and a fixed phrase. A drift already on at
 *   startup never alerts. The Mac side is a browser notification from the page (web/src/notify.ts):
 *   `osascript display notification` shows nothing on the user's macOS 15 (tested 07/11).
 * - Step 6: one ntfy alert when a timed block runs out ("Mairie de Val-Fleuri : bloc terminé"),
 *   not when the user stops it, nor for "until the evening", nor for a block that ended before the
 *   board started. Not held either: the phone is the reminder when the user left the Mac. The Mac
 *   side is the page (chime + browser notification).
 * - Step 10d: one ntfy alert « <projet> : une tâche validée t'attend » for a task validated by a click and still
 *   open, at the start of a free slot of the agenda (25 min or more), 2 a day at most, never during a block nor a
 *   « Plus tard ». On since the user agreed to the text (20/11); `TB_NTFY_TASKS=0` turns it off.
 */

const run = (file: string, args: string[], env?: NodeJS.ProcessEnv) =>
  new Promise<string | null>((resolve) => {
    execFile(file, args, { timeout: 5_000, env: env ? { ...process.env, ...env } : process.env }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });

/** ntfy topic rule: letters, digits, `-` and `_`, 64 characters at most. */
export const validTopic = (t: string) => /^[\w-]{1,64}$/.test(t);

export async function readTopic(): Promise<{ topic: string | null; error: "no-topic" | "invalid-topic" | null }> {
  const t = await run("/usr/bin/security", ["find-generic-password", "-a", "terminal-board", "-s", "ntfy-topic", "-w"]);
  if (!t) return { topic: null, error: "no-topic" };
  return validTopic(t) ? { topic: t, error: null } : { topic: null, error: "invalid-topic" };
}

const TAILSCALE = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];

/** https://<mac>.<tailnet>.ts.net/ when TB_TAILSCALE=1 and Tailscale runs (the page is served there by `tailscale serve`). */
export async function readPublicUrl(): Promise<string | null> {
  if (!config.tailscaleEnabled) return null;
  const bin = TAILSCALE.find((p) => existsSync(p));
  if (!bin) return null;
  // Without a terminal (launchd service), the Tailscale app binary starts its GUI and fails
  // unless told to act as the CLI.
  const out = await run(bin, ["status", "--json"], { TAILSCALE_BE_CLI: "1" });
  try {
    const name = (JSON.parse(out ?? "") as { Self?: { DNSName?: unknown } }).Self?.DNSName;
    return typeof name === "string" && name ? `https://${name.replace(/\.$/, "")}/` : null;
  } catch {
    return null;
  }
}

export const alertText = (project: string | null) => `${project ?? "Hors projet"} : une session t'attend`;
export const driftText = (project: string) => `Dérive : retour à ${project} ?`;
export const blockEndText = (project: string) => `${project} : bloc terminé`;
/** Step 10d (text agreed by the user on 20/11): fixed text, the project name at most. */
export const taskReminderText = (project: string) => `${project} : une tâche validée t'attend`;

type Episode = { since: number; sent: boolean };
type Kind = "waiting" | "drift" | "block-end" | "task-reminder";
export type Sender = (text: string, kind: Kind) => Promise<void>;

export class Alerts {
  private topic: string | null = null;
  private publicUrl: string | null = null;
  private checkedAt = 0;
  private checking = false;
  private episodes = new Map<string, Episode>();
  private primed = false;
  private lastSentAt: string | null = null;
  private error: string | null = config.ntfyEnabled ? "no-topic" : "disabled";
  private sender: Sender | null;
  /** Drift episodes already alerted (or already on at startup), by block start + run start. */
  private driftSeen: string | null = null;
  private driftPrimed = false;
  /** Last finished block already seen (or already there at startup), by start + end. */
  private blockSeen: string | null = null;
  private blockPrimed = false;

  /** `sender` is for tests: it replaces the ntfy call and counts as a configured topic. */
  constructor(sender?: Sender) {
    this.sender = sender ?? null;
    if (sender) this.error = null;
  }

  get state(): AlertsState {
    return { enabled: !!this.sender || !!this.topic, dryRun: config.ntfyDryRun, error: this.error, lastSentAt: this.lastSentAt, publicUrl: this.publicUrl };
  }

  /** Keychain and Tailscale, re-read every 5 min while one is missing (no restart needed after the user adds them). Off without TB_NTFY=1. */
  async refresh(force = false) {
    const urlDone = this.publicUrl || !config.tailscaleEnabled;
    if (!config.ntfyEnabled || this.sender || this.checking || (!force && (Date.now() - this.checkedAt < 5 * 60_000 || (this.topic && urlDone)))) return;
    this.checking = true;
    try {
      const [read, url] = await Promise.all([this.topic ? { topic: this.topic, error: null } : readTopic(), this.publicUrl ? this.publicUrl : readPublicUrl()]);
      this.topic = read.topic;
      this.publicUrl = url;
      if (read.error) this.error = read.error;
      else if (this.error === "no-topic" || this.error === "invalid-topic") this.error = null;
    } finally {
      this.checkedAt = Date.now();
      this.checking = false;
    }
  }

  /**
   * Called on each successful reading of the terminals. `idle` is the seconds since the last
   * keyboard / mouse event: the alert is held only while the user is actually at a terminal (input in
   * the last 30 s), not merely "present" (5 min), or leaving the Mac with Ghostty in front would
   * delay it by 5 min. Unknown idle falls back to `present`.
   */
  update(terminals: Terminal[], desk: DeskNow | null, now = Date.now(), idle: number | null = null) {
    const live = new Set<string>();
    const atKeyboard = idle !== null ? idle < config.alertAfterMs / 1000 : !!desk?.present;
    const atTerminal = !!desk && atKeyboard && !desk.locked && desk.kind === "terminal";
    for (const t of terminals) {
      if (t.agent === "none" || t.state !== "waiting") continue;
      const key = `${t.id}|${t.sessionId ?? ""}`;
      live.add(key);
      let ep = this.episodes.get(key);
      if (!ep) {
        ep = { since: now, sent: !this.primed };
        this.episodes.set(key, ep);
      }
      if (ep.sent || atTerminal || now - ep.since < config.alertAfterMs) continue;
      ep.sent = true;
      void this.send(alertText(t.project), "waiting");
    }
    for (const key of this.episodes.keys()) if (!live.has(key)) this.episodes.delete(key);
    this.primed = true;
  }

  /** Step 6: called on each reading with the current block. One alert per drift episode. */
  drift(current: IntentState["current"]) {
    const d = current?.drift;
    const key = current && d ? `${current.startedAt}|${d.since}` : null;
    const fresh = key !== null && key !== this.driftSeen && this.driftPrimed;
    if (key !== null) this.driftSeen = key;
    this.driftPrimed = true;
    if (!fresh || !current) return;
    void this.send(driftText(current.project), "drift");
  }

  /** Step 6: called on each reading with the last finished block. One alert when a timer runs out. */
  blockEnd(last: IntentState["last"]) {
    const key = last ? `${last.start}|${last.end}` : null;
    const fresh = key !== null && key !== this.blockSeen && this.blockPrimed;
    if (key !== null) this.blockSeen = key;
    this.blockPrimed = true;
    if (!fresh || !last?.timeUp) return;
    void this.send(blockEndText(last.project), "block-end");
  }

  /**
   * Step 10d: a validated task waits and a free slot of the agenda has started (the decision is `alertDue`, the count
   * and the 2 a day are kept by the caller). Not held while the user is at the Mac: it is a nudge for a free moment.
   */
  taskReminder(project: string) {
    void this.send(taskReminderText(project), "task-reminder");
  }

  private async send(text: string, kind: Kind) {
    if (this.sender) {
      await this.sender(text, kind);
      this.lastSentAt = new Date().toISOString();
      return;
    }
    if (!this.topic) return;
    if (config.ntfyDryRun) {
      console.log(`[alerts] dry run, not sent: "${text}"`);
      this.lastSentAt = new Date().toISOString();
      return;
    }
    try {
      const tags = { waiting: "hourglass_flowing_sand", drift: "warning", "block-end": "bell", "task-reminder": "memo" }[kind];
      const headers: Record<string, string> = { Title: "Terminal Board", Tags: tags, Priority: kind === "waiting" ? "high" : "default" };
      if (this.publicUrl) headers.Click = this.publicUrl;
      const res = await fetch(`${config.ntfyServer}/${this.topic}`, { method: "POST", body: text, headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.lastSentAt = new Date().toISOString();
      this.error = null;
    } catch (e) {
      this.error = `send-failed: ${(e as Error).message}`;
      console.warn(`[alerts] ntfy send failed: ${(e as Error).message}`);
    }
  }
}

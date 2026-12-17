import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { config, paths } from "./config.ts";
import { dayKey } from "./freeslots.ts";
import { reminderId } from "./reminders.ts";
import type { Reminder } from "./types.ts";

/**
 * Step 10d: the tasks the user validated with a click, in ~/.terminal-board/validated.json (project, FULL text,
 * click time, snooze) plus the ntfy count of the day. The text is kept in full on purpose (plan 20/11):
 * `Superviseur/journal-board.md` cuts it at 70 characters. Never written to the vault, never sent anywhere
 * (the ntfy text is fixed). Written once per click / snooze / alert, atomically.
 */

type Store = { v: 1; items: Reminder[]; alerts: { day: string; count: number; lastAt: number } };

const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export class ValidatedStore {
  items: Reminder[] = [];
  private alerts: Store["alerts"] = { day: "", count: 0, lastAt: 0 };
  private file: string;
  private keepDays: number;

  constructor(file = paths.validated, keepDays = config.reminderKeepDays) {
    this.file = file;
    this.keepDays = keepDays;
  }

  load(now = new Date()) {
    try {
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Store>;
      this.items = (Array.isArray(raw.items) ? raw.items : [])
        .filter((r): r is Reminder => !!r && isStr(r.project) && isStr(r.text) && isStr(r.at) && !Number.isNaN(Date.parse(r.at)))
        .map((r) => ({ id: reminderId(r.project, r.text), project: r.project, text: r.text, at: r.at, snoozeUntil: isStr(r.snoozeUntil) && !Number.isNaN(Date.parse(r.snoozeUntil)) ? r.snoozeUntil : null }));
      const a = raw.alerts;
      if (a && typeof a.day === "string" && Number.isFinite(a.count) && Number.isFinite(a.lastAt)) this.alerts = { day: a.day, count: a.count, lastAt: a.lastAt };
    } catch {
      this.items = [];
    }
    this.prune(now);
  }

  /** Drops what is too old (the task still open is checked against the kanban when shown). */
  private prune(now: Date) {
    const oldest = now.getTime() - this.keepDays * 86_400_000;
    const kept = this.items.filter((r) => Date.parse(r.at) >= oldest);
    if (kept.length !== this.items.length) {
      this.items = kept;
      this.save();
    }
  }

  /** A click validated this task: a fresh reminder (a task validated again restarts its clock and clears its snooze). */
  add(project: string, text: string, now = new Date()) {
    const id = reminderId(project, text);
    this.items = [...this.items.filter((r) => r.id !== id), { id, project, text, at: now.toISOString(), snoozeUntil: null }];
    this.prune(now);
    this.save();
  }

  snooze(id: string, until: Date): boolean {
    const r = this.items.find((x) => x.id === id);
    if (!r) return false;
    r.snoozeUntil = until.toISOString();
    this.save();
    return true;
  }

  /** ntfy alerts sent today, and when the last one went out. */
  sentToday(now: Date): { count: number; lastAt: number } {
    return this.alerts.day === dayKey(now) ? { count: this.alerts.count, lastAt: this.alerts.lastAt } : { count: 0, lastAt: 0 };
  }

  noteAlert(now: Date) {
    const t = this.sentToday(now);
    this.alerts = { day: dayKey(now), count: t.count + 1, lastAt: now.getTime() };
    this.save();
  }

  private save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const data: Store = { v: 1, items: this.items, alerts: this.alerts };
      writeFileSync(this.file + ".tmp", JSON.stringify(data) + "\n", { mode: 0o600 });
      renameSync(this.file + ".tmp", this.file);
    } catch (e) {
      console.warn(`[validated] write failed: ${(e as Error).message}`);
    }
  }
}

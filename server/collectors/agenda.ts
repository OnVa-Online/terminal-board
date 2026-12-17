import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { config, paths } from "../config.ts";
import { localDay } from "./history.ts";
import type { AgendaEvent, AgendaState } from "../types.ts";

/**
 * Step 5: the agenda, read from the macOS Calendar database. Calendar.app syncs
 * the Google accounts (CalDAV) into ~/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb:
 * nothing to connect, no AI call, no network.
 * - Internal format (like the Claude session registry): any failure gives `ok: false`, never a crash.
 * - Opened read-only and closed right after each reading. Never `immutable=1`: the WAL holds the recent changes.
 * - Only occurrences of events (`entity_type` 2) in the window, not hidden, not cancelled (status 3).
 * - Titles stay in memory: never logged, never written, never sent to ntfy.
 */

/** Core Data dates count seconds from 2001-01-01 UTC. */
const EPOCH_2001 = 978_307_200;
export const fromCoreData = (s: number) => new Date((s + EPOCH_2001) * 1000);
export const toCoreData = (d: Date) => d.getTime() / 1000 - EPOCH_2001;

type AgendaConfig = { exclude: Set<string>; match: { text: string; project: string }[] };

/** Lowercase, no accents, dashes and apostrophes as spaces: "Val-F" ~ "st clar". */
export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[-–—'’_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function loadAgendaConfig(file = paths.agendaConfig): AgendaConfig {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { exclude?: unknown[]; match?: { text?: unknown; project?: unknown }[] };
    return {
      exclude: new Set((raw.exclude ?? []).filter((x): x is string => typeof x === "string").map(fold)),
      match: (raw.match ?? [])
        .filter((m): m is { text: string; project: string } => typeof m.text === "string" && typeof m.project === "string" && m.text.trim() !== "")
        .map((m) => ({ text: fold(m.text), project: m.project.normalize("NFC") })),
    };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[agenda] bad config/agenda.json: ${(e as Error).message}`);
    return { exclude: new Set(), match: [] };
  }
}

/** Longest config rule found in the title or calendar name, then the longest vault project name in the title (5+ characters). */
export function eventProject(title: string, calendar: string, names: string[], cfg: AgendaConfig): string | null {
  const t = ` ${fold(title)} `;
  const c = ` ${fold(calendar)} `;
  let rule: { text: string; project: string } | null = null;
  for (const m of cfg.match) if ((t.includes(` ${m.text} `) || c.includes(` ${m.text} `)) && (!rule || m.text.length > rule.text.length)) rule = m;
  if (rule) return rule.project;
  let best: string | null = null;
  for (const n of names) {
    const f = fold(n);
    if (f.length >= 5 && t.includes(` ${f} `) && (!best || f.length > fold(best).length)) best = n;
  }
  return best;
}

export type OccurrenceRow = {
  id: number;
  day: number;
  occ: number;
  occEnd: number | null;
  title: string | null;
  allDay: number;
  start: number | null;
  end: number | null;
  status: number | null;
  hidden: number | null;
  calendar: string | null;
  storeDisabled: number | null;
};

/** Rows of OccurrenceCache → events, sorted, one per occurrence and day, duplicates (same title and start) merged. */
export function toEvents(rows: OccurrenceRow[], names: string[], cfg: AgendaConfig): AgendaEvent[] {
  const seen = new Set<string>();
  const out: AgendaEvent[] = [];
  for (const r of rows) {
    if (r.hidden || r.status === 3 || r.storeDisabled) continue;
    const calendar = r.calendar ?? "";
    if (cfg.exclude.has(fold(calendar))) continue;
    const title = (r.title ?? "").trim() || "(sans titre)";
    const allDay = r.allDay === 1;
    const day = localDay(fromCoreData(r.day));
    // All-day events are "floating": the occurrence and its day are local midnight.
    const start = allDay ? fromCoreData(r.day) : fromCoreData(r.occ);
    const length = r.start !== null && r.end !== null ? Math.max(0, r.end - r.start) : null;
    const endS = allDay ? (length !== null ? r.day + Math.round(length) : null) : r.occEnd ?? (length !== null ? r.occ + length : null);
    const key = `${fold(title)}|${allDay ? day : start.toISOString()}|${day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `${r.id}:${r.occ}:${day}`,
      title,
      calendar,
      start: start.toISOString(),
      end: endS !== null ? fromCoreData(endS).toISOString() : null,
      allDay,
      day,
      project: eventProject(title, calendar, names, cfg),
    });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title, "fr"));
}

const SQL = `
  SELECT o.event_id AS id, o.day AS day, o.occurrence_date AS occ, o.occurrence_end_date AS occEnd,
         i.summary AS title, i.all_day AS allDay, i.start_date AS start, i.end_date AS end,
         i.status AS status, i.hidden AS hidden, c.title AS calendar, s.disabled AS storeDisabled
  FROM OccurrenceCache o
  JOIN CalendarItem i ON i.ROWID = o.event_id
  JOIN Calendar c ON c.ROWID = o.calendar_id
  LEFT JOIN Store s ON s.ROWID = o.store_id
  WHERE o.day >= ? AND o.day < ? AND i.entity_type = 2 AND o.next_reminder_date IS NULL`;

export const emptyAgenda = (error: string | null = "starting"): AgendaState => ({ ok: false, error, days: config.agendaDays, events: [] });

/** Today (local) and the next `days - 1` days. */
export function readAgenda(names: string[], now = new Date(), db = config.calendarDb, days = config.agendaDays): AgendaState {
  if (!existsSync(db)) return emptyAgenda("no-calendar");
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  let conn: DatabaseSync | null = null;
  try {
    conn = new DatabaseSync(db, { readOnly: true });
    const rows = conn.prepare(SQL).all(toCoreData(from), toCoreData(to)) as unknown as OccurrenceRow[];
    return { ok: true, error: null, days, events: toEvents(rows, names, loadAgendaConfig()) };
  } catch (e) {
    const msg = (e as Error).message;
    return emptyAgenda(/authori[sz]ation|not permitted|EPERM|unable to open/i.test(msg) ? "denied" : "unreadable");
  } finally {
    conn?.close();
  }
}

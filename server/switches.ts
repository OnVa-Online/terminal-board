/**
 * Step 6: context switches, counted from the minutes the time log settles.
 * - A switch counts when another project holds at least `minRun` minutes in a
 *   row: a glance at another project (or a quick answer to a waiting session)
 *   does not count. Minutes without a project are neutral: they neither break
 *   the current block nor count as a switch.
 * - After `pauseMinutes` without any present minute, it is a pause: the next
 *   project starts a new block, not a switch.
 * - Longest block of the day: minutes on the same project between two switches.
 * Only counts and project names are kept (no title, no file name).
 */

export type SwitchDay = {
  switches: number;
  /** Switches per hour of the day (0–23, local time). */
  byHour: number[];
  longest: { project: string; minutes: number } | null;
  /** Current block. */
  run: { project: string; minutes: number } | null;
  /** Another project, not held long enough yet to be a switch. */
  candidate: { project: string; minutes: number; start: string } | null;
  /** Minute key ("YYYY-MM-DDTHH:MM") of the last present minute. */
  lastPresent: string | null;
};

export type SwitchOptions = { minRun: number; pauseMinutes: number };

export const emptySwitchDay = (): SwitchDay => ({
  switches: 0,
  byHour: Array.from({ length: 24 }, () => 0),
  longest: null,
  run: null,
  candidate: null,
  lastPresent: null,
});

/** "YYYY-MM-DDTHH:MM" (local) -> epoch ms. Date-time strings without offset are local time. */
export const minuteTime = (key: string) => new Date(key).getTime();

const isRun = (v: unknown): v is { project: string; minutes: number } =>
  !!v && typeof (v as { project?: unknown }).project === "string" && Number.isFinite((v as { minutes?: unknown }).minutes);

/** A day read back from disk; anything malformed starts empty. */
export function readSwitchDay(raw: unknown): SwitchDay {
  const d = emptySwitchDay();
  if (!raw || typeof raw !== "object") return d;
  const r = raw as Record<string, unknown>;
  if (Number.isFinite(r.switches)) d.switches = r.switches as number;
  if (Array.isArray(r.byHour) && r.byHour.length === 24 && r.byHour.every(Number.isFinite)) d.byHour = [...(r.byHour as number[])];
  if (isRun(r.longest)) d.longest = { project: r.longest.project, minutes: r.longest.minutes };
  if (isRun(r.run)) d.run = { project: r.run.project, minutes: r.run.minutes };
  const cand = r.candidate as { start?: unknown } | null | undefined;
  if (isRun(cand) && typeof cand.start === "string") d.candidate = { project: cand.project, minutes: cand.minutes, start: cand.start };
  if (typeof r.lastPresent === "string") d.lastPresent = r.lastPresent;
  return d;
}

function keepLongest(d: SwitchDay) {
  if (d.run && (!d.longest || d.run.minutes > d.longest.minutes)) d.longest = { ...d.run };
}

/** One present minute: `project` "" = present, no project. Mutates and returns `d`. */
export function stepSwitch(d: SwitchDay, key: string, project: string, opts: SwitchOptions): SwitchDay {
  if (d.lastPresent && minuteTime(key) - minuteTime(d.lastPresent) > opts.pauseMinutes * 60_000) {
    d.run = null;
    d.candidate = null;
  }
  d.lastPresent = key;
  if (!project) return d;
  if (!d.run) {
    d.run = { project, minutes: 1 };
  } else if (project === d.run.project) {
    d.run.minutes++;
    d.candidate = null;
  } else {
    if (d.candidate?.project === project) d.candidate.minutes++;
    else d.candidate = { project, minutes: 1, start: key };
    if (d.candidate.minutes >= opts.minRun) {
      d.switches++;
      d.byHour[Number(d.candidate.start.slice(11, 13))]++;
      d.run = { project, minutes: d.candidate.minutes };
      d.candidate = null;
    }
  }
  keepLongest(d);
  return d;
}

/** The current block, if it is still going (no pause since its last minute). */
export function currentRun(d: SwitchDay | undefined, now: Date, pauseMinutes: number): { project: string; minutes: number } | null {
  if (!d?.run || !d.lastPresent) return null;
  return now.getTime() - minuteTime(d.lastPresent) - 60_000 > pauseMinutes * 60_000 ? null : { ...d.run };
}

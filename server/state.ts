import { config } from "./config.ts";
import { GhosttyWatcher, parseTitle, type GhosttyResult } from "./collectors/ghostty.ts";
import { forgetTranscripts, readClaudeActivity, readClaudeSession, type ClaudeActivity, type ClaudeSession } from "./collectors/claude.ts";
import { readCodexSessions, type CodexSession } from "./collectors/codex.ts";
import { readOpencodeSessions, type OpencodeSession } from "./collectors/opencode.ts";
import { readAntigravitySessions, type AntigravitySession } from "./collectors/antigravity.ts";
import { readVibeSessions, type VibeSession } from "./collectors/vibe.ts";
import { readProcesses } from "./collectors/processes.ts";
import { WaitingStore, pickHookInput } from "./waiting.ts";
import { ProjectResolver } from "./collectors/projects.ts";
import { readKanbanFiles, type KanbanFiles } from "./collectors/kanban.ts";
import { proposalFirstLine, readProposals } from "./collectors/proposals.ts";
import { readBriefQuestion } from "./collectors/brief.ts";
import { choiceAnswer, isChoice, planOption } from "./briefoptions.ts";
import {
  NATURES,
  NEW_STATUTS,
  answerAppend,
  answerFileText,
  answerRel,
  changelogBlock,
  checkProjectName,
  cleanAnswer,
  cleanLine,
  entryNoteText,
  checkFolder,
  entryRel,
  etatNoteText,
  etatRel,
  journalNoteText,
  journalRel,
  type Nature,
  type NewStatut,
} from "./projectcreate.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { VaultWriter, appendLine, applyTaskOp, type TaskLine, describeChanges, etatValue, markProposal, oneLine, parseProposal, planMove, proposalProject, readTaskSection, rev, setField, taskLine, tickLine, type Edit, type TaskOp, type WriteResult } from "./vaultwrite.ts";
import { appendClosed, localDay, mergeClosed, readBoardHistory, readSessionLogs } from "./collectors/history.ts";

/** Step 11a: longest free note (characters), the same limit as the field of the page. */
export const NOTE_MAX = 300;
import { driveRootOf, emptyDrive, rootProject, scanDrive, type DriveIndex } from "./collectors/drive.ts";
import { RecentApps, readDesk } from "./collectors/desk.ts";
import { TimeTracker, dayOf } from "./timelog.ts";
import { IntentTracker } from "./intent.ts";
import { followUps, wipState } from "./wip.ts";
import { emptyAgenda, readAgenda } from "./collectors/agenda.ts";
import { emptyBilling, readBilling } from "./collectors/billing.ts";
import { Alerts } from "./alerts.ts";
import { ValidatedStore } from "./validated.ts";
import { activeReminders, alertDue, laterTime } from "./reminders.ts";
import { UsageScanner, emptyUsage, loadPrices } from "./collectors/usage.ts";
import { UsageBook, usagePeriods, usageSummary } from "./usagebook.ts";
import { readDoneToday } from "./collectors/done.ts";
import { dirname, join } from "node:path";
import {
  AGENT_LABEL,
  type AgendaState,
  type AgentKind,
  type BilanState,
  type BillingState,
  type BoardState,
  type BriefQuestion,
  type ClosedSession,
  type DeskSample,
  type DoneLine,
  type DriveState,
  type KanbanColumn,
  type ProjectCard,
  type Proposal,
  type RawTerminal,
  type Terminal,
  type TokenCost,
  USAGE_AGENTS,
} from "./types.ts";

type Listener = (state: BoardState) => void;

/** Step 9c: the Bilan before the first readings. */
export function emptyBilan(): BilanState {
  const z = () => ({ tokens: 0, cost: 0, unpriced: 0 });
  const a = () => ({ all: z(), claude: z(), codex: z(), antigravity: z(), vibe: z() });
  return {
    time: { since: null, totals: { day: 0, week: 0, month: 0, total: 0 }, byProject: [] },
    usage: { since: { claude: null, codex: null, antigravity: null, vibe: null }, history: "idle", totals: { day: a(), week: a(), month: a(), total: a() }, byProject: [], unpriced: [] },
    eur: null,
    done: [],
    followUp: [],
    followUpDays: config.followUpDays,
    blocks: [],
  };
}

/** Base names (without .md) of the notes of the vault, for the 8c name check (Obsidian resolves [[X]] by file name). */
function vaultNoteNames(vault: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      if (e.isDirectory()) walk(join(dir, e.name), depth + 1);
      else if (e.name.endsWith(".md")) out.push(e.name.slice(0, -3));
    }
  };
  walk(vault, 0);
  return out;
}

const SHELLS = new Set(["zsh", "bash", "fish", "sh", "login"]);
const isShell = (command: string | null) => command !== null && SHELLS.has(command.split(" ")[0]);

/** Agents recognised by their foreground process (Claude is found by its registry first). */
export function agentOf(command: string | null): AgentKind | null {
  const first = command?.split(" ")[0] ?? "";
  if (first === "codex") return "codex";
  if (first === "opencode") return "opencode";
  // `agy` is a wrapper script that execs the `antigravity` binary (Homebrew cask antigravity-cli).
  if (first === "antigravity" || first === "agy") return "antigravity";
  // Mistral Vibe: `vibe` (its children vibe-app-server, vibe-background are not foreground).
  if (first === "vibe") return "vibe";
  if (first === "claude") return "claude";
  return null;
}

export function buildTerminal(
  raw: RawTerminal,
  session: ClaudeSession | null,
  command: string | null,
  project: string | null,
): Terminal {
  const { title, symbolState } = parseTitle(raw.name);
  const base = {
    id: raw.id,
    title,
    cwd: raw.cwd,
    tty: raw.tty,
    pid: raw.pid,
    command,
    project,
    remoteControl: false,
    rawStatus: null as string | null,
    activity: null,
    waiting: null,
    sessionNote: null,
  };
  if (session) {
    const s = session.status;
    return {
      ...base,
      agent: "claude",
      state: s === "busy" || s === "idle" ? s : s === "waiting" || s === "blocked" ? "waiting" : s ? "other" : symbolState ?? "unknown",
      rawStatus: s && s !== "busy" && s !== "idle" ? s : null,
      stateSource: s ? "registry" : symbolState ? "title" : null,
      since: session.statusUpdatedAt,
      sessionId: session.sessionId,
      remoteControl: session.remoteControl,
    };
  }
  const agent = agentOf(command);
  if (agent === "codex" || agent === "opencode" || agent === "antigravity" || agent === "vibe") {
    return { ...base, agent, state: "unknown", stateSource: null, since: null, sessionId: null };
  }
  if (symbolState && !isShell(command)) {
    // Fallback: no registry file, but the title carries Claude Code's state glyph
    // (and the foreground process is not a bare shell: a glyph can outlive Claude).
    return { ...base, agent: "claude", state: symbolState, stateSource: "title", since: null, sessionId: null };
  }
  return { ...base, agent: "none", state: "unknown", stateSource: null, since: null, sessionId: null };
}

/** Claude details: transcript excerpts, and "waiting" from the Notification hook. */
export function withClaudeDetail(t: Terminal, activity: ClaudeActivity | null, waiting: Terminal["waiting"]): Terminal {
  const { lastRecordAt: _l, ...rest } = activity ?? { lastRecordAt: null };
  const out: Terminal = { ...t, activity: activity ? (rest as Terminal["activity"]) : null };
  if (waiting) return { ...out, waiting, state: "waiting", stateSource: "hook", since: waiting.since };
  return out;
}

/** Codex / OpenCode / Antigravity / Vibe details joined from their session files. */
export function withAgentSession(
  t: Terminal,
  s: CodexSession | OpencodeSession | AntigravitySession | VibeSession | "ambiguous" | null | undefined,
  source: "rollout" | "opencode-db" | "antigravity-transcript" | "vibe-hook",
): Terminal {
  const label = AGENT_LABEL[t.agent];
  if (s === "ambiguous") return { ...t, sessionNote: `plusieurs sessions ${label} dans ce dossier : état non lu` };
  if (!s) return { ...t, sessionNote: `session ${label} pas encore lue` };
  return {
    ...t,
    sessionId: s.id,
    state: s.state ?? "unknown",
    stateSource: s.state ? source : null,
    since: s.since,
    activity: s.activity,
  };
}

export function findDuplicates(terminals: Terminal[]): BoardState["duplicates"] {
  const groups = new Map<string, Terminal[]>();
  for (const t of terminals) {
    if (t.agent === "none") continue;
    groups.set(t.cwd, [...(groups.get(t.cwd) ?? []), t]);
  }
  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([cwd, list]) => ({ cwd, project: list[0].project, count: list.length }));
}

/** What the board remembers about the agent session of each terminal. */
export type Tracked = Map<string, { agent: AgentKind; sessionId: string | null; title: string; cwd: string; project: string | null }>;

const closure = (e: { sessionId: string | null; title: string; cwd: string; project: string | null }, now: Date): ClosedSession => ({
  at: now.toISOString(),
  title: e.title,
  cwd: e.cwd,
  project: e.project,
  sessionId: e.sessionId,
  source: "board",
  reason: null,
});

/**
 * Follows the agent session (Claude, Codex, OpenCode) of each terminal (by terminal id) and returns
 * the sessions that ended. A session ends when its terminal disappears, stops
 * running that agent, or shows a *different* sessionId (/clear, restart).
 * A reading without a sessionId (registry file missing or torn, title glyph
 * only) never overwrites a known sessionId and never closes anything.
 * Only called with successful readings: a failed Ghostty read closes nothing.
 */
export function trackSessions(tracked: Tracked, next: Terminal[], now = new Date()): { closed: ClosedSession[]; tracked: Tracked } {
  const closed: ClosedSession[] = [];
  const out: Tracked = new Map();
  const byId = new Map(next.map((t) => [t.id, t]));
  for (const [id, prev] of tracked) {
    const t = byId.get(id);
    if (!t || t.agent === "none" || t.agent !== prev.agent) closed.push(closure(prev, now));
  }
  for (const t of next) {
    if (t.agent === "none") continue;
    const known = tracked.get(t.id);
    const prev = known && known.agent === t.agent ? known : undefined;
    if (prev?.sessionId && t.sessionId && t.sessionId !== prev.sessionId) closed.push(closure(prev, now));
    const sessionId = t.sessionId ?? prev?.sessionId ?? null;
    out.set(t.id, { agent: t.agent, sessionId, title: t.title || prev?.title || "", cwd: t.cwd, project: t.project });
  }
  return { closed, tracked: out };
}

/** Plan step 2 (8b): what the page can do to a task. `line` is the task's line for the `entryRev` the page saw. */
export type TaskAction =
  | { action: "add"; text: string; top: boolean }
  | { action: "done" | "resume" | "up" | "down"; line: number }
  | { action: "wait"; line: number; reason?: string }
  | { action: "edit"; line: number; text?: string };

export class Board {
  private listeners = new Set<Listener>();
  private waiting = new WaitingStore();
  private projects = new ProjectResolver();
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private tracked: Tracked = new Map();
  private boardClosed: ClosedSession[] = [];
  private logClosed: ClosedSession[] = [];
  private logsReadAt = 0;
  private kanban: ProjectCard[] = [];
  private kanbanFiles: KanbanFiles = new Map();
  private proposals: Proposal[] = [];
  private brief: BriefQuestion | null = null;
  private kanbanReadAt = 0;
  private writer: VaultWriter;
  private drive: DriveState = emptyDrive();
  private driveIndex: DriveIndex = [];
  private driveReadAt = 0;
  private driveBusy = false;
  private driveProjects = new Map<string, string | null>();
  private time: TimeTracker;
  private agenda: AgendaState = emptyAgenda();
  private agendaReadAt = 0;
  private billing: BillingState = emptyBilling();
  private billingReadAt = 0;
  private alerts: Alerts;
  private intent: IntentTracker;
  private validated: ValidatedStore;
  private graphic = new RecentApps(config.graphicWindowMs);
  private prices = loadPrices();
  private usage = new UsageScanner(this.prices);
  private usageBook = new UsageBook(this.prices);
  private usageState = emptyUsage();
  private usageBilan: BilanState["usage"] = emptyBilan().usage;
  private done: DoneLine[] = [];
  private sessionUsage = new Map<string, TokenCost>();
  private raws: RawTerminal[] = [];
  private day = localDay();
  private lastJson = "";
  state: BoardState = {
    generatedAt: new Date().toISOString(),
    home: config.home,
    ghostty: { ok: false, error: "starting", lastOkAt: null },
    terminals: [],
    duplicates: [],
    closedToday: [],
    projects: [],
    desk: null,
    drive: emptyDrive(),
    week: { start: "", total: 0, clients: 0, perso: 0, none: 0, byProject: [], noneByKind: [], noneToday: 0, noneApps: null },
    agenda: emptyAgenda(),
    billing: emptyBilling(),
    alerts: { enabled: false, dryRun: false, error: "starting", lastSentAt: null, publicUrl: null },
    concentration: {
      intent: { current: null, last: null, today: { blocks: 0, on: 0, off: 0 }, driftMinutes: config.driftMinutes, durations: config.intentDurations, reviewHour: config.reviewHour },
      switches: { today: { switches: 0, byHour: Array.from({ length: 24 }, () => 0), longest: null, current: null }, week: [], minRun: config.switchMinRun },
      wip: { limit: config.focusLimit, count: 0, dormantDays: config.dormantDays, dormant: [] },
    },
    graphic: { minutes: Math.round(config.graphicWindowMs / 60_000), apps: [] },
    usage: emptyUsage(),
    proposals: [],
    brief: null,
    bilan: emptyBilan(),
    reminders: { items: [], lateMinutes: Math.round(config.reminderLateMs / 60_000), afterBlockMinutes: Math.round(config.reminderAfterBlockMs / 60_000), laterHour: config.reminderLaterHour },
  };

  private reader: () => Promise<GhosttyResult>;
  private deskReader: () => DeskSample | null;
  /** Seconds since the last input at the last desk reading (for the alerts only, never published). */
  private deskIdle: number | null = null;
  private watcher: GhosttyWatcher | null = null;

  /** `reader`, `deskReader`, `time`, `alerts` and `intent` are for tests; by default the board reads the osascript loop. */
  constructor(reader?: () => Promise<GhosttyResult>, deskReader?: () => DeskSample | null, time?: TimeTracker, alerts?: Alerts, intent?: IntentTracker, validated?: ValidatedStore) {
    this.writer = new VaultWriter(config.vault);
    this.time = time ?? new TimeTracker();
    this.alerts = alerts ?? new Alerts();
    this.validated = validated ?? new ValidatedStore();
    const tracker = this.time;
    this.intent =
      intent ??
      new IntentTracker(undefined, (s) => {
        tracker.addIntent(s);
        // 11b: the time of a block « hors Mac » that the Mac did not measure goes to the project, on the day it started.
        if (s.away && s.awayMinutes) tracker.addAway(s.project, s.awayMinutes, dayOf(new Date(s.start)));
      });
    this.time.onMinute = (m) => this.intent.minute(m);
    if (reader) {
      this.reader = reader;
      this.deskReader = deskReader ?? (() => null);
    } else {
      const watcher = new GhosttyWatcher();
      this.watcher = watcher;
      this.reader = async () => watcher.read();
      this.deskReader = () => watcher.desk();
    }
  }

  start() {
    this.watcher?.start();
    this.projects.refresh();
    this.boardClosed = readBoardHistory(this.day);
    this.refreshLogs(true);
    this.refreshKanban(true);
    this.time.load();
    this.usageBook.load();
    this.intent.load();
    this.validated.load();
    this.refreshOffice(true);
    void this.alerts.refresh(true);
    void this.refreshDrive(true);
    void this.refreshUsage(true);
    void this.tick();
    this.timer = setInterval(() => void this.tick(), config.pollMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.watcher?.stop();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private refreshLogs(force = false) {
    if (!force && Date.now() - this.logsReadAt < config.sessionLogsRefreshMs) return;
    this.logClosed = readSessionLogs(this.day).map((e) => ({ ...e, project: e.cwd ? this.projects.resolve(e.cwd) : null }));
    this.logsReadAt = Date.now();
  }

  private refreshKanban(force = false) {
    if (!force && Date.now() - this.kanbanReadAt < config.kanbanRefreshMs) return;
    try {
      const { cards, files } = readKanbanFiles();
      this.kanban = cards;
      this.kanbanFiles = files;
      this.proposals = readProposals(new Set(cards.map((c) => c.name)));
      this.brief = readBriefQuestion();
      this.done = readDoneToday(files, localDay());
    } catch (e) {
      console.warn(`[kanban] vault read failed: ${(e as Error).message}`);
    }
    this.kanbanReadAt = Date.now();
  }

  /** Step 5: agenda (macOS Calendar) and quotes / invoices, each every 5 min. */
  private refreshOffice(force = false) {
    const names = this.projectNames();
    if (force || Date.now() - this.agendaReadAt >= config.agendaRefreshMs) {
      this.agenda = readAgenda(names);
      this.agendaReadAt = Date.now();
      if (!this.agenda.ok && this.agenda.error !== "starting") console.warn(`[agenda] calendar not read: ${this.agenda.error}`);
    }
    if (force || Date.now() - this.billingReadAt >= config.billingRefreshMs) {
      this.billing = readBilling(names);
      this.billingReadAt = Date.now();
    }
  }

  /** Step 5 part of the state. */
  private officePart(): Pick<BoardState, "agenda" | "billing" | "alerts" | "proposals" | "brief" | "reminders"> {
    return { agenda: this.agenda, billing: this.billing, alerts: this.alerts.state, proposals: this.proposals, brief: this.brief, reminders: this.remindersPart(new Date()) };
  }

  /** Step 10d: validated tasks still open in their entry note (the page decides what shows, from its own clock). */
  private remindersPart(now: Date): BoardState["reminders"] {
    return {
      items: activeReminders(this.validated.items, this.kanban, now, config.reminderKeepDays),
      lateMinutes: Math.round(config.reminderLateMs / 60_000),
      afterBlockMinutes: Math.round(config.reminderAfterBlockMs / 60_000),
      laterHour: config.reminderLaterHour,
    };
  }

  /** « Plus tard » on a reminder: today at 14 h (while it is before) or tomorrow at 9 h. Kept in ~/.terminal-board only. */
  snoozeReminder(id: string, when: "today" | "tomorrow"): boolean {
    const now = new Date();
    const until = laterTime(now, when, config.reminderLaterHour);
    if (!until || !this.validated.snooze(id, until)) return false;
    this.publish({ ...this.state, reminders: this.remindersPart(now) });
    return true;
  }

  /** Step 10d: the one new ntfy text, off until the user agrees (`ntfyTaskReminder`). Counted and kept in validated.json. */
  private checkReminderAlert(now: Date, intent: BoardState["concentration"]["intent"]) {
    if (!config.ntfyTaskReminder) return;
    const sent = this.validated.sentToday(now);
    const due = alertDue(
      {
        items: this.remindersPart(now).items,
        events: this.agenda.events,
        now,
        block: !!intent.current,
        lastBlockEnd: intent.last?.end ?? null,
        sentToday: sent.count,
        lastSentAt: sent.lastAt,
      },
      { lateMs: config.reminderLateMs, keepDays: config.reminderKeepDays, afterBlockMs: config.reminderAfterBlockMs, minSlotMin: config.reminderSlotMin, windowMin: config.reminderWindowMin, maxPerDay: config.reminderMaxPerDay },
    );
    if (!due) return;
    this.validated.noteAlert(now);
    this.alerts.taskReminder(due.project);
  }

  /** After a write (or a refused one): re-read the vault and publish at once. */
  private reloadProjects() {
    this.refreshKanban(true);
    this.publish({ ...this.state, projects: this.kanban, ...this.officePart() });
  }

  private stale(): WriteResult {
    this.reloadProjects();
    return { ok: false, status: 409, error: "changed", message: "La note a changé depuis l'affichage de la page : la page est rechargée, refais l'action." };
  }

  /** Plan step 2 (8a): move a kanban card (statut of the entry note, focus of the state note). */
  async moveCard(project: string, to: KanbanColumn, seen: { entryRev: string | null; etatRev: string | null }): Promise<WriteResult> {
    this.refreshKanban(true);
    const card = this.kanban.find((c) => c.name === project);
    const files = this.kanbanFiles.get(project);
    if (!card || !files) return { ok: false, status: 404, error: "unknown", message: "Projet inconnu." };
    if (card.entryRev !== seen.entryRev || card.etatRev !== seen.etatRev) return this.stale();
    const plan = planMove(card, to);
    if (!plan.ok) return { ok: false, status: 409, error: plan.error, message: plan.message };
    const edits: Edit[] = plan.edits.map((e) => ({
      path: (e.file === "entry" ? files.entry : files.etat)!,
      expectRev: e.file === "entry" ? card.entryRev : card.etatRev,
      apply: (t) => setField(t, e.key, e.value, e.after),
    }));
    const res = await this.writer.write(edits, plan.summary);
    this.reloadProjects();
    return res;
  }

  /**
   * Plan step 2 (8a): validate a Manager proposal: tick its box and apply what was recognized.
   * `edited` (13/11, « Modifier »): the user's version of the text. The Manager's line is kept, ticked and marked
   * « remplacée », the user's version is added right below it, ticked, and only that version is applied.
   */
  async validateProposal(id: string, seenRev: string, edited: string | null = null): Promise<WriteResult> {
    this.refreshKanban(true);
    const p = this.proposals.find((x) => x.id === id);
    if (!p) return { ok: false, status: 404, error: "unknown", message: "Proposition introuvable (déjà cochée ?)." };
    if (p.rev !== seenRev) return this.stale();
    const day = localDay();
    const version = edited === null ? null : oneLine(edited, 3000);
    if (version !== null && !version) return { ok: false, status: 400, error: "empty", message: "Texte vide : rien n'est écrit." };
    const changed = version !== null && version !== p.text;
    const named = changed ? proposalProject(version!) : null;
    const project = named && this.kanban.some((c) => c.name === named) ? named : p.project;
    const c = changed ? (project ? parseProposal(version!) : null) : p.changes;

    const replaced = `Remplacée le ${day} par la version de l'utilisateur (board)`;
    const tick = (file: string, line: number, expected: string, primary: boolean) =>
      changed
        ? (t: string) => markProposal(t, line, expected, replaced, primary ? [`- [x] **Version de l'utilisateur, validée le ${day} (board)** : ${version}`] : [])
        : (t: string) => tickLine(t, line, expected);
    const edits = this.proposalEdits(p, tick);
    if (!edits) return this.stale();
    // 10d: the task this click adds at the top of the entry note is a validated task (reminded until it is done).
    let added: { project: string; text: string } | null = null;
    if (c && project) {
      const card = this.kanban.find((x) => x.name === project);
      const files = this.kanbanFiles.get(project);
      if (!card || !files) return { ok: false, status: 404, error: "unknown", message: "Projet inconnu." };
      const keys = Object.keys(c.etat);
      if (keys.length && !files.etat) return { ok: false, status: 409, error: "no-etat", message: "Pas de note d'état du Manager pour ce projet." };
      if (c.statut && !files.entry) return { ok: false, status: 409, error: "no-entry", message: "Pas de note d'entrée pour ce projet." };
      for (const k of keys)
        edits.push({ path: files.etat!, expectRev: card.etatRev, apply: (t) => setField(t, k, etatValue(k, c.etat[k]), ["etape_nom", "etapes", "etape", "nature", "type"]) });
      if (c.statut) edits.push({ path: files.entry!, expectRev: card.entryRev, apply: (t) => setField(t, "statut", c.statut!, ["project", "date"]) });
      // Plan step 3 (8d): with a `## Tâches` section, the next action is the first open task, so a
      // validated next_action is added at the top of the tasks (unless it is already the next action).
      const next = c.etat.next_action ? oneLine(c.etat.next_action.replace(/^"|"$/g, ""), 400) : "";
      if (next && card.tasks && files.entry && card.nextAction !== next) {
        edits.push({ path: files.entry, expectRev: card.entryRev, apply: (t) => applyTaskOp(t, { op: "add", text: next, top: true }) });
        added = { project, text: next };
      }
    }
    const what = c && project ? describeChanges(c) : "case cochée seulement, à appliquer par un agent";
    const res = await this.writer.write(edits, `${project ?? "Manager"} : proposition ${changed ? "modifiée et validée" : "validée"} (${what})`);
    if (res.ok && added) this.validated.add(added.project, added.text);
    this.reloadProjects();
    return res;
  }

  /** 13/11 (« Écarter »): tick the proposal and its copies with an « écartée » mark first; nothing is applied. */
  async dismissProposal(id: string, seenRev: string, reason: string): Promise<WriteResult> {
    this.refreshKanban(true);
    const p = this.proposals.find((x) => x.id === id);
    if (!p) return { ok: false, status: 404, error: "unknown", message: "Proposition introuvable (déjà cochée ?)." };
    if (p.rev !== seenRev) return this.stale();
    const why = oneLine(reason.replace(/\*/g, ""), 300);
    const mark = `Écartée le ${localDay()} (board)${why ? `, motif : ${why}` : ""}`;
    const edits = this.proposalEdits(p, (_f, line, expected) => (t) => markProposal(t, line, expected, mark));
    if (!edits) return this.stale();
    const res = await this.writer.write(edits, `${p.project ?? "Manager"} : proposition écartée${why ? ` (${oneLine(why, 80)})` : ""}`);
    this.reloadProjects();
    return res;
  }

  /** One edit per copy of a proposal (the shown one first), each checked against its first line as read. */
  private proposalEdits(p: Proposal, make: (file: string, line: number, expected: string, primary: boolean) => (t: string) => string | null): Edit[] | null {
    const edits: Edit[] = [];
    for (const [i, x] of [{ file: p.file, line: p.line, rev: p.rev }, ...p.copies].entries()) {
      const first = proposalFirstLine(config.vault, x.file, x.line);
      if (!first) return null;
      edits.push({ path: join(config.vault, x.file), expectRev: x.rev, apply: make(x.file, x.line, first, i === 0) });
    }
    return edits;
  }

  /**
   * Plan step 2 (8b): tasks of the `## Tâches` section of an entry note. One line per action;
   * « fait » moves the task to the end of the project journal (both files in one write, rolled back together).
   */
  /**
   * Step 11a (28/11, plan `Projects/Terminal Board/261128_plan-notes-libres-temps-hors-mac.md`): a free note of the user,
   * « j'ai fait X », appended at the end of the project journal in the « fait » format (so it shows in « Fait aujourd'hui »).
   * One line, at most NOTE_MAX characters; nothing else is touched.
   */
  async addNote(project: string, text: string): Promise<WriteResult> {
    this.refreshKanban(true);
    const files = this.kanbanFiles.get(project);
    if (!this.kanban.some((c) => c.name === project) || !files) return { ok: false, status: 404, error: "unknown", message: "Projet inconnu." };
    if (!files.journal) return { ok: false, status: 409, error: "no-journal", message: "Pas de journal du projet (« Journal <projet>.md ») : la note ne peut pas y être écrite." };
    const line = oneLine(text.replace(/^\s*-\s*(\[[ xX]\]\s*)?/, ""), NOTE_MAX);
    if (!line) return { ok: false, status: 400, error: "empty", message: "Note vide : rien n'est écrit." };
    const res = await this.writer.write(
      [{ path: files.journal, expectRev: null, apply: (x) => appendLine(x, `- ${localDay()} — fait : ${line} (board)`) }],
      `${project} : noté « ${oneLine(line, 70)} » → journal`,
    );
    this.reloadProjects();
    return res;
  }

  async taskAction(project: string, seenRev: string, a: TaskAction): Promise<WriteResult> {
    this.refreshKanban(true);
    const card = this.kanban.find((c) => c.name === project);
    const files = this.kanbanFiles.get(project);
    if (!card || !files) return { ok: false, status: 404, error: "unknown", message: "Projet inconnu." };
    if (!files.entry || card.entryRev === null) return { ok: false, status: 409, error: "no-entry", message: "Pas de note d'entrée pour ce projet." };
    if (card.entryRev !== seenRev) return this.stale();
    if (!card.tasks) return { ok: false, status: 409, error: "no-section", message: "Pas de section « ## Tâches » : la note n'est pas encore au format du 13/11 (un agent la migre)." };
    let raw: string;
    try {
      raw = readFileSync(files.entry, "utf8");
    } catch {
      return this.stale();
    }
    if (rev(raw) !== seenRev) return this.stale();
    const sec = readTaskSection(raw);
    if (!sec) return this.stale();
    const short = (t: string) => oneLine(t, 70);
    const entry = (o: TaskOp): Edit => ({ path: files.entry!, expectRev: seenRev, apply: (t) => applyTaskOp(t, o) });

    if (a.action === "add") {
      const text = oneLine(a.text.replace(/^\s*- \[[ x]\]\s*/, ""), 400);
      if (!text) return { ok: false, status: 400, error: "empty", message: "Tâche vide : rien n'est écrit." };
      const res = await this.writer.write([entry({ op: "add", text, top: a.top })], `${project} : tâche ajoutée${a.top ? " en tête" : ""} « ${short(text)} »`);
      this.reloadProjects();
      return res;
    }
    const t = sec.tasks.find((x) => x.line === a.line);
    if (!t) return this.stale();
    if (t.multiline) return { ok: false, status: 409, error: "multiline", message: "Tâche sur plusieurs lignes : à modifier dans Obsidian." };
    const at = { line: t.line, raw: t.raw };
    let edits: Edit[];
    let summary: string;
    switch (a.action) {
      case "done": {
        if (!files.journal) return { ok: false, status: 409, error: "no-journal", message: "Pas de journal du projet (« Journal <projet>.md ») : la tâche ne peut pas y passer." };
        // Journal first: the task is never dropped from the note before it is in the journal.
        edits = [
          { path: files.journal, expectRev: null, apply: (x) => appendLine(x, `- ${localDay()} — fait : ${t.text} (board)`) },
          entry({ op: "remove", ...at }),
        ];
        summary = `${project} : tâche faite « ${short(t.text)} » → journal`;
        break;
      }
      case "wait": {
        const why = oneLine(a.reason ?? "", 200).replace(/[()]/g, "");
        edits = [entry({ op: "set", ...at, to: taskLine(t.text, why) })];
        summary = `${project} : tâche en attente « ${short(t.text)} »${why ? ` (${short(why)})` : ""}`;
        break;
      }
      case "resume":
        if (t.waiting === null) return { ok: false, status: 409, error: "same", message: "La tâche n'est pas en attente." };
        edits = [entry({ op: "set", ...at, to: taskLine(t.text, null) })];
        summary = `${project} : tâche reprise « ${short(t.text)} »`;
        break;
      case "up":
      case "down": {
        const k = sec.tasks.indexOf(t) + (a.action === "up" ? -1 : 1);
        if (k < 0 || k >= sec.tasks.length) return { ok: false, status: 409, error: "same", message: a.action === "up" ? "Déjà en tête." : "Déjà en dernier." };
        edits = [entry({ op: "swap", ...at, dir: a.action === "up" ? -1 : 1 })];
        summary = `${project} : tâche ${a.action === "up" ? "montée" : "descendue"} « ${short(t.text)} »`;
        break;
      }
      case "edit": {
        const text = oneLine(a.text ?? "", 400);
        if (!text) return { ok: false, status: 400, error: "empty", message: "Tâche vide : rien n'est écrit." };
        if (text === t.text) return { ok: false, status: 409, error: "same", message: "Rien à changer." };
        edits = [entry({ op: "set", ...at, to: taskLine(text, t.waiting) })];
        summary = `${project} : tâche modifiée « ${short(text)} »`;
        break;
      }
    }
    const res = await this.writer.write(edits, summary);
    this.reloadProjects();
    return res;
  }

  /**
   * 17/12: a folder to link to a new project: path rules (`checkFolder`), then it must exist and belong to no
   * project yet. Used at creation and right after « Choisir un dossier… », so the page says it before the click.
   */
  linkFolder(raw: string): { ok: true; abs: string; shown: string } | { ok: false; status: 400 | 409; message: string } | null {
    const folder = checkFolder(raw, config.home);
    if (!folder) return null;
    if (!folder.ok) return { ok: false, status: 400, message: folder.message };
    let dir = false;
    try {
      dir = statSync(folder.abs).isDirectory();
    } catch {
      /* missing: refused below */
    }
    if (!dir) return { ok: false, status: 409, message: `Dossier introuvable : ${folder.shown}` };
    const owner = this.projects.folderOwner(folder.abs);
    if (owner === "Vault") return { ok: false, status: 409, message: "Ce dossier est dans le vault : il est déjà rattaché par son chemin." };
    if (owner) return { ok: false, status: 409, message: `Ce dossier est déjà relié au projet ${owner}.` };
    return folder;
  }

  /**
   * Plan step 2 (8c): create a project. One write, one `[board]` commit: entry note (format of 13/11),
   * project journal, Manager state note, CHANGELOG.md block. Never the CLAUDE.md list: a task of
   * the new entry note says an agent adds the line.
   */
  async createProject(input: { name: string; nature: string; statut: string; about?: string; task?: string; folder?: string }): Promise<WriteResult> {
    this.refreshKanban(true);
    if (!NATURES.includes(input.nature as Nature)) return { ok: false, status: 400, error: "invalid", message: "Nature : client ou perso." };
    if (!NEW_STATUTS.includes(input.statut as NewStatut)) return { ok: false, status: 400, error: "invalid", message: "Statut : actif, labo, attente ou pause." };
    const vault = config.vault;
    const list = (dir: string) => {
      try {
        return readdirSync(join(vault, dir), { withFileTypes: true });
      } catch {
        return [];
      }
    };
    const check = checkProjectName(input.name, {
      folders: list("Projects").filter((e) => e.isDirectory()).map((e) => e.name),
      etatSlugs: list("Superviseur/projets").map((e) => /^etat-(.+)\.md$/.exec(e.name)?.[1]).filter((x): x is string => !!x),
      noteNames: vaultNoteNames(vault),
    });
    if (!check.ok) return { ok: false, status: 409, error: "name", message: check.message };
    // 17/12: optional folder, cited in the entry note so the resolver maps it (and its subfolders) to the project.
    const folder = this.linkFolder(input.folder ?? "");
    if (folder && !folder.ok) return { ok: false, status: folder.status, error: "folder", message: folder.message };
    const p = {
      name: check.name,
      slug: check.slug,
      nature: input.nature as Nature,
      statut: input.statut as NewStatut,
      about: cleanLine(input.about ?? "", 300),
      task: cleanLine(input.task ?? "", 300),
      day: localDay(),
      folder: folder?.shown,
    };
    const create = (rel: string, text: string): Edit => ({ path: join(vault, rel), expectRev: null, create: true, apply: () => text });
    const changelog = join(vault, "CHANGELOG.md");
    const edits: Edit[] = [create(entryRel(p), entryNoteText(p)), create(journalRel(p), journalNoteText(p)), create(etatRel(p), etatNoteText(p))];
    // Appended at the end, like the agents do; never created by the board.
    if (existsSync(changelog)) edits.push({ path: changelog, expectRev: null, apply: (t) => (t.endsWith("\n") ? t : t + "\n") + changelogBlock(p).join("\n") + "\n" });
    const res = await this.writer.write(edits, `${p.name} : projet créé (${p.nature}, ${p.statut})${p.folder ? `, dossier ${p.folder}` : ""}`);
    // The resolver reads the notes again now: a terminal in the linked folder joins the project at once.
    if (res.ok && p.folder) this.projects.refresh();
    this.reloadProjects();
    if (!res.ok) return res;
    return { ...res, message: `${p.name} créé : note d'entrée, journal et note d'état${p.folder ? `, dossier ${p.folder} relié` : ""}. ${res.message} La ligne de la liste du CLAUDE.md du vault reste à ajouter par un agent (tâche ajoutée dans la note).` };
  }

  /**
   * Plan step 2 (8c): answer the question of the newest brief, in Superviseur/reponses/<day of the brief>.md.
   * First answer: the file is created with the question quoted; a further one is appended at the end.
   * 10c: `choice` (a letter) instead of a text: the answer is « Choix : A, <label> » and the option's effect on a task
   * of the entry note (rewrite, wait, add at the top) goes in the same write, one `[board]` commit. A task not found
   * (or any refused effect) writes nothing; one choice per question (the buttons are not offered again).
   */
  async answerBrief(day: string, seenRev: string, input: { text?: string; choice?: string }): Promise<WriteResult> {
    this.refreshKanban(true);
    const b = this.brief;
    if (!b || b.day !== day) return { ok: false, status: 404, error: "unknown", message: "Plus de question dans le dernier brief : la page est rechargée." };
    if (b.rev !== seenRev) return this.stale();
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const path = join(config.vault, answerRel(b.day));
    const brief = join(config.vault, b.file);
    const briefDay = b.day.split("-").reverse().slice(0, 2).join("/");
    const edits: Edit[] = [];
    let added: { project: string; text: string } | null = null;
    let answer: string;
    let summary: string;
    if (input.choice !== undefined) {
      const o = b.options.find((x) => x.letter === input.choice);
      if (!o) return { ok: false, status: 404, error: "unknown", message: "Choix inconnu : la page est rechargée." };
      const done = b.answers.find((a) => isChoice(a.text));
      if (done) return { ok: false, status: 409, error: "same", message: `Déjà choisi à ${done.at} : complète la réponse par « Autre réponse… ».` };
      let writes = "rien, noté pour le Manager";
      let effect = "";
      if (o.effect !== "aucun") {
        // The entry note is read again: the task is found by its exact text in the lines as they are now.
        const card = this.kanban.find((c) => c.name === o.project);
        const files = card ? this.kanbanFiles.get(card.name) : undefined;
        let raw: string | null = null;
        try {
          raw = files?.entry ? readFileSync(files.entry, "utf8") : null;
        } catch {
          /* refused below */
        }
        const sec = raw !== null ? readTaskSection(raw) : null;
        const plan = planOption(o, card ? [{ name: card.name, tasks: sec ? sec.tasks : null }] : []);
        if (!plan.ok) return { ok: false, status: 409, error: "effect", message: `Rien n'est écrit : ${plan.message}. Réponds par « Autre réponse… ».` };
        if (!card || !files?.entry || raw === null || card.entryRev === null || rev(raw) !== card.entryRev) return this.stale();
        const t = plan.task as TaskLine | null;
        const op: TaskOp =
          plan.effect === "tache_ajouter"
            ? { op: "add", text: oneLine(plan.to, 400), top: true }
            : { op: "set", line: t!.line, raw: t!.raw, to: plan.effect === "tache_modifier" ? taskLine(oneLine(plan.to, 400), t!.waiting) : taskLine(t!.text, oneLine(plan.to, 200)) };
        edits.push({ path: files.entry, expectRev: card.entryRev, apply: (x) => applyTaskOp(x, op) });
        // 10d: a task added or rewritten by this click is a validated task (a task put on hold is not).
        if (plan.effect === "tache_ajouter" || plan.effect === "tache_modifier") added = { project: card.name, text: oneLine(plan.to, 400) };
        writes = plan.writes;
        effect = ` → ${o.project} : ${plan.effect === "tache_ajouter" ? "tâche ajoutée en tête" : plan.effect === "tache_modifier" ? "tâche modifiée" : "tâche en attente"} « ${oneLine(plan.effect === "tache_attente" ? t!.text : plan.to, 70)} »`;
      }
      answer = cleanAnswer(choiceAnswer(o, writes));
      summary = `Manager : choix ${o.letter} « ${oneLine(o.label, 40)} » à la question du brief du ${briefDay}${effect}`;
    } else {
      answer = cleanAnswer(input.text ?? "");
      if (!answer) return { ok: false, status: 400, error: "empty", message: "Réponse vide : rien n'est écrit." };
      summary = `Manager : réponse à la question du brief du ${briefDay}`;
    }
    // The brief is checked (unchanged since read) but not written.
    const guard: Edit = { path: brief, expectRev: b.rev, apply: (t) => t };
    const edit: Edit = existsSync(path)
      ? { path, expectRev: null, apply: (t) => answerAppend(t, hhmm, answer) }
      : { path, expectRev: null, create: true, apply: () => answerFileText(b.day, b.file, b.question, hhmm, answer) };
    const res = await this.writer.write([guard, edit, ...edits], summary);
    if (res.ok && added) this.validated.add(added.project, added.text);
    this.reloadProjects();
    return res;
  }

  /** Drive scan, in the background (≈0.1 s), at most every minute. */
  private async refreshDrive(force = false) {
    if (this.driveBusy || (!force && Date.now() - this.driveReadAt < config.driveRefreshMs)) return;
    this.driveBusy = true;
    try {
      this.driveProjects.clear();
      const { state, index } = await scanDrive(this.projectNames(), { manualFor: (p) => this.projects.manualFor(p), resolve: (p) => this.projects.resolve(p) });
      this.drive = state;
      this.driveIndex = index;
    } catch (e) {
      this.drive = emptyDrive((e as Error).message);
    } finally {
      this.driveReadAt = Date.now();
      this.driveBusy = false;
    }
  }

  /** Step 7: token usage, in the background (first pass reads the week's files in full, then only new bytes). */
  private async refreshUsage(force = false) {
    const now = new Date();
    if (!(await this.usage.refresh(now, force))) return;
    const nature = new Map(this.kanban.map((p) => [p.name, p.nature]));
    const projectOf = (cwd: string) => this.projects.resolve(cwd);
    const live = this.usage.days(projectOf);
    // Step 9c: finished days go to ~/.terminal-board/usage/, missing older days are read back once.
    this.usageBook.update(now, this.usage, live, projectOf);
    const days = this.usageBook.merged(live, now);
    this.usageState = usageSummary(days, now, this.prices, (p) => nature.get(p) ?? null, { error: this.usage.scanError, scannedAt: this.usage.lastScan });
    this.usageBilan = usagePeriods(days, now, this.prices, this.usageBook.history);
    this.sessionUsage = this.usage.sessions();
  }

  /** Session totals on the cards (Claude and Codex). */
  private withUsage(terminals: Terminal[]): Terminal[] {
    return terminals.map((t) => ({ ...t, usage: t.sessionId && (USAGE_AGENTS as string[]).includes(t.agent) ? (this.sessionUsage.get(t.sessionId) ?? null) : null }));
  }

  private projectNames() {
    return this.kanban.map((p) => p.name);
  }

  /** Project of a document path: its Drive root, else the folder resolver. */
  private projectOfPath(path: string): string | null {
    const root = driveRootOf(path);
    if (!root) return this.projects.resolve(dirname(path));
    if (!this.driveProjects.has(root.folder)) {
      this.driveProjects.set(root.folder, rootProject(root, this.projectNames(), { manualFor: (p) => this.projects.manualFor(p), resolve: (p) => this.projects.resolve(p) }));
    }
    return this.driveProjects.get(root.folder)!;
  }

  /** Step 4: front app, time estimate; the Drive state and the week totals. Step 6: concentration. */
  private deskPart(terminals: Terminal[], now: Date): Pick<BoardState, "desk" | "drive" | "week" | "concentration" | "graphic" | "bilan"> {
    let desk: BoardState["desk"] = null;
    this.deskIdle = null;
    try {
      const sample = this.deskReader();
      this.deskIdle = sample?.idle ?? null;
      desk = readDesk(sample, {
        raws: this.raws,
        terminals,
        open: this.drive.open,
        files: this.driveIndex,
        names: this.projectNames(),
        projectOfPath: (p) => this.projectOfPath(p),
        home: config.home,
        awaySeconds: config.awaySeconds,
        now: now.getTime(),
      });
    } catch (e) {
      console.warn(`[desk] read failed: ${(e as Error).message}`);
    }
    this.time.sample(desk, now);
    this.intent.check(now, desk);
    this.graphic.note(desk, now.getTime());
    const nature = new Map(this.kanban.map((p) => [p.name, p.nature]));
    return {
      desk,
      drive: this.drive,
      week: this.time.week(now, (p) => nature.get(p) ?? null),
      concentration: this.concentrationPart(terminals, now),
      graphic: this.graphic.list(desk, now.getTime()),
      bilan: this.bilanPart(terminals, now),
    };
  }

  /** Last activity days of a project: time log, Drive, a live agent session (the Manager's `last_touched` is added by the callers). */
  private activityOf(terminals: Terminal[], now: Date): (project: string) => (string | null | undefined)[] {
    const today = dayOf(now);
    const timeDays = this.time.lastActive();
    const driveDays = new Map(this.drive.byProject.map((d) => [d.project, dayOf(new Date(d.last.at))]));
    const live = new Set(terminals.filter((t) => t.project && (t.state === "busy" || t.state === "waiting")).map((t) => t.project!));
    return (p) => [timeDays.get(p), driveDays.get(p), live.has(p) ? today : null];
  }

  /** Step 9c: the Bilan view. */
  private bilanPart(terminals: Terminal[], now: Date): BilanState {
    const today = dayOf(now);
    return {
      time: this.time.periods(now),
      usage: { ...this.usageBilan, history: this.usageBook.history },
      eur: this.prices.eurPerUsd ? { perUsd: this.prices.eurPerUsd, date: this.prices.rateDate } : null,
      done: this.done,
      followUp: followUps(this.kanban, this.activityOf(terminals, now), today, config.followUpDays),
      followUpDays: config.followUpDays,
      blocks: this.time.intentsOf(now).filter((b) => dayOf(new Date(b.start)) === today),
    };
  }

  /** Step 6: projet du moment, context switches, Focus limit and dormant Focus projects. */
  private concentrationPart(terminals: Terminal[], now: Date): BoardState["concentration"] {
    const today = dayOf(now);
    const focus = new Set(this.kanban.filter((p) => p.column === "focus").map((p) => p.name));
    return {
      intent: this.intent.state(now, focus, this.time.intentsOf(now)),
      switches: this.time.switchStats(now),
      wip: wipState(
        this.kanban,
        this.activityOf(terminals, now),
        today,
        this.time.firstDay(),
        config.focusLimit,
        config.dormantDays,
      ),
    };
  }

  /** Step 6: the only write the page can ask for (~/.terminal-board/intent.json). */
  projectNamesOpen(): Set<string> {
    return new Set(this.kanban.filter((p) => p.column !== "closed").map((p) => p.name));
  }

  startIntent(project: string, minutes: number | null, away = false): boolean {
    if (!this.projectNamesOpen().has(project) || !this.intent.validMinutes(minutes)) return false;
    this.intent.start(project, minutes, new Date(), away);
    this.republish();
    return true;
  }

  /**
   * Step 11b: time away from the Mac declared after the fact (forgot to start a block, Mac out of reach).
   * Kind « away » of the day file in ~/.terminal-board/time/, nothing in the vault.
   */
  declareAway(project: string, minutes: number, day: "today" | "yesterday"): { ok: boolean; message: string } {
    this.refreshKanban(true);
    if (!this.projectNamesOpen().has(project)) return { ok: false, message: "Projet inconnu ou clos." };
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > config.awayDeclareMaxMinutes) return { ok: false, message: "Durée invalide." };
    const d = new Date();
    if (day === "yesterday") d.setDate(d.getDate() - 1);
    if (!this.time.addAway(project, minutes, dayOf(d))) return { ok: false, message: "Ce jour ne peut plus être modifié." };
    this.republishAll();
    return { ok: true, message: `${project} : ${minutes} min hors Mac ajoutées ${day === "today" ? "aujourd'hui" : "hier"}.` };
  }

  stopIntent() {
    this.intent.stop();
    this.republish();
  }

  /** Publishes the new concentration part at once, without waiting for the next reading. */
  private republish() {
    const now = new Date();
    this.publish({ ...this.state, concentration: this.concentrationPart(this.state.terminals, now) });
  }

  /** 11b: the time changed outside a reading (time declared after the fact): concentration and Bilan at once. */
  private republishAll() {
    const now = new Date();
    this.publish({ ...this.state, concentration: this.concentrationPart(this.state.terminals, now), bilan: this.bilanPart(this.state.terminals, now) });
  }

  private rollDay() {
    const today = localDay();
    if (today === this.day) return;
    this.day = today;
    this.boardClosed = [];
    this.refreshLogs(true);
    this.refreshOffice(true);
  }

  /** One polling cycle. Skipped while the previous one is still running. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      this.rollDay();
      this.refreshLogs();
      this.refreshKanban();
      this.refreshOffice();
      void this.alerts.refresh();
      void this.refreshDrive();
      void this.refreshUsage();
      const res = await this.reader();
      const now = new Date();
      if (!res.ok) {
        // Keep the last terminals (shown greyed out), never record closures.
        const desk = this.deskPart(this.state.terminals, now);
        this.alerts.drift(desk.concentration.intent.current);
        this.alerts.blockEnd(desk.concentration.intent.last);
        this.checkReminderAlert(now, desk.concentration.intent);
        this.publish({
          ...this.state,
          ...desk,
          projects: this.kanban,
          ...this.officePart(),
          usage: this.usageState,
          ghostty: { ...this.state.ghostty, ok: false, error: res.error },
        });
        return;
      }
      const raws = res.terminals;
      this.raws = raws;
      const [sessions, procs] = await Promise.all([
        Promise.all(raws.map((r) => readClaudeSession(r.pid))),
        readProcesses(raws.map((r) => ({ pid: r.pid, tty: r.tty }))),
      ]);
      let terminals = raws.map((r, i) =>
        buildTerminal(r, sessions[i], procs.get(r.pid)?.command ?? null, this.projects.resolve(r.cwd)),
      );
      terminals = this.withUsage(await this.addDetails(terminals, sessions, procs, now));
      const { closed, tracked } = trackSessions(this.tracked, terminals, now);
      this.tracked = tracked;
      for (const c of closed) {
        this.boardClosed.push(c);
        appendClosed(c);
      }
      const desk = this.deskPart(terminals, now);
      this.alerts.update(terminals, desk.desk, now.getTime(), this.deskIdle);
      this.alerts.drift(desk.concentration.intent.current);
      this.alerts.blockEnd(desk.concentration.intent.last);
      this.checkReminderAlert(now, desk.concentration.intent);
      this.publish({
        generatedAt: now.toISOString(),
        home: config.home,
        ghostty: { ok: true, error: res.running ? null : "not-running", lastOkAt: now.toISOString() },
        terminals,
        duplicates: findDuplicates(terminals),
        closedToday: mergeClosed(this.boardClosed, this.logClosed),
        projects: this.kanban,
        ...desk,
        ...this.officePart(),
        usage: this.usageState,
      });
    } catch (e) {
      console.error(`[board] tick failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Step 2: what each agent session is doing (excerpts, Codex / OpenCode / Antigravity / Vibe state, "waiting"). */
  private async addDetails(
    terminals: Terminal[],
    sessions: (ClaudeSession | null)[],
    procs: Map<number, { command: string; startedAt: number | null } | null>,
    now: Date,
  ): Promise<Terminal[]> {
    const joinInput = (agent: string) =>
      terminals
        .filter((t) => t.agent === agent)
        .map((t) => ({ id: t.id, cwd: t.cwd, title: t.title, startedAt: procs.get(t.pid)?.startedAt ?? null }));
    const vibeInput = terminals
      .filter((t) => t.agent === "vibe")
      .map((t) => ({ id: t.id, pid: t.pid, cwd: t.cwd, startedAt: procs.get(t.pid)?.startedAt ?? null }));
    const [claudeActivities, codex, antigravity, vibe] = await Promise.all([
      Promise.all(terminals.map((t) => (t.agent === "claude" && t.sessionId ? readClaudeActivity(t.sessionId).catch(() => null) : null))),
      readCodexSessions(joinInput("codex")).catch(() => new Map()),
      readAntigravitySessions(joinInput("antigravity")).catch(() => new Map()),
      readVibeSessions(vibeInput).catch(() => new Map()),
    ]);
    const opencode = readOpencodeSessions(joinInput("opencode"));
    const out = terminals.map((t, i) => {
      if (t.agent === "claude") {
        const activity = claudeActivities[i];
        const s = sessions[i];
        const waiting = t.sessionId
          ? this.waiting.get(t.sessionId, { lastRecordAt: activity?.lastRecordAt ?? null, statusUpdatedAt: s?.statusUpdatedAt ?? null, status: s?.status ?? null }, now)
          : null;
        return withClaudeDetail(t, activity, waiting);
      }
      if (t.agent === "codex") return withAgentSession(t, codex.get(t.id), "rollout");
      if (t.agent === "opencode") return withAgentSession(t, opencode.get(t.id), "opencode-db");
      if (t.agent === "antigravity") return withAgentSession(t, antigravity.get(t.id), "antigravity-transcript");
      if (t.agent === "vibe") return withAgentSession(t, vibe.get(t.id), "vibe-hook");
      return t;
    });
    const liveSessions = new Set(out.map((t) => t.sessionId).filter((id): id is string => !!id));
    this.waiting.prune(liveSessions);
    forgetTranscripts(liveSessions);
    return out;
  }

  /** Notification hook from Claude Code. Returns true when a session now waits. */
  notifyHook(body: unknown): boolean {
    const input = pickHookInput(body);
    if (!input || !this.waiting.notify(input)) return false;
    console.log(`[hook] ${input.kind} for a Claude session`);
    void this.tick();
    return true;
  }

  private publish(next: BoardState) {
    // Broadcast only real changes (timestamps of the reading itself excluded).
    const { generatedAt: _g, ghostty, ...rest } = next;
    const json = JSON.stringify({ ...rest, ghostty: { ok: ghostty.ok, error: ghostty.error } });
    this.state = next;
    if (json === this.lastJson) return;
    this.lastJson = json;
    for (const fn of this.listeners) fn(next);
  }
}

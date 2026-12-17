import type { BriefOption } from "./briefoptions.ts";
export type AgentKind = "claude" | "codex" | "opencode" | "antigravity" | "vibe" | "none";
export const AGENT_LABEL: Record<AgentKind, string> = { claude: "Claude", codex: "Codex", opencode: "OpenCode", antigravity: "Antigravity", vibe: "Vibe", none: "" };
/** "waiting": the agent waits for the user (permission, question). "other": unseen registry status. */
export type TerminalState = "busy" | "idle" | "waiting" | "other" | "unknown";

/** What the session is about: last prompt and start of the last reply. In memory only, never written to disk. */
export type Activity = {
  prompt: string | null;
  promptAt: string | null;
  reply: string | null;
  replyAt: string | null;
  /** The reply is not final yet (the agent is still working on the turn). */
  replyPartial: boolean;
  /** e.g. "ollama · qwen3.5:4b" (OpenCode, Codex). */
  model: string | null;
};

export type Waiting = { since: string; kind: string; message: string | null };

/** One Ghostty terminal surface, as read from AppleScript (JXA). */
export type RawTerminal = {
  id: string;
  name: string;
  cwd: string;
  tty: string;
  pid: number;
};

/** A terminal as the page receives it. */
export type Terminal = {
  id: string;
  title: string;
  cwd: string;
  tty: string;
  pid: number;
  command: string | null;
  agent: AgentKind;
  /** Raw registry status when it is not busy/idle (e.g. "waiting"), kept for step 2. */
  rawStatus: string | null;
  state: TerminalState;
  /** Where the state comes from. */
  stateSource: "registry" | "title" | "hook" | "rollout" | "opencode-db" | "antigravity-transcript" | "vibe-hook" | null;
  /** ISO timestamp of the last state change, when known. */
  since: string | null;
  project: string | null;
  sessionId: string | null;
  remoteControl: boolean;
  activity: Activity | null;
  waiting: Waiting | null;
  /** Agent detected, but its session could not be told apart (two in the same folder) or found. */
  sessionNote: string | null;
  /** Step 7: tokens of the whole session and their cost at API rates (Claude, Codex). */
  usage?: TokenCost | null;
};

/** Step 7: tokens, and what they would cost at standard API rates (USD). `unpriced`: tokens of models without a known rate (not in `cost`). */
export type TokenCost = { tokens: number; cost: number; unpriced: number };

export type UsageState = {
  ok: boolean;
  error: string | null;
  /** Date the price table was checked (config/prices.json). */
  checked: string | null;
  scannedAt: string | null;
  today: TokenCost;
  week: TokenCost;
  byAgent: { agent: UsageAgent; today: TokenCost; week: TokenCost }[];
  /** Week order, most expensive first; project null = hors projet. */
  byProject: { project: string | null; nature: "client" | "perso" | null; today: TokenCost; week: TokenCost }[];
  /** Models seen this week without a price. */
  unpriced: string[];
};

export type ClosedSession = {
  at: string;
  title: string | null;
  cwd: string | null;
  project: string | null;
  sessionId: string | null;
  source: "board" | "session-log";
  reason: string | null;
};

/** Kanban column of a vault project (step 3). */
export type KanbanColumn = "focus" | "active" | "waiting" | "paused" | "closed";

/** A vault project as the kanban shows it: entry note `statut` + Manager state note (Superviseur/projets/etat-*.md). */
export type ProjectCard = {
  /** Folder name under Projects/ (NFC), the same string as Terminal.project. */
  name: string;
  nature: "client" | "perso" | null;
  /** Raw `statut:` of the entry note; null when empty (empty = actif). */
  statut: string | null;
  column: KanbanColumn;
  focus: boolean;
  /** First open task not waiting when the entry note has a `## Tâches` section (8d), else `next_action` of the state note. */
  nextAction: string | null;
  waitingFor: string | null;
  /** YYYY-MM-DD. */
  deadline: string | null;
  lastTouched: string | null;
  step: { current: number; total: number; name: string | null } | null;
  /** The project has a Manager state note. */
  tracked: boolean;
  /** Plan step 2 (8a): content hashes of the entry note and the state note as last read; a write is refused when the file changed since. */
  entryRev: string | null;
  etatRev: string | null;
  /** Plan step 2 (8b): open tasks of the `## Tâches` section of the entry note, in order (order = priority); null without the section. */
  tasks: ProjectTask[] | null;
  /** `Journal <X>.md` exists next to the entry note: a task marked done moves there. */
  journal: boolean;
};

/** An open task (`- [ ] …`) of an entry note. */
export type ProjectTask = {
  /** 1-based line in the entry note, valid for `entryRev` only. */
  line: number;
  /** Markdown text, without the box and the `#attente (…)` suffix. */
  text: string;
  /** Reason of `#attente (…)` ("" for a bare `#attente`); null when the task is open. */
  waiting: string | null;
  /** Indented lines below the task: the board leaves it to Obsidian. */
  multiline: boolean;
};

/** Plan step 2 (8a): what validating a Manager proposal writes, parsed from its text (a few known forms only). */
export type ProposalChanges = {
  /** Fields of the state note, as raw YAML values: etape, etapes, etape_nom, focus, next_action, deadline, attente_de. */
  etat: Record<string, string>;
  /** `statut:` of the entry note. */
  statut: string | null;
};

/** An unchecked Manager proposal (`- [ ] …`) of Superviseur/propositions.md or of a recent daily brief. */
export type Proposal = {
  /** `<file relative to the vault>:<line>`. */
  id: string;
  /** File relative to the vault. */
  file: string;
  /** 1-based line of the checkbox. */
  line: number;
  /** Hash of the whole file as read. */
  rev: string;
  /** Project named at the start (`[X]` or `**X**`), when it is a kanban project. */
  project: string | null;
  /** Markdown text without the checkbox (continuation lines joined). */
  text: string;
  /** null: nothing recognized, validating only ticks the box. */
  changes: ProposalChanges | null;
  /** YYYY-MM-DD of the file or of its section heading, when there is one. */
  day: string | null;
  /** The same text unchecked elsewhere (older brief, same file): ticked by the same validation. */
  copies: { file: string; line: number; rev: string }[];
};

/** Step 4: what kind of app a window or a file belongs to. */
export type AppKind = "terminal" | "design" | "3d" | "image" | "video" | "browser" | "office" | "code" | "other";

/** One reading of the desk, from the osascript loop (in memory only: titles are never written). */
export type DeskSample = {
  app: string | null;
  bundle: string | null;
  pid: number;
  /** Seconds since the last keyboard / mouse event. */
  idle: number | null;
  /** Front window title and AXDocument (needs the macOS "Accessibility" permission). */
  title: string | null;
  doc: string | null;
  ax: "ok" | "denied" | "unknown";
  /** Ghostty front window and its focused terminal, when Ghostty is in front. */
  focus: { id: string; name: string; win: string } | null;
};

/** Front app right now, as the page shows it. */
export type DeskNow = {
  /** Keyboard or mouse used in the last 5 min and the screen is not locked. */
  present: boolean;
  locked: boolean;
  app: string | null;
  kind: AppKind | null;
  /** Document or terminal title (never for browsers). */
  detail: string | null;
  project: string | null;
  via: "terminal" | "document" | "title" | "lock" | "drive" | null;
  windowTitles: "ok" | "denied" | "unknown";
};

/** A recently modified file of the Drive (metadata only: the file is never opened). */
export type DriveFile = {
  name: string;
  app: string;
  kind: AppKind;
  /** ISO mtime. */
  at: string;
  project: string | null;
  /** Top folder under WORK/, e.g. "CLIENTS/Mairie Val-Fleuri". */
  folder: string;
  /** In `recent`: files of the same folder and app in the window (the newest is shown). */
  count?: number;
};

export type DriveState = {
  ok: boolean;
  error: string | null;
  /** Window of the scan, in days. */
  days: number;
  /** Newest files first (a few only). */
  recent: DriveFile[];
  /** Documents that have a lock file (open in Affinity, Word…). */
  open: DriveFile[];
  byProject: { project: string; files: number; last: DriveFile }[];
};

/** Estimated time per project for the current week (Monday first), in minutes. */
export type WeekTime = {
  /** YYYY-MM-DD of the Monday. */
  start: string;
  total: number;
  clients: number;
  perso: number;
  /** Present, but no project found. */
  none: number;
  byProject: { project: string; nature: "client" | "perso" | null; minutes: number; today: number }[];
  /** Minutes without a project per app kind ("none": counted before 10/11, not detailed). */
  noneByKind: { kind: AppKind | "none"; minutes: number }[];
  /** Minutes without a project today. */
  noneToday: number;
  /** Today's minutes without a project per app name, since `since` (memory only, lost on restart). */
  noneApps: { since: string; apps: { name: string; kind: AppKind | "none"; minutes: number }[] } | null;
};

export type BoardState = {
  generatedAt: string;
  /** Home folder, so the page can print paths as "~/…". */
  home: string;
  ghostty: { ok: boolean; error: string | null; lastOkAt: string | null };
  terminals: Terminal[];
  duplicates: { cwd: string; project: string | null; count: number }[];
  closedToday: ClosedSession[];
  projects: ProjectCard[];
  desk: DeskNow | null;
  drive: DriveState;
  week: WeekTime;
  agenda: AgendaState;
  billing: BillingState;
  alerts: AlertsState;
  concentration: ConcentrationState;
  /** Graphic apps used in the last minutes (header token). */
  graphic: GraphicApps;
  /** Step 7: token usage and API-rate cost. */
  usage: UsageState;
  /** Plan step 2 (8a): Manager proposals waiting for the user. */
  proposals: Proposal[];
  /** Plan step 2 (8c): question of the newest brief, null when it has none. */
  brief: BriefQuestion | null;
  /** Step 9c: the Bilan view (time and tokens over periods, done today, follow-ups). */
  bilan: BilanState;
  /** Step 10d: tasks validated by a click (proposal, option) and still open. */
  reminders: RemindersState;
};

/** Step 10d: a task the user validated with a click (proposal, option of the question), still open in its entry note. */
export type Reminder = {
  /** Stable id of project + text. */
  id: string;
  project: string;
  /** Full text of the task, as in the entry note (kept in ~/.terminal-board/validated.json, never in the vault journal-board). */
  text: string;
  /** ISO time of the click. */
  at: string;
  /** « Plus tard »: hidden until this ISO time (the clock of the pill restarts then); null = not snoozed. */
  snoozeUntil: string | null;
};

export type RemindersState = {
  items: Reminder[];
  /** The pill turns orange when this long has passed since the click (or since the end of a « Plus tard »). */
  lateMinutes: number;
  /** « Prochaine : … ? » wording for this long after a block ended. */
  afterBlockMinutes: number;
  /** « Plus tard » offers 14 h before this hour (local), else only tomorrow. */
  laterHour: number;
};

/** Step 9c: periods of the Bilan table. day = today, week = since Monday, month = since the 1st, total = everything kept. */
export type Period = "day" | "week" | "month" | "total";
export const PERIODS: Period[] = ["day", "week", "month", "total"];

/** Agents whose tokens are counted (step 7; Antigravity and Vibe since 17/12/2026). */
export type UsageAgent = "claude" | "codex" | "antigravity" | "vibe";
export const USAGE_AGENTS: UsageAgent[] = ["claude", "codex", "antigravity", "vibe"];
export const USAGE_LABEL: Record<UsageAgent, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity", vibe: "Vibe" };

/** Tokens and API-rate cost, all agents and per agent. */
export type AgentCost = { all: TokenCost } & Record<UsageAgent, TokenCost>;

export type BilanState = {
  time: {
    /** First day of the time log (YYYY-MM-DD). */
    since: string | null;
    totals: Record<Period, number>;
    /** Minutes per project; project "" = present without a project. */
    byProject: { project: string; periods: Record<Period, number>; /** Step 11b: minutes away from the Mac today (in `periods.day`). */ away?: number }[];
  };
  usage: {
    /** First day with tokens, per agent (Claude Code deletes its transcripts after 30 days; day files stay). */
    since: Record<UsageAgent, string | null>;
    /** "running": the history of the transcripts is being read (first start, or after days off). */
    history: "idle" | "running" | "error";
    totals: Record<Period, AgentCost>;
    /** project null = hors projet. */
    byProject: { project: string | null; periods: Record<Period, AgentCost> }[];
    /** Models seen without a price, over everything kept. */
    unpriced: string[];
  };
  /** Fixed EUR per USD rate of config/prices.json (no network call), null when not set. */
  eur: { perUsd: number; date: string | null } | null;
  /** `- <today> — fait : …` lines at the end of the project journals. */
  done: DoneLine[];
  /** Projects waiting (column or `attente_de`) without activity for `followUpDays` days. */
  followUp: { project: string; waitingFor: string | null; days: number | null; lastDay: string | null }[];
  followUpDays: number;
  /** "Projet du moment" blocks finished today. */
  blocks: IntentSummary[];
};

/** A task marked done today in a project journal (by the board or an agent). */
export type DoneLine = { project: string; text: string; by: string | null };

/** Plan step 2 (8c): the `## Question` of the newest Manager brief and the user's answers (Superviseur/reponses/<day>.md). */
export type BriefQuestion = {
  /** YYYY-MM-DD of the brief (the answer file has the same day). */
  day: string;
  /** Brief file relative to the vault. */
  file: string;
  /** Hash of the brief as read: an answer is refused if the brief changed since. */
  rev: string;
  /** Markdown text of the question, without its option lines. */
  question: string;
  /** 10c: the Manager's options (buttons), none or 2 to 3. */
  options: BriefOption[];
  /** Answers already written, oldest first (`HH:MM`). */
  answers: { at: string; text: string }[];
};

export type GraphicApps = {
  /** Window, in minutes. */
  minutes: number;
  apps: { name: string; kind: AppKind; lastAt: string; front: boolean }[];
};

/** Step 6: a finished "projet du moment" block (totals only). */
export type IntentSummary = {
  project: string;
  /** ISO. */
  start: string;
  end: string;
  /** Planned length in minutes; null = until the evening. */
  planned: number | null;
  /** Minutes on the project, on another project, present without a project. */
  on: number;
  off: number;
  none: number;
  /** Step 9c: drifts during the block (absent for blocks finished before 15/11). */
  drifts?: number;
  /** Step 11b: block away from the Mac (no drift); `awayMinutes` = its length minus the minutes measured at the Mac, added to the project. */
  away?: boolean;
  awayMinutes?: number;
};

export type IntentState = {
  current: {
    project: string;
    startedAt: string;
    /** null = until the evening. */
    endsAt: string | null;
    planned: number | null;
    on: number;
    off: number;
    none: number;
    /** The project is in the Focus column. */
    inFocus: boolean;
    /** On another project for `driftMinutes` in a row. */
    drift: { project: string; minutes: number; since: string } | null;
    /** Step 11b: block away from the Mac (« hors Mac »): no drift, counted from its start and end. */
    away?: boolean;
  } | null;
  /** Last block finished today. `timeUp`: it ran to its planned end (not stopped, not "until the evening"). */
  last: (IntentSummary & { timeUp: boolean }) | null;
  today: { blocks: number; on: number; off: number };
  driftMinutes: number;
  /** Lengths offered by the page, in minutes. */
  durations: number[];
  /** Step 9d: hour of the day (local) from which the page opens Bilan by itself. */
  reviewHour: number;
};

export type SwitchStats = {
  today: {
    switches: number;
    byHour: number[];
    longest: { project: string; minutes: number } | null;
    current: { project: string; minutes: number } | null;
  };
  /** Monday to today. */
  week: { day: string; switches: number; minutes: number }[];
  /** A switch counts after this many minutes in a row on another project. */
  minRun: number;
};

/** Focus column limit and Focus projects without recent activity. */
export type WipState = {
  limit: number;
  count: number;
  dormantDays: number;
  /** `days` null: no activity seen at all since the time log started. */
  dormant: { project: string; days: number | null; lastDay: string | null }[];
};

export type ConcentrationState = {
  intent: IntentState;
  switches: SwitchStats;
  wip: WipState;
};

/** Step 5: one calendar occurrence (macOS Calendar, synced from Google). In memory only: titles are never written. */
export type AgendaEvent = {
  id: string;
  title: string;
  calendar: string;
  /** ISO start; local midnight for all-day events. */
  start: string;
  end: string | null;
  allDay: boolean;
  /** YYYY-MM-DD (local) of this occurrence. */
  day: string;
  project: string | null;
};

export type AgendaState = {
  ok: boolean;
  error: string | null;
  /** Window of the reading, in days from today. */
  days: number;
  events: AgendaEvent[];
};

export type QuoteStatus = "pending" | "draft" | "signed" | "invoiced" | "dropped";
export type InvoiceStatus = "paid" | "unpaid";

/** Step 5: a quote or an invoice, from the register (vault) and the file names of the Drive (never opened). */
export type BillingDoc = {
  kind: "quote" | "invoice";
  /** OVO-2026-010, FACT-OVO-2026-003. */
  number: string;
  client: string;
  project: string | null;
  /** YYYY-MM-DD, or YYYY-MM when the register only has the month. */
  issued: string | null;
  /** Raw "Envoyé" / "Envoi / dépôt" cell ("Chorus 12/10/2026"), null when unknown. */
  sent: string | null;
  /** YYYY-MM-DD found in `sent`. */
  sentDay: string | null;
  status: QuoteStatus | InvoiceStatus;
  /** YYYY-MM-DD of the signature or payment, when the register has it. */
  doneDay: string | null;
  /** Invoice of the quote, or quote of the invoice. */
  linked: string | null;
  /** Days since sent (else issued), for open documents. */
  age: number | null;
  /** Unpaid invoice older than the payment term. */
  late: boolean;
  onDrive: boolean;
  inRegister: boolean;
  note: string | null;
};

export type BillingState = {
  ok: boolean;
  error: string | null;
  /** The register note was found and parsed. */
  register: boolean;
  /** Payment term used for `late`, in days. */
  termDays: number;
  docs: BillingDoc[];
};

/** Step 5: ntfy alerts ("une session t'attend"). The topic itself never reaches the page. */
export type AlertsState = {
  enabled: boolean;
  dryRun: boolean;
  /** Why alerts are off ("disabled": no TB_NTFY=1, "no-topic"), or the last send error. */
  error: string | null;
  lastSentAt: string | null;
  /** Page URL used as the click target (Tailscale, TB_TAILSCALE=1), when known. */
  publicUrl: string | null;
};

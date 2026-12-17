import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOME = homedir();

export const config = {
  host: "127.0.0.1",
  port: Number(process.env.TB_PORT ?? 4317),
  home: HOME,
  vault: process.env.TB_VAULT ?? join(HOME, "Documents", "Vault"),
  claudeSessionsDir: join(HOME, ".claude", "sessions"),
  claudeProjectsDir: join(HOME, ".claude", "projects"),
  codexDir: join(HOME, ".codex"),
  codexSessionsDir: join(HOME, ".codex", "sessions"),
  /** Codex thread names (`threads` table); default: newest ~/.codex/state_<n>.sqlite. */
  codexStateDb: process.env.TB_CODEX_STATE_DB ?? null,
  opencodeDb: process.env.TB_OPENCODE_DB ?? join(HOME, ".local", "share", "opencode", "opencode.db"),
  antigravityDir: process.env.TB_ANTIGRAVITY_DIR ?? join(HOME, ".gemini", "antigravity-cli"),
  /** Mistral Vibe: state files of the vault hook (.tools/vibe-hook.sh), and Vibe's own sessions. */
  vibeStateDir: process.env.TB_VIBE_STATE_DIR ?? join(HOME, ".vibe", "vault-log", "sessions"),
  vibeSessionDir: process.env.TB_VIBE_SESSION_DIR ?? join(HOME, ".vibe", "logs", "session", "unified"),
  /** Mistral Vibe: token counters of each model response, written by the vault hook's post_llm. */
  vibeUsageDir: process.env.TB_VIBE_USAGE_DIR ?? join(HOME, ".vibe", "vault-log", "usage"),
  dataDir: process.env.TB_DATA_DIR ?? join(HOME, ".terminal-board"),
  /** Work folder (CLIENTS/*, PERSO/*) scanned for files modified outside the terminal (step 4). Missing: nothing shown. */
  driveWork: process.env.TB_DRIVE ?? join(HOME, "Drive", "WORK"),
  /** macOS Calendar database (synced from the Google accounts of Calendar.app), read-only (step 5). */
  calendarDb: process.env.TB_CALENDAR_DB ?? join(HOME, "Library", "Group Containers", "group.com.apple.calendar", "Calendar.sqlitedb"),
  /** Quotes and invoices (Devis/<Client>/, Factures/<Client>/): file names only (step 5). Missing: nothing shown. */
  billingDir: process.env.TB_BILLING ?? join(HOME, "Drive", "ADMIN", "Billing"),
  repoRoot:fileURLToPath(new URL("..", import.meta.url)),
  pollMs: 2_000,
  ghosttyTimeoutMs: 3_000,
  projectsRefreshMs: 10 * 60_000,
  sessionLogsRefreshMs: 60_000,
  kanbanRefreshMs: 60_000,
  ssePingMs: 20_000,
  driveRefreshMs: 120_000,
  /** Step 7: token usage and API-rate cost, re-read every 15 s (only the new bytes of each file). */
  usageRefreshMs: 15_000,
  pricesFile: process.env.TB_PRICES ?? join(fileURLToPath(new URL("..", import.meta.url)), "config", "prices.json"),
  driveDays: 3,
  agendaRefreshMs: 5 * 60_000,
  agendaDays: 7,
  billingRefreshMs: 5 * 60_000,
  /** Payment term of an invoice, in days (French default: 30). */
  paymentTermDays: 30,
  /** A session must wait this long before an ntfy alert goes out (the user often answers at once). */
  alertAfterMs: 30_000,
  /** Phone access through `tailscale serve`: off unless TB_TAILSCALE=1 (the Mac's Tailscale name is then read at run time). */
  tailscaleEnabled: process.env.TB_TAILSCALE === "1",
  /** ntfy phone alerts: off unless TB_NTFY=1. */
  ntfyEnabled: process.env.TB_NTFY === "1",
  ntfyServer: process.env.TB_NTFY_SERVER ?? "https://ntfy.sh",
  /** TB_NTFY_DRY=1: log the alert instead of sending it. */
  ntfyDryRun: process.env.TB_NTFY_DRY === "1",
  /** Without keyboard or mouse for this long, the user counts as away. */
  awaySeconds: 300,
  /** Step 6: concentration. */
  timeCacheDays: 14,
  switchMinRun: 2,
  pauseMinutes: 30,
  driftMinutes: 10,
  focusLimit: 3,
  dormantDays: 5,
  intentDurations: [25, 50, 90],
  /** Step 11b: a block « hors Mac » without a length stops by itself after this long (minutes). */
  awayMaxMinutes: 240,
  /** Step 11b: longest time declared after the fact, in one go (minutes). */
  awayDeclareMaxMinutes: 600,
  /** Step 9d: from this hour (local, 0-23) the page opens Bilan when no block runs. */
  reviewHour: 18,
  /** Step 9c: a waiting project shows in « À relancer » after this many days without activity. */
  followUpDays: 7,
  /** Step 9c: a failed read of the token history is tried again after this long. */
  usageHistoryRetryMs: 60 * 60_000,
  /** Step 10d: reminder of the tasks validated by a click. Orange (and eligible for the ntfy alert) after this long. */
  reminderLateMs: 2 * 60 * 60_000,
  /** A validated task is reminded for this many days at most (« Plus tard · demain » must survive the night). */
  reminderKeepDays: 2,
  /** « Prochaine : … ? » wording after a block, for this long. */
  reminderAfterBlockMs: 15 * 60_000,
  /** « Plus tard » offers this hour (local) while it is before it, else only tomorrow. */
  reminderLaterHour: 14,
  /** ntfy « une tâche validée t'attend »: free slot of the agenda of at least this many minutes (shortest block), 2 a day. */
  reminderSlotMin: 25,
  reminderWindowMin: 10,
  reminderMaxPerDay: 2,
  /** ntfy « une tâche validée t'attend » (10d): text agreed by the user on 20/11. TB_NTFY_TASKS=0 turns it off. */
  ntfyTaskReminder: process.env.TB_NTFY_TASKS !== "0",
  /** Header token: graphic apps used in front in this window. */
  graphicWindowMs: 30 * 60_000,
};

export const paths = {
  history: join(config.dataDir, "history.jsonl"),
  timeDir: join(config.dataDir, "time"),
  /** Step 9c: token counters per day (no text, no id, no path). */
  usageDir: join(config.dataDir, "usage"),
  intent: join(config.dataDir, "intent.json"),
  /** Step 10d: tasks validated by a click (project, full text, time), reminder snoozes, ntfy count of the day. */
  validated: join(config.dataDir, "validated.json"),
  projectsConfig: join(config.repoRoot, "config", "projects.json"),
  agendaConfig: join(config.repoRoot, "config", "agenda.json"),
  register: process.env.TB_REGISTER ?? join(config.vault, "registre-devis-factures.md"),
  webDist: join(config.repoRoot, "web", "dist"),
};

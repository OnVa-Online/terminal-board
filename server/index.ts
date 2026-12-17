import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { relative } from "node:path";
import { config, paths } from "./config.ts";
import { Board, type TaskAction } from "./state.ts";
import { focusTerminal } from "./focus.ts";
import { cacheControlFor, wantsPageFallback } from "./static.ts";
import { readPublicUrl } from "./alerts.ts";
import { checkRequest, HostList, hostOfUrl, loggable, logLimiter, normHost } from "./guard.ts";
import { pickFolder } from "./picker.ts";
import type { KanbanColumn } from "./types.ts";

// ~/.terminal-board (time, usage, history, intent, logs) is readable by this user only.
try {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(config.dataDir, 0o700);
} catch (e) {
  console.warn(`[guard] cannot restrict ${config.dataDir}: ${(e as Error).message}`);
}

const board = new Board();
const app = new Hono();

// Security refactor (15/11), see guard.ts: Host allow-list (DNS rebinding), Origin check on writes,
// loopback-only hook, real body cap (a chunked request has no content-length), response headers.
// Local only by default; TB_TAILSCALE=1 adds this Mac's Tailscale name (read at run time, never stored).
const hosts = new HostList(config.port, config.tailscaleEnabled ? async () => hostOfUrl(await readPublicUrl()) : null);
void hosts.refresh();
const warn = logLimiter();

app.use("*", async (c, next) => {
  const host = c.req.header("host");
  const info = { method: c.req.method, path: c.req.path, host, origin: c.req.header("origin"), fetchSite: c.req.header("sec-fetch-site") };
  await hosts.allows(host);
  const v = checkRequest(info, hosts.has, hosts.loopbackSet);
  if (!v.ok) {
    warn(`[guard] refused (${v.reason}) ${info.method} ${loggable(info.path)} host=${loggable(host)} origin=${loggable(info.origin)}`);
    return c.text("Forbidden", 403);
  }
  await next();
});

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      // React sets styles through the DOM (allowed); offline.html has a <style> block.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      workerSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
    // Plain HTTP on 127.0.0.1; HTTPS (TB_TAILSCALE=1) is Tailscale's business.
    strictTransportSecurity: false,
  }),
);

app.use("/api/*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ ok: false, error: "too-large", message: "Requête refusée." }, 413) }));

app.get("/api/state", (c) => c.json(board.state));

app.get("/api/events", (c) =>
  streamSSE(c, async (stream) => {
    let id = 0;
    const send = (state: unknown) => stream.writeSSE({ event: "state", data: JSON.stringify(state), id: String(++id) });
    await send(board.state);
    const unsubscribe = board.subscribe((s) => void send(s));
    const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: board.state.generatedAt }), config.ssePingMs);
    await new Promise<void>((resolve) => stream.onAbort(resolve));
    clearInterval(ping);
    unsubscribe();
  }),
);

app.post("/api/focus/:id", async (c) => {
  const id = c.req.param("id");
  if (!board.state.terminals.some((t) => t.id === id)) return c.json({ ok: false, error: "unknown-terminal" }, 404);
  const res = await focusTerminal(id);
  if (res.ok) return c.json(res);
  // osascript's stderr stays in the server log, never in the response.
  console.warn(`[focus] failed: ${loggable(res.error)}`);
  return c.json({ ok: false, error: res.error === "not-found" || res.error === "invalid-id" ? res.error : "focus-failed" }, 500);
});

// Step 6: "projet du moment", the only write the page can ask for (~/.terminal-board/intent.json).
// JSON only: a cross-site form or no-cors request cannot send application/json
// without a CORS preflight, which this server never answers.
const isJson = (ct: string | undefined) => !!ct && /^application\/json\b/i.test(ct);

app.post("/api/intent", async (c) => {
  if (!isJson(c.req.header("content-type"))) return c.json({ ok: false, error: "json-only" }, 415);
  if (Number(c.req.header("content-length") ?? 0) > 1024) return c.json({ ok: false, error: "too-large" }, 413);
  const body = (await c.req.json().catch(() => null)) as { project?: unknown; minutes?: unknown; away?: unknown } | null;
  const project = typeof body?.project === "string" ? body.project.normalize("NFC") : null;
  const minutes = body?.minutes === undefined ? null : body.minutes;
  // 11b: `away: true` = block « hors Mac ».
  if (body?.away !== undefined && typeof body.away !== "boolean") return c.json({ ok: false, error: "invalid" }, 400);
  if (!project || !board.startIntent(project, minutes as number | null, body?.away === true)) return c.json({ ok: false, error: "invalid" }, 400);
  return c.json({ ok: true });
});

// Step 11b: time away from the Mac declared after the fact (~/.terminal-board/time/ only, nothing in the vault).
app.post("/api/time/away", async (c) => {
  const r = await readJson(c, 1024);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { project, minutes, day } = r.body;
  if (typeof project !== "string" || project.length > 200 || typeof minutes !== "number" || (day !== "today" && day !== "yesterday"))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = board.declareAway(project.normalize("NFC"), minutes, day);
  return c.json({ ...res, ...(res.ok ? {} : { error: "refused" }) }, res.ok ? 200 : 409);
});

app.delete("/api/intent", (c) => {
  board.stopIntent();
  return c.json({ ok: true });
});

// Plan step 2 (8a, 13/11): the board writes in the vault (vaultwrite.ts for the guards).
// JSON only, small bodies, files resolved server side from the project name or proposal id.
const COLUMNS = new Set(["focus", "active", "waiting", "paused", "closed"]);
const revOf = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{16}$/.test(v) ? v : v === null ? null : undefined);

type JsonRead = { ok: true; body: Record<string, unknown> } | { ok: false; error: string; status: 400 | 413 | 415 };

async function readJson(c: { req: { header: (n: string) => string | undefined; json: () => Promise<unknown> } }, maxBytes = 2048): Promise<JsonRead> {
  if (!isJson(c.req.header("content-type"))) return { ok: false, error: "json-only", status: 415 };
  if (Number(c.req.header("content-length") ?? 0) > maxBytes) return { ok: false, error: "too-large", status: 413 };
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return { ok: false, error: "invalid", status: 400 };
  return { ok: true, body: body as Record<string, unknown> };
}

app.post("/api/projects/move", async (c) => {
  const r = await readJson(c);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { project, to, entryRev, etatRev } = r.body;
  const e = revOf(entryRev);
  const s = revOf(etatRev);
  if (typeof project !== "string" || typeof to !== "string" || !COLUMNS.has(to) || e === undefined || s === undefined)
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = await board.moveCard(project.normalize("NFC"), to as KanbanColumn, { entryRev: e, etatRev: s });
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

app.post("/api/proposals/validate", async (c) => {
  // `text`: the user's edited version (« Modifier »), up to a few kB of French.
  const r = await readJson(c, 8192);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { id, rev, text } = r.body;
  if (typeof id !== "string" || id.length > 300 || !revOf(rev) || (text !== undefined && (typeof text !== "string" || text.length > 3000)))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = await board.validateProposal(id.normalize("NFC"), rev as string, typeof text === "string" ? text.normalize("NFC") : null);
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// 13/11: « Écarter » a proposal (ticked with an « écartée » mark, nothing applied).
app.post("/api/proposals/dismiss", async (c) => {
  const r = await readJson(c);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { id, rev, reason } = r.body;
  if (typeof id !== "string" || id.length > 300 || !revOf(rev) || (reason !== undefined && (typeof reason !== "string" || reason.length > 600)))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = await board.dismissProposal(id.normalize("NFC"), rev as string, typeof reason === "string" ? reason.normalize("NFC") : "");
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// Plan step 2 (8b): tasks of the entry note (`## Tâches`).
const TASK_ACTIONS = new Set(["add", "done", "wait", "resume", "up", "down", "edit"]);
app.post("/api/tasks", async (c) => {
  const r = await readJson(c, 4096);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { project, entryRev, action, line, text, reason, top } = r.body;
  const str = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max);
  if (
    typeof project !== "string" ||
    !revOf(entryRev) ||
    typeof action !== "string" ||
    !TASK_ACTIONS.has(action) ||
    (action === "add" ? typeof text !== "string" : !Number.isInteger(line) || (line as number) < 1) ||
    !str(text, 1200) ||
    !str(reason, 600)
  )
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const nfc = (v: unknown) => (typeof v === "string" ? v.normalize("NFC") : undefined);
  const a = (action === "add" ? { action, text: nfc(text)!, top: top === true } : { action, line, text: nfc(text), reason: nfc(reason) }) as TaskAction;
  const res = await board.taskAction(project.normalize("NFC"), entryRev as string, a);
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// Step 11a: free note « j'ai fait X » at the end of the project journal (« fait » line).
app.post("/api/notes", async (c) => {
  const r = await readJson(c, 4096);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { project, text } = r.body;
  if (typeof project !== "string" || project.length > 200 || typeof text !== "string" || text.length > 1200)
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = await board.addNote(project.normalize("NFC"), text.normalize("NFC"));
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// Step 10d: « Plus tard » on the reminder of a validated task (14 h or tomorrow). Kept in ~/.terminal-board only, nothing in the vault.
app.post("/api/reminders/later", async (c) => {
  const r = await readJson(c, 512);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { id, when } = r.body;
  if (typeof id !== "string" || !/^[0-9a-z]{1,40}$/.test(id) || (when !== "today" && when !== "tomorrow"))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  if (!board.snoozeReminder(id, when)) return c.json({ ok: false, error: "unknown", message: "Rappel introuvable, ou il est déjà trop tard pour 14 h." }, 409);
  return c.json({ ok: true, message: when === "today" ? "Rappel repoussé à 14 h." : "Rappel repoussé à demain 9 h." });
});

// 17/12: « Choisir un dossier… » of the new project form: macOS's dialog, on the Mac, from a page opened on the Mac only.
app.post("/api/pick-folder", async (c) => {
  if (!hosts.loopbackSet.has(normHost(c.req.header("host") ?? ""))) return c.json({ ok: false, error: "remote", message: "Seulement depuis le Mac : la fenêtre s'ouvrirait sur son écran." }, 403);
  const r = await pickFolder();
  if (!r.ok) return c.json(r, r.error === "busy" ? 409 : 200);
  const f = board.linkFolder(r.path);
  if (!f) return c.json({ ok: false, error: "failed", message: "Aucun dossier choisi." });
  return c.json(f.ok ? { ok: true, path: f.shown } : { ok: false, error: "folder", path: r.path, message: f.message });
});

// Plan step 2 (8c): create a project (entry note, journal, state note, CHANGELOG line); 17/12: optional linked folder.
app.post("/api/projects/create", async (c) => {
  const r = await readJson(c, 4096);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { name, nature, statut, about, task, folder } = r.body;
  const str = (v: unknown, max: number) => v === undefined || (typeof v === "string" && v.length <= max);
  if (typeof name !== "string" || name.length > 200 || typeof nature !== "string" || typeof statut !== "string" || !str(about, 1200) || !str(task, 1200) || !str(folder, 1200))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const nfc = (v: unknown) => (typeof v === "string" ? v.normalize("NFC") : undefined);
  const res = await board.createProject({ name: name.normalize("NFC"), nature, statut, about: nfc(about), task: nfc(task), folder: nfc(folder) });
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// Plan step 2 (8c): answer the question of the newest brief (Superviseur/reponses/<day>.md); 10c: or choose an option.
app.post("/api/brief/answer", async (c) => {
  const r = await readJson(c, 16384);
  if (!r.ok) return c.json({ ok: false, error: r.error, message: "Requête refusée." }, r.status);
  const { day, rev, text, choice } = r.body;
  // 10c: a free text, or the letter of one of the Manager's options (never both).
  const okText = typeof text === "string" && text.length <= 4000 && choice === undefined;
  const okChoice = typeof choice === "string" && /^[A-D]$/.test(choice) && text === undefined;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !revOf(rev) || !(okText || okChoice))
    return c.json({ ok: false, error: "invalid", message: "Requête invalide." }, 400);
  const res = await board.answerBrief(day, rev as string, okChoice ? { choice: choice as string } : { text: (text as string).normalize("NFC") });
  return c.json(res, res.ok ? 200 : (res.status as 400));
});

// Claude Code Notification hook (type "http" in ~/.claude/settings.json).
// Only session_id, notification_type and message are kept. Always 204 with
// an empty body: the hook has no decision control and must never block.
// Loopback Host only and never with an Origin (guard.ts); the body cap is the /api/* one.
app.post("/api/hooks/claude", async (c) => {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > 64 * 1024) return c.body(null, 204);
  const body = await c.req.json().catch(() => null);
  board.notifyHook(body);
  return c.body(null, 204);
});

if (existsSync(paths.webDist)) {
  const root = relative(process.cwd(), paths.webDist) || ".";
  const onFound = (path: string, c: { header: (name: string, value: string) => void }) => c.header("Cache-Control", cacheControlFor(path));
  app.use("/*", serveStatic({ root, onFound }));
  const page = serveStatic({ path: `${root}/index.html`, onFound });
  app.get("*", async (c, next) => {
    if (!wantsPageFallback(c.req.path)) return c.notFound();
    return (await page(c, next)) ?? c.notFound();
  });
} else {
  app.get("/", (c) => c.text("Page not built yet: run `npm run build` (or `npm run dev`)."));
}

board.start();
serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`Terminal Board on http://${info.address}:${info.port}`);
});

const shutdown = () => {
  board.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

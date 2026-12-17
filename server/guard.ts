/**
 * Security refactor (15/11): who may talk to the server.
 *
 * - Host allow-list on every route (page, /api/state, SSE, writes). Without it, DNS rebinding lets
 *   any web page open in Firefox read the board (prompts, projects, agenda) and call the write
 *   routes: the browser treats `evil.example` resolving to 127.0.0.1 as its own origin.
 *   Allowed: 127.0.0.1, localhost and [::1] on the board's port. With TB_TAILSCALE=1 only, also
 *   this Mac's Tailscale name (`tailscale serve`, HTTPS, devices of the user's tailnet), read at
 *   run time with `tailscale status`: no name is stored anywhere.
 * - Unsafe methods (POST, DELETE…): an `Origin` header, when present, must name an allowed host;
 *   `Sec-Fetch-Site: cross-site` is refused. A missing Origin is allowed: the Claude Code hook and
 *   `scripts/service.sh` (curl) send none, and a browser always sends one on a POST.
 * - The Claude Code hook (`/api/hooks/claude`): loopback Host only, and never with an Origin
 *   (it parses JSON whatever the content type, so a cross-site text/plain form must not reach it).
 */

export type RequestInfo = {
  method: string;
  path: string;
  host: string | undefined;
  origin: string | undefined;
  fetchSite: string | undefined;
};

export type Verdict = { ok: true } | { ok: false; reason: "host" | "origin" | "cross-site" | "hook" };

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
export const HOOK_PATH = "/api/hooks/claude";

export const loopbackHosts = (port: number) => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);

/** `Host` header (or URL host) as compared: lower case, default ports dropped. */
export function normHost(h: string): string {
  return h.trim().toLowerCase().replace(/\.$/, "").replace(/:(443|80)$/, "");
}

/** Host part of an `Origin` header, or null for `null`, garbage, or a scheme other than http(s). */
export function originHost(origin: string): string | null {
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return normHost(u.host);
  } catch {
    return null;
  }
}

export function checkRequest(r: RequestInfo, allowed: (host: string) => boolean, loopback: Set<string>): Verdict {
  const host = r.host ? normHost(r.host) : "";
  if (!host || !allowed(host)) return { ok: false, reason: "host" };
  if (r.path === HOOK_PATH) {
    if (!loopback.has(host) || r.origin !== undefined) return { ok: false, reason: "hook" };
    return { ok: true };
  }
  if (SAFE.has(r.method.toUpperCase())) return { ok: true };
  if (r.fetchSite && r.fetchSite.toLowerCase() === "cross-site") return { ok: false, reason: "cross-site" };
  if (r.origin !== undefined) {
    const oh = originHost(r.origin);
    if (!oh || !allowed(oh)) return { ok: false, reason: "origin" };
  }
  return { ok: true };
}

/**
 * The allowed hosts: loopback on the port, plus (`readName` given, TB_TAILSCALE=1) the Tailscale name
 * read with `tailscale status`. Without `readName`, loopback only and nothing is ever spawned.
 * The name is read at start; an unknown `*.ts.net` host triggers one more reading, at most once a
 * minute, so a hostile request cannot make the server spawn processes in a loop.
 */
export class HostList {
  private loopback: Set<string>;
  private tailnet: string | null = null;
  private readAt = -Infinity;
  private reading: Promise<void> | null = null;
  private readName: (() => Promise<string | null>) | null;
  private now: () => number;
  private minGapMs: number;

  constructor(port: number, readName: (() => Promise<string | null>) | null = null, opts: { now?: () => number; minGapMs?: number } = {}) {
    this.loopback = loopbackHosts(port);
    this.readName = readName;
    this.now = opts.now ?? Date.now;
    this.minGapMs = opts.minGapMs ?? 60_000;
  }

  get loopbackSet(): Set<string> {
    return this.loopback;
  }

  has = (host: string): boolean => this.loopback.has(host) || (this.tailnet !== null && host === this.tailnet);

  /** Reads the Tailscale name now unless one reading is under way or was done less than a minute ago. */
  refresh(): Promise<void> {
    if (!this.readName) return Promise.resolve();
    if (this.reading) return this.reading;
    if (this.now() - this.readAt < this.minGapMs) return Promise.resolve();
    this.readAt = this.now();
    this.reading = this.readName()
      .then((name) => {
        if (name) this.tailnet = normHost(name);
      })
      .catch(() => undefined)
      .finally(() => {
        this.reading = null;
      });
    return this.reading;
  }

  /** `has`, with one rate-limited re-reading of the Tailscale name for an unknown `*.ts.net` host. */
  async allows(host: string | undefined): Promise<boolean> {
    if (!host) return false;
    const h = normHost(host);
    if (this.has(h)) return true;
    if (!this.readName || !h.endsWith(".ts.net")) return false;
    await this.refresh();
    return this.has(h);
  }
}

/** `https://name.tailnet.ts.net/` → `name.tailnet.ts.net`. */
export const hostOfUrl = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return normHost(new URL(url).host);
  } catch {
    return null;
  }
};

/** A header value as it may be logged: printable ASCII, 80 characters at most. */
export const loggable = (v: string | undefined) => (v === undefined ? "-" : v.replace(/[^\x20-\x7e]/g, "?").slice(0, 80));

/** At most `max` log lines per minute (a rebinding page could otherwise fill the logs). */
export function logLimiter(max = 20, now = Date.now) {
  let windowStart = 0;
  let count = 0;
  return (line: string) => {
    const t = now();
    if (t - windowStart > 60_000) {
      windowStart = t;
      count = 0;
    }
    if (++count <= max) console.warn(line);
  };
}

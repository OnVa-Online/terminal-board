/**
 * Security refactor (15/11): who may talk to the server.
 *
 * - Host allow-list on every route (page, /api/state, SSE, writes). Without it, DNS rebinding lets
 *   any web page open in Firefox read the board (prompts, projects, agenda) and call the write
 *   routes: the browser treats `evil.example` resolving to 127.0.0.1 as its own origin.
 *   Allowed: 127.0.0.1, localhost and [::1] on the board's port, nothing else (local-only build:
 *   no remote access, no tunnel name).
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

/** The allowed hosts: loopback on the board's port, and nothing else. */
export class HostList {
  private loopback: Set<string>;

  constructor(port: number) {
    this.loopback = loopbackHosts(port);
  }

  get loopbackSet(): Set<string> {
    return this.loopback;
  }

  has = (host: string): boolean => this.loopback.has(host);

  allows(host: string | undefined): boolean {
    return !!host && this.has(normHost(host));
  }
}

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

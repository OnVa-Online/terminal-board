import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRequest, HostList, hostOfUrl, loggable, loopbackHosts, normHost, originHost } from "./guard.ts";
import { oneLine, VaultWriter, yamlString } from "./vaultwrite.ts";
import { cleanAnswer, cleanLine } from "./projectcreate.ts";

// Security refactor (15/11).

// Local by default: a tunnel or LAN name is refused like any foreign host (TB_TAILSCALE=1: see below).
const TS = "mac.example-tailnet.ts.net";
const loop = loopbackHosts(4317);
const allowed = (h: string) => loop.has(h);
const req = (o: Partial<{ method: string; path: string; host: string; origin: string; fetchSite: string }>) => ({
  method: "GET",
  path: "/api/state",
  host: "127.0.0.1:4317",
  origin: undefined,
  fetchSite: undefined,
  ...o,
});

test("guard: Host allow-list on every route (DNS rebinding)", () => {
  assert.deepEqual(checkRequest(req({}), allowed, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ host: "localhost:4317" }), allowed, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ host: "[::1]:4317" }), allowed, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ host: "LOCALHOST:4317" }), allowed, loop), { ok: true });
  for (const host of ["evil.example:4317", "127.0.0.1:4318", "127.0.0.1", TS, `${TS}:443`, "192.168.1.10:4317", "", undefined])
    assert.deepEqual(checkRequest(req({ host: host as string }), allowed, loop), { ok: false, reason: "host" }, String(host));
  assert.deepEqual(checkRequest(req({ path: "/", host: "evil.example:4317" }), allowed, loop), { ok: false, reason: "host" });
});

test("guard: writes refuse a foreign Origin and cross-site fetches, allow a missing Origin", () => {
  const post = (o: object) => checkRequest(req({ method: "POST", path: "/api/tasks", ...o }), allowed, loop);
  assert.deepEqual(post({ origin: "http://127.0.0.1:4317" }), { ok: true });
  assert.deepEqual(post({ origin: `https://${TS}` }), { ok: false, reason: "origin" });
  assert.deepEqual(post({}), { ok: true });
  assert.deepEqual(post({ origin: "https://evil.example" }), { ok: false, reason: "origin" });
  assert.deepEqual(post({ origin: "http://127.0.0.1:5173" }), { ok: false, reason: "origin" });
  assert.deepEqual(post({ origin: "null" }), { ok: false, reason: "origin" });
  assert.deepEqual(post({ fetchSite: "cross-site" }), { ok: false, reason: "cross-site" });
  assert.deepEqual(post({ origin: "http://127.0.0.1:4317", fetchSite: "same-origin" }), { ok: true });
  assert.deepEqual(checkRequest(req({ method: "DELETE", path: "/api/intent", origin: "https://evil.example" }), allowed, loop), { ok: false, reason: "origin" });
  // A GET is not checked against Origin (the Host check is what stops rebinding).
  assert.deepEqual(checkRequest(req({ origin: "https://evil.example" }), allowed, loop), { ok: true });
});

test("guard: the Claude hook is loopback only and never with an Origin", () => {
  const hook = (o: object) => checkRequest(req({ method: "POST", path: "/api/hooks/claude", ...o }), allowed, loop);
  assert.deepEqual(hook({}), { ok: true });
  assert.deepEqual(hook({ host: TS }), { ok: false, reason: "host" });
  assert.deepEqual(hook({ origin: "http://127.0.0.1:4317" }), { ok: false, reason: "hook" });
  assert.deepEqual(hook({ origin: "https://evil.example" }), { ok: false, reason: "hook" });
});

test("guard: helpers", () => {
  assert.equal(normHost("Example.COM:80"), "example.com");
  assert.equal(originHost("https://a.ts.net"), "a.ts.net");
  assert.equal(originHost("file:///x"), null);
  assert.equal(originHost("garbage"), null);
  assert.equal(hostOfUrl(`https://${TS}/`), TS);
  assert.equal(hostOfUrl(null), null);
  assert.equal(loggable("a\nbé" + "x".repeat(100)).length, 80);
  assert.ok(!/\n/.test(loggable("a\nb")));
});

test("HostList (TB_TAILSCALE=1): the Tailscale name is read again for an unknown *.ts.net host, at most once a minute", async () => {
  let t = 0;
  let reads = 0;
  let name: string | null = null;
  const list = new HostList(4317, async () => (reads++, name), { now: () => t });
  await list.refresh();
  assert.equal(reads, 1);
  assert.equal(await list.allows("127.0.0.1:4317"), true);
  assert.equal(await list.allows("evil.example"), false);
  assert.equal(reads, 1, "a non ts.net host never triggers a reading");
  name = TS;
  assert.equal(await list.allows(TS), false, "less than a minute after the last reading");
  assert.equal(reads, 1);
  t = 61_000;
  assert.equal(await list.allows(TS), true);
  assert.equal(reads, 2);
  assert.equal(await list.allows("other.ts.net"), false);
  assert.equal(reads, 2);
});

test("guard: with the Tailscale name allowed (TB_TAILSCALE=1), Host and Origin checks still hold", () => {
  const withTs = (h: string) => loop.has(h) || h === TS;
  assert.deepEqual(checkRequest(req({ host: TS }), withTs, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ host: `${TS}:443` }), withTs, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ method: "POST", path: "/api/tasks", host: TS, origin: `https://${TS}` }), withTs, loop), { ok: true });
  assert.deepEqual(checkRequest(req({ method: "POST", path: "/api/tasks", host: TS, origin: "https://evil.example" }), withTs, loop), { ok: false, reason: "origin" });
  assert.deepEqual(checkRequest(req({ host: "other.example-tailnet.ts.net" }), withTs, loop), { ok: false, reason: "host" });
  assert.deepEqual(checkRequest(req({ method: "POST", path: "/api/hooks/claude", host: TS }), withTs, loop), { ok: false, reason: "hook" });
});

test("HostList without TB_TAILSCALE: never reads a name, *.ts.net refused", async () => {
  const list = new HostList(4317);
  await list.refresh();
  assert.equal(await list.allows(TS), false);
  assert.equal(await list.allows("127.0.0.1:4317"), true);
});

test("text cleaners: control characters and U+2028/2029 never reach a note", () => {
  assert.equal(oneLine("a b\u0000c\u001bd\u0085e", 100), "a b c d e");
  assert.equal(yamlString("x y\rz"), '"x y z"');
  assert.equal(cleanLine("a b", 100), "a b");
  assert.equal(cleanAnswer("ligne 1\u0000\nligne  2\t!"), "ligne 1\nligne 2\t!");
});

test("VaultWriter: CLAUDE.md in any case, and symbolic links out of the vault, are refused", async () => {
  const vault = mkdtempSync(join(tmpdir(), "tb-vaultsec-"));
  const outside = mkdtempSync(join(tmpdir(), "tb-outside-"));
  writeFileSync(join(vault, "CLAUDE.md"), "x\n");
  writeFileSync(join(outside, "secret.md"), "s\n");
  mkdirSync(join(vault, "Projects"));
  symlinkSync(outside, join(vault, "Projects", "Out"));
  symlinkSync(join(vault, "CLAUDE.md"), join(vault, "Projects", "alias.md"));
  symlinkSync(join(outside, "nowhere.md"), join(vault, "Projects", "dangling.md"));
  const w = new VaultWriter(vault, () => new Date(), "/usr/bin/false");
  const edit = (rel: string, create = false) => ({ path: join(vault, rel), expectRev: null, create, apply: (t: string) => t + "y\n" });
  for (const rel of ["claude.md", "Claude.MD", "AGENTS.md"]) {
    const r = await w.write([edit(rel)], "test");
    assert.equal(r.ok, false, rel);
    assert.equal((r as { error: string }).error, "path", rel);
  }
  for (const [rel, create] of [["Projects/Out/secret.md", false], ["Projects/Out/new.md", true], ["Projects/alias.md", false], ["Projects/dangling.md", true]] as const) {
    const r = await w.write([edit(rel, create)], "test");
    assert.equal((r as { error: string }).error, "path", rel);
  }
  assert.equal(readFileSync(join(outside, "secret.md"), "utf8"), "s\n");
  assert.equal(readFileSync(join(vault, "CLAUDE.md"), "utf8"), "x\n");
  // A normal file is still written (the commit fails with /usr/bin/false: written, not committed).
  writeFileSync(join(vault, "Projects", "ok.md"), "a\n");
  const r = await w.write([edit("Projects/ok.md")], "test");
  assert.equal(r.ok, true);
  assert.equal(readFileSync(join(vault, "Projects", "ok.md"), "utf8"), "a\ny\n");
});

// 21/11: offline.html had onclick="location.reload()", blocked by the CSP (script-src 'self'),
// so "Réessayer" did nothing. No inline script or inline handler in any page we serve.
test("pages have no inline script or inline event handler (CSP)", () => {
  const pages = ["web/index.html", ...readdirSync("web/public").filter((f) => f.endsWith(".html")).map((f) => `web/public/${f}`)];
  for (const page of pages) {
    const html = readFileSync(page, "utf8");
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${page}: inline event handler`);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(m[1], /\ssrc=/, `${page}: inline <script>`);
      assert.equal(m[2].trim(), "", `${page}: inline <script> body`);
    }
  }
});

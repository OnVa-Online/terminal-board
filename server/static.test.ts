import { test } from "node:test";
import assert from "node:assert/strict";
import { cacheControlFor, wantsPageFallback } from "./static.ts";

test("static: hashed assets are immutable, the rest is revalidated", () => {
  assert.equal(cacheControlFor("web/dist/assets/index-YQdwiwIr.js"), "public, max-age=31536000, immutable");
  assert.equal(cacheControlFor("web/dist/index.html"), "no-cache");
  assert.equal(cacheControlFor("web/dist/sw.js"), "no-cache");
  assert.equal(cacheControlFor("web/dist/manifest.webmanifest"), "no-cache");
});

test("static: index.html fallback only for page paths, never for missing files", () => {
  assert.equal(wantsPageFallback("/"), true);
  assert.equal(wantsPageFallback("/projets"), true);
  assert.equal(wantsPageFallback("/assets/index-OLD123.js"), false);
  assert.equal(wantsPageFallback("/assets/old"), false);
  assert.equal(wantsPageFallback("/favicon.ico"), false);
  assert.equal(wantsPageFallback("/api/unknown"), false);
});

// Terminal Board service worker (step 5): makes the page installable and shows
// a plain "Mac unreachable" page when the Mac is off, out of the tailnet, or the server is down. Nothing else is
// cached: the board is live data, and /api/* (SSE included) always goes to the network.
// v2 (21/11): the retry script moved out of offline.html (CSP), so both files are cached.
const CACHE = "tb-offline-v2";
const OFFLINE = "/offline.html";
const OFFLINE_FILES = [OFFLINE, "/offline.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(OFFLINE_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE)));
    return;
  }
  // The offline page's own script: network first, cached copy when the Mac is unreachable.
  if (new URL(event.request.url).pathname === "/offline.js") {
    event.respondWith(fetch(event.request).catch(() => caches.match("/offline.js")));
  }
});

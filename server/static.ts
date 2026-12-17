/**
 * Cache rules for the built page (web/dist). Vite names files under /assets/ by content
 * hash: they never change, the browser may keep them for a year. Everything else
 * (index.html, sw.js, manifest, icons) is revalidated on every load, so a phone that
 * kept an old index.html never asks for script files that no longer exist.
 */
export function cacheControlFor(path: string): string {
  return /(^|\/)assets\//.test(path) ? "public, max-age=31536000, immutable" : "no-cache";
}

/**
 * The page has no client-side routes (only #projets), so the index.html fallback is for
 * extension-less paths only. A missing /assets/x.js gets a 404, not HTML with a 200
 * (which the browser refuses as a module script: blank page).
 */
export function wantsPageFallback(path: string): boolean {
  if (path.startsWith("/api/") || path.startsWith("/assets/")) return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  return !last.includes(".");
}

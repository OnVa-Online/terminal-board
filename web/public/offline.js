// "Mac injoignable" page: retry button and automatic retry. External file, not inline: the CSP
// (script-src 'self', 15/11) blocks inline handlers, which left the button dead. Cached by sw.js
// next to offline.html, since the server is unreachable when this page shows.
const reload = () => location.reload();
document.getElementById("retry").addEventListener("click", reload);
window.addEventListener("online", reload);

// Small static file, not a navigation: sw.js lets it through to the network.
async function probe() {
  try {
    const res = await fetch("/manifest.webmanifest", { cache: "no-store" });
    if (res.ok) reload();
  } catch {
    // still unreachable
  }
}
setInterval(probe, 10_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") probe();
});

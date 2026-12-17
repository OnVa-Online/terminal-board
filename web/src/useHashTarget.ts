import { useEffect, useRef } from "react";
import { viewFromHash, type View } from "./views.ts";

/**
 * Plan step 3 (8d): the Manager's morning notification opens `#question` (the brief question)
 * or `#projet/<name>` (card of the first priority). Once the view is on screen and the data is in,
 * scrolls there and flashes the target. Runs again when the view changes: a hidden pane cannot scroll.
 */
export function useHashTarget(ready: boolean, view: View) {
  const done = useRef("");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Step 9e: a card outside Focus exists only once Planifier has unfolded the kanban: try again a few times.
    const go = (tries = 12) => {
      let h = location.hash;
      try {
        h = decodeURIComponent(h);
      } catch {
        return;
      }
      if (!ready || viewFromHash(h) !== view || h === done.current) return;
      const el =
        h === "#question" ? document.getElementById("tb-question") : h === "#manager" ? document.getElementById("tb-manager") : h === "#rappel" ? document.getElementById("tb-rappel") : h.startsWith("#projet/") ? document.querySelector(`[data-project="${CSS.escape(h.slice(8))}"]`) : null;
      if (!el) {
        if (tries > 0 && h.startsWith("#projet/")) timer = setTimeout(() => go(tries - 1), 150);
        return;
      }
      done.current = h;
      if (el instanceof HTMLDetailsElement) el.open = true;
      el.scrollIntoView({ block: "start", behavior: "smooth" });
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 2600);
    };
    go();
    const onHash = () => {
      done.current = "";
      // After the render that shows the view.
      clearTimeout(timer);
      timer = setTimeout(() => go(), 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", onHash);
    };
  }, [ready, view]);
}

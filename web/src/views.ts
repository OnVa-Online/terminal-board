import { useEffect, useRef, useState } from "react";

/** Plan step 9: the page follows the day. Four views, one address each. */
export type View = "planifier" | "faire" | "bilan" | "terminaux";

export const VIEWS: { id: View; label: string }[] = [
  { id: "planifier", label: "Planifier" },
  { id: "faire", label: "Faire" },
  { id: "bilan", label: "Bilan" },
  { id: "terminaux", label: "Terminaux" },
];

/**
 * View named by the address, or null. `#projets` (old link), `#question`, `#manager` (the Manager block,
 * linked from Faire) and `#projet/<name>` (links of the Manager's notification, 8d) open Planifier;
 * `#rappel` (10d, the pill of the sticky band) opens Faire on the validated tasks.
 */
export function viewFromHash(hash: string): View | null {
  const h = hash.toLowerCase();
  if (h === "#planifier" || h === "#projets" || h === "#question" || h === "#manager" || h.startsWith("#projet/")) return "planifier";
  if (h === "#faire" || h === "#rappel") return "faire";
  if (h === "#bilan") return "bilan";
  if (h === "#terminaux") return "terminaux";
  return null;
}

export type Why = "link" | "manual" | "auto";

/** What the automatic choice looks at: the block of the moment (if any), the review hour and the clock. */
export type AutoInput = { block: { project: string; startedAt: string } | null; reviewHour: number; now: Date };

/** The clock is at or past `reviewHour` (local hour, 0-23). */
export const afterReview = (now: Date, reviewHour: number): boolean => now.getHours() * 60 + now.getMinutes() >= reviewHour * 60;

const blockKey = (i: AutoInput): string => (i.block ? `${i.block.project}@${i.block.startedAt}` : "");

/**
 * Step 9d, the automatic choice: Faire while a block runs, else Bilan from `reviewHour`, else Planifier.
 * The text under the tabs says why.
 */
export function autoView(i: AutoInput): { view: View; text: string } {
  if (i.block) return { view: "faire", text: `Faire : un bloc est en cours sur ${i.block.project}` };
  if (afterReview(i.now, i.reviewHour)) return { view: "bilan", text: `Bilan : il est plus de ${i.reviewHour} h et aucun bloc n'est en cours` };
  return { view: "planifier", text: "Planifier : aucun bloc en cours" };
}

/**
 * Does the page change view by itself between two readings? Yes at the start or the end of a block
 * (a new block replacing another counts), and when `reviewHour` passes if that changes the choice.
 * Nothing else moves the view: a click on a tab holds until one of these events.
 */
export function autoChange(prev: AutoInput, next: AutoInput): boolean {
  if (blockKey(prev) !== blockKey(next)) return true;
  const crossed = afterReview(prev.now, prev.reviewHour) !== afterReview(next.now, next.reviewHour);
  return crossed && autoView(prev).view !== autoView(next).view;
}

/** A choice made by hand protects the view from the automatic one for this long (a click answers before the server's event). */
export const MANUAL_GRACE_MS = 10_000;

const WHY_TEXT: Record<Why, string> = { link: "Ouverte par le lien", manual: "Choisie à la main", auto: "" };

/** A form field has the focus: the view must not change under the hands of the user (plan step 9). */
export const typing = () => {
  const el = document.activeElement;
  return !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement);
};

/**
 * Current view, with the reason shown under the tabs. The address follows the view.
 * `auto` is undefined until the first state arrives; the first reading sets the opening view (unless a link or a click
 * already chose one), later readings move it only on the events of `autoChange`, never while a field is being typed in.
 */
export function useView(auto: AutoInput | undefined): { view: View; why: ReturnType<typeof whyLine>; show: (v: View, why?: Why) => void } {
  const first = viewFromHash(location.hash);
  const [state, setState] = useState<{ view: View; why: Why; text: string }>(() =>
    first ? { view: first, why: "link", text: WHY_TEXT.link } : { view: "planifier", why: "auto", text: "" },
  );
  const prev = useRef<AutoInput | null>(null);
  const manualAt = useRef(0);
  useEffect(() => {
    const onHash = () => {
      const v = viewFromHash(location.hash);
      if (v) {
        manualAt.current = Date.now();
        setState({ view: v, why: "link", text: WHY_TEXT.link });
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const apply = (view: View, text: string, onlyIfAuto: boolean) => {
    setState((cur) => {
      if (onlyIfAuto && cur.why !== "auto") return cur;
      if (cur.view !== view) {
        history.replaceState(null, "", `#${view}`);
        window.scrollTo(0, 0);
      }
      return { view, why: "auto", text };
    });
  };
  // Primitive dependencies: `auto` is a new object at every render.
  const key = auto ? `${blockKey(auto)}|${afterReview(auto.now, auto.reviewHour)}|${auto.reviewHour}` : "";
  useEffect(() => {
    if (!auto) return;
    const before = prev.current;
    prev.current = auto;
    const target = autoView(auto);
    if (!before) {
      apply(target.view, target.text, true);
      return;
    }
    if (!autoChange(before, auto) || typing() || Date.now() - manualAt.current < MANUAL_GRACE_MS) return;
    apply(target.view, target.text, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const show = (view: View, why: Why = "manual") => {
    manualAt.current = Date.now();
    setState({ view, why, text: WHY_TEXT[why] });
    history.replaceState(null, "", `#${view}`);
    window.scrollTo(0, 0);
  };
  return { view: state.view, why: whyLine(state.view, state.why, state.text), show };
}

const LABEL = Object.fromEntries(VIEWS.map((v) => [v.id, v.label])) as Record<View, string>;

/**
 * Step 9e: the reason of the view, shown beside the pills on two short lines:
 * « Choix auto · Faire » / « un bloc est en cours sur X ». Null before the first reading.
 */
export function whyLine(view: View, why: Why, text: string): { title: string; detail: string | null } | null {
  if (why !== "auto") return { title: WHY_TEXT[why], detail: why === "manual" ? "jusqu'au prochain changement" : null };
  if (!text) return null;
  const cut = text.indexOf(" : ");
  return { title: `Choix auto · ${LABEL[view]}`, detail: cut >= 0 ? text.slice(cut + 3) : text };
}

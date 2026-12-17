import { useEffect, useRef, useState } from "react";
import type { IntentState } from "../../server/types.ts";

/**
 * Step 6: drift notification on the Mac, from the page (Firefox). `osascript display
 * notification` shows nothing on the user's macOS 15, the browser's notifications do.
 * One per drift episode (block start + run start), never for a drift already on when
 * the page opens. Same text as the ntfy alert. The phone gets ntfy instead.
 * Firefox notifications are silent on macOS, so the page plays a short chime itself
 * (Web Audio, no file). Browsers only let a page play sound after a click on it: the
 * audio is unlocked by the first click (choosing the projet du moment is one).
 * End of a timed block: a different chime (three rising notes) and "<projet> : bloc terminé",
 * once per block, never for a block that ended before the page opened.
 */

let audio: AudioContext | null = null;

function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
  } catch {
    audio = null;
  }
}

/** Drift: two falling notes, about half a second. */
const DRIFT_NOTES = [880, 660];
/** End of a block: three rising notes, about 0.7 s. */
const BLOCK_END_NOTES = [660, 880, 1175];

function chime(notes: number[]) {
  if (!audio || audio.state !== "running") return;
  const t0 = audio.currentTime;
  notes.forEach((f, i) => {
    const osc = audio!.createOscillator();
    const gain = audio!.createGain();
    osc.type = "sine";
    osc.frequency.value = f;
    const start = t0 + i * 0.18;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
    osc.connect(gain).connect(audio!.destination);
    osc.start(start);
    osc.stop(start + 0.4);
  });
}

export type NotifyPermission = NotificationPermission | "unsupported";

const supported = () => typeof window !== "undefined" && "Notification" in window;

/** Desktop only: on Android the page is a PWA and ntfy already rings. */
const desktop = () => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches;

export function useNotifyPermission(): [NotifyPermission, () => void] {
  const [perm, setPerm] = useState<NotifyPermission>(() => (supported() && desktop() ? Notification.permission : "unsupported"));
  const ask = () => {
    if (!supported()) return;
    // Firefox only asks from a user gesture: this runs from a button click.
    void Notification.requestPermission().then(setPerm, () => setPerm(Notification.permission));
  };
  return [perm, ask];
}

/** Browsers only play sound after a click or a key on the page. */
export function useAudioUnlock() {
  useEffect(() => {
    if (!desktop()) return;
    document.addEventListener("pointerdown", unlockAudio);
    document.addEventListener("keydown", unlockAudio);
    return () => {
      document.removeEventListener("pointerdown", unlockAudio);
      document.removeEventListener("keydown", unlockAudio);
    };
  }, []);
}

function notify(body: string, tag: string) {
  if (!supported() || Notification.permission !== "granted") return;
  try {
    const n = new Notification("Terminal Board", { body, tag, icon: "/icon-192.png" });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker.
  }
}

export function useDriftNotice(current: IntentState["current"] | undefined) {
  const seen = useRef<string | null | undefined>(undefined);
  const key = current?.drift ? `${current.startedAt}|${current.drift.since}` : null;
  const project = current?.project ?? null;
  useEffect(() => {
    if (current === undefined) return; // no state yet
    const first = seen.current === undefined;
    const fresh = key !== null && key !== seen.current;
    if (key !== null || first) seen.current = key;
    if (first || !fresh || !project || !desktop()) return;
    chime(DRIFT_NOTES);
    notify(`Dérive : retour à ${project} ?`, "tb-drift");
  }, [key, project, current]);
}

export function useBlockEndNotice(last: IntentState["last"] | undefined) {
  const seen = useRef<string | null | undefined>(undefined);
  const key = last ? `${last.start}|${last.end}` : null;
  const project = last?.timeUp ? last.project : null;
  useEffect(() => {
    if (last === undefined) return; // no state yet
    const first = seen.current === undefined;
    const fresh = key !== null && key !== seen.current;
    if (key !== null || first) seen.current = key;
    if (first || !fresh || !project || !desktop()) return;
    chime(BLOCK_END_NOTES);
    notify(`${project} : bloc terminé`, "tb-block-end");
  }, [key, project, last]);
}

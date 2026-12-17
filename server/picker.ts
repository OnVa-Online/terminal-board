import { execFile } from "node:child_process";

/**
 * « Choisir un dossier… » of the new project form (typing a path is too geeky).
 * A browser never gives the full path of a picked folder, so the server shows macOS's own
 * « choose folder » dialog, on the Mac, and returns the POSIX path. It reads nothing and writes
 * nothing: the path only goes back to the page (the creation checks it again). Loopback requests
 * only (index.ts): from the Pixel, the dialog would open on a Mac nobody is looking at.
 * One dialog at a time; it closes by itself after `PICK_TIMEOUT_MS`.
 */

export const PICK_TIMEOUT_MS = 5 * 60_000;

const SCRIPT = [
  "tell current application to activate",
  'POSIX path of (choose folder with prompt "Dossier du projet (Terminal Board)" default location (path to home folder))',
];

export type PickResult = { ok: true; path: string } | { ok: false; error: "cancelled" | "busy" | "failed"; message: string };

let open = false;

export function pickFolder(run = runOsascript): Promise<PickResult> {
  if (open) return Promise.resolve({ ok: false, error: "busy", message: "Une fenêtre « Choisir un dossier » est déjà ouverte sur le Mac." });
  open = true;
  return run(SCRIPT, PICK_TIMEOUT_MS)
    .then((r): PickResult => {
      const path = r.stdout.replace(/\r?\n$/, "").normalize("NFC");
      if (r.code === 0 && path.startsWith("/")) return { ok: true, path };
      // -128: « Annuler » (or the dialog closed after the timeout).
      if (/-128\b/.test(r.stderr) || r.timedOut) return { ok: false, error: "cancelled", message: "Aucun dossier choisi." };
      return { ok: false, error: "failed", message: "La fenêtre « Choisir un dossier » ne s'est pas ouverte : tape le chemin." };
    })
    .finally(() => {
      open = false;
    });
}

type RunResult = { code: number; stdout: string; stderr: string; timedOut: boolean };

function runOsascript(lines: string[], timeout: number): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile("/usr/bin/osascript", lines.flatMap((l) => ["-e", l]), { timeout, encoding: "utf8" }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
      resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, stdout: stdout ?? "", stderr: stderr ?? "", timedOut: !!e?.killed });
    });
  });
}

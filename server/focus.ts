import { runJxa } from "./collectors/ghostty.ts";

/**
 * "Aller au terminal": the board's only action. Brings the Ghostty terminal
 * to the front with the dictionary's `focus` command (Ghostty.sdef:
 * "Focus a terminal, bringing its window to the front."). Nothing is typed
 * into the terminal. The id is passed as an argument, never interpolated.
 */
const FOCUS_SCRIPT = `
function run(argv) {
  const app = Application("Ghostty");
  const matches = app.terminals.whose({ id: argv[0] })();
  if (matches.length === 0) return "not-found";
  app.activate();
  app.focus(matches[0]);
  return "ok";
}
`;

const ID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

export function isValidTerminalId(id: string): boolean {
  return ID_RE.test(id);
}

export async function focusTerminal(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isValidTerminalId(id)) return { ok: false, error: "invalid-id" };
  try {
    const out = await runJxa(FOCUS_SCRIPT, [id]);
    return out === "ok" ? { ok: true } : { ok: false, error: out || "unknown" };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

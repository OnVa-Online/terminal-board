import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { DoneLine } from "../types.ts";
import type { KanbanFiles } from "./kanban.ts";

/**
 * Step 9c: « Fait aujourd'hui ». Lines `- <today> — fait : <text> (<author>)` at the end of
 * the project journals (`Projects/<X>/Journal <X>.md`, vault format of 13/11), written by
 * the board (8b) and by the agents. Read-only, by the end of the file (new entries go at
 * the end); only today's done lines are kept, in memory.
 */

const TAIL_BYTES = 256 * 1024;

/** Last bytes of a file as text, cut at the first full line. */
function tail(path: string, bytes = TAIL_BYTES): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const n = Math.min(size, bytes);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, size - n);
    const text = buf.toString("utf8");
    return n < size ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

/** One journal line done on `day`, or null. The author is the last `(word)` of the line, when it looks like one (`board`, `claude-code`…). */
export function doneLine(line: string, day: string): { text: string; by: string | null } | null {
  const m = /^- (\d{4}-\d{2}-\d{2}) — fait : (.+?)\s*$/.exec(line.replace(/\r$/, ""));
  if (!m || m[1] !== day) return null;
  const by = /\s\(([a-z][a-z0-9-]{1,30})\)$/.exec(m[2]);
  const text = by ? m[2].slice(0, by.index).trim() : m[2];
  return text ? { text, by: by ? by[1] : null } : null;
}

export function readDoneToday(files: KanbanFiles, day: string): DoneLine[] {
  const out: DoneLine[] = [];
  for (const [project, f] of files) {
    if (!f.journal) continue;
    let text: string;
    try {
      text = tail(f.journal);
    } catch {
      continue;
    }
    for (const l of text.split("\n")) {
      const d = doneLine(l, day);
      if (d) out.push({ project, ...d });
    }
  }
  return out;
}

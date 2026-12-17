import { open, stat } from "node:fs/promises";

/**
 * Reads the last complete lines of a growing JSONL file (Claude transcripts
 * reach 10+ MB, Codex rollouts several MB): only the tail is read, and
 * `cachedByFile` re-parses a file only when its mtime or size changed.
 */
export const TAIL_STEPS = [128 * 1024, 512 * 1024, 2 * 1024 * 1024];

/** Splits a chunk into lines; the first one is dropped unless the chunk starts the file. */
export function chunkLines(chunk: string, fromStart: boolean): string[] {
  const lines = chunk.split("\n");
  if (!fromStart) lines.shift();
  return lines.filter((l) => l.trim().length > 0);
}

async function readChunk(path: string, size: number, bytes: number): Promise<string[]> {
  const start = Math.max(0, size - bytes);
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return chunkLines(buf.toString("utf8"), start === 0);
  } finally {
    await fh.close();
  }
}

/**
 * Parses the tail of `path` with `parse`, widening the window (TAIL_STEPS)
 * while `parse` returns `needMore`. Results are cached per file until it
 * changes. Returns null when the file is missing.
 */
type Parsed<T> = { value: T; needMore?: boolean };
const cache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

export async function cachedByFile<T>(path: string, parse: (lines: string[], whole: boolean) => Parsed<T>): Promise<{ value: T; mtimeMs: number } | null> {
  let st;
  try {
    st = await stat(path);
  } catch {
    cache.delete(path);
    return null;
  }
  const hit = cache.get(path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return { value: hit.value as T, mtimeMs: st.mtimeMs };
  let value!: T;
  for (const bytes of TAIL_STEPS) {
    const whole = bytes >= st.size;
    const res = parse(await readChunk(path, st.size, bytes), whole);
    value = res.value;
    if (!res.needMore || whole) break;
  }
  cache.delete(path);
  cache.set(path, { mtimeMs: st.mtimeMs, size: st.size, value });
  // Bounded: oldest entries (closed sessions) go first.
  while (cache.size > 100) cache.delete(cache.keys().next().value!);
  return { value, mtimeMs: st.mtimeMs };
}

/** JSON.parse that never throws (torn last line, odd records). */
export function parseLine(line: string): Record<string, unknown> | null {
  try {
    const o = JSON.parse(line);
    return o && typeof o === "object" ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Light Markdown cleanup for a one-paragraph excerpt: emphasis, code ticks, headings, bullets. */
export function plain(text: string): string {
  return text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/`+([^`]*)`+/g, "$1");
}

/** Plain text, whitespace collapsed, cut to `max` characters. */
export function excerpt(text: string, max: number): string {
  const flat = plain(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

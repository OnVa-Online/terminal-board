import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import type { Proposal } from "../types.ts";
import { parseProposal, proposalProject, readProposalLines, rev } from "../vaultwrite.ts";

/**
 * Plan step 2 (8a): Manager proposals waiting for the user.
 * - Superviseur/propositions.md: every unchecked box;
 * - the two newest daily briefs (Superviseur/daily/brief-AAAA-MM-JJ.md): boxes under a "Propositions" heading.
 * Older briefs are left out: the Manager repeats a proposal that still holds.
 */
export function readProposals(projects: Set<string>, vault = config.vault): Proposal[] {
  const sup = join(vault, "Superviseur");
  const files: { rel: string; underHeading: boolean }[] = [{ rel: "Superviseur/propositions.md", underHeading: false }];
  try {
    const briefs = readdirSync(join(sup, "daily"))
      .filter((n) => /^brief-\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .sort()
      .slice(-2)
      .reverse();
    for (const n of briefs) files.push({ rel: `Superviseur/daily/${n}`, underHeading: true });
  } catch {
    /* no daily folder */
  }
  const out: Proposal[] = [];
  const seen = new Map<string, Proposal>();
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(join(vault, f.rel), "utf8");
    } catch {
      continue;
    }
    const r = rev(text);
    for (const p of readProposalLines(text, f.underHeading)) {
      // The same proposal in yesterday's and today's brief: show the newest only, tick all copies.
      const key = p.text.normalize("NFC");
      const first = seen.get(key);
      if (first) {
        first.copies.push({ file: f.rel, line: p.line, rev: r });
        continue;
      }
      const named = proposalProject(p.text);
      const day = /(\d{4}-\d{2}-\d{2})/.exec(f.underHeading ? f.rel : (p.heading ?? ""))?.[1] ?? null;
      const item: Proposal = {
        id: `${f.rel}:${p.line}`,
        file: f.rel,
        line: p.line,
        rev: r,
        project: named && projects.has(named) ? named : null,
        text: p.text.normalize("NFC"),
        // Changes are applied to a kanban project only.
        changes: named && projects.has(named) ? parseProposal(p.text.normalize("NFC")) : null,
        day,
        copies: [],
      };
      seen.set(key, item);
      out.push(item);
    }
  }
  return out;
}

/** Re-reads the exact first line of a proposal, to check it before ticking. */
export function proposalFirstLine(vault: string, file: string, line: number): string | null {
  try {
    return readFileSync(join(vault, file), "utf8").split("\n")[line - 1]?.replace(/\r$/, "") ?? null;
  } catch {
    return null;
  }
}

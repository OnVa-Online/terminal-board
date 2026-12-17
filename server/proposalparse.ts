import type { ProposalChanges } from "./types.ts";

/**
 * Plan step 2 (8a): what a Manager proposal asks for, parsed from its text.
 * Pure (no Node imports): the page uses it too, to show what an edited proposal will write.
 */

const nfc = (s: string) => s.normalize("NFC");

/** `[Projet] …` or `**Projet** …` at the start of the text. */
export function proposalProject(text: string): string | null {
  const m = /^\[([^\]]+)\]/.exec(text) ?? /^\*\*([^*]+)\*\*/.exec(text);
  return m ? nfc(m[1].trim()) : null;
}

const clip = (s: string) => s.replace(/\s+/g, " ").trim();
const STEP_DATE = /\s*\((?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\)\s*$/;

/**
 * The few forms the Manager writes (prompts matin.md / soir.md) and the hand-written ones:
 * - backticked assignments: `etape: 3`, `etape_nom: "…"`, `focus: true`, `statut: pause`;
 * - a breakdown: `Étapes : 1 … · 2 … ; en cours : N`;
 * - a step passed: `Étape N → M : <nom>`;
 * - `next_action` … « new » (after « par », after « → », or the only quote);
 * - `deadline` … YYYY-MM-DD (the last date of the clause);
 * - `attente_de` … « new » (not « ajouter »).
 * Anything else: null, and validating only ticks the box.
 */
export function parseChanges(text: string): ProposalChanges | null {
  const etat: Record<string, string> = {};
  let statut: string | null = null;
  const t = text.replace(/^\[[^\]]+\]\s*|^\*\*[^*]+\*\*\s*/, "");

  for (const m of t.matchAll(/`(etape|etapes|etape_nom|focus|statut|next_action|deadline|attente_de)\s*:\s*([^`]+)`/g)) {
    const v = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
    if (m[1] === "statut") statut = v.toLowerCase();
    else etat[m[1]] = v;
  }

  const breakdown = /Étapes(?:\s*\([^)]*\))?\s*:\s*(.+?)\s*;\s*en cours\s*:\s*(\d+)/i.exec(t);
  if (breakdown && !etat.etapes) {
    const steps = breakdown[1].split(/\s+·\s+/).map((s) => /^(\d+)\s+(.+)$/.exec(s.trim()));
    const ok = steps.length >= 2 && steps.every((s, i) => s && Number(s[1]) === i + 1);
    const n = Number(breakdown[2]);
    if (ok && n >= 1 && n <= steps.length) {
      etat.etapes = String(steps.length);
      etat.etape = String(n);
      etat.etape_nom = clip(steps[n - 1]![2].replace(STEP_DATE, ""));
    }
  }

  const passed = /Étape\s+(\d+)\s*→\s*(\d+)\s*:\s*([^(;]+?)\s*(?:\(|;|$)/.exec(t);
  if (passed && !etat.etape) {
    etat.etape = passed[2];
    etat.etape_nom = clip(passed[3]);
  }

  for (const clause of t.split(/\s;\s/)) {
    if (/next_action/.test(clause) && !etat.next_action) {
      const v = /\bpar\s*«\s*([^»]+?)\s*»/.exec(clause) ?? /«[^»]+»\s*→\s*«\s*([^»]+?)\s*»/.exec(clause) ?? (clause.match(/«/g)?.length === 1 ? /«\s*([^»]+?)\s*»/.exec(clause) : null);
      if (v) etat.next_action = clip(v[1]);
    }
    if (/deadline/.test(clause) && !etat.deadline) {
      const days = [...clause.slice(clause.indexOf("deadline")).matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((d) => d[1]);
      if (days.length) etat.deadline = days[days.length - 1];
    }
    if (/attente_de/.test(clause) && !etat.attente_de && !/\bajouter\b/.test(clause)) {
      const quotes = [...clause.matchAll(/«\s*([^»]+?)\s*»/g)];
      if (quotes.length) etat.attente_de = clip(quotes[quotes.length - 1][1]);
    }
  }

  return sanitize(etat, statut);
}

/** Values the board is willing to write; null when nothing is left. */
function sanitize(etat: Record<string, string>, statut: string | null): ProposalChanges | null {
  if (etat.etape && !/^\d{1,2}$/.test(etat.etape)) delete etat.etape;
  if (etat.etapes && !/^\d{1,2}$/.test(etat.etapes)) delete etat.etapes;
  if (etat.etape && etat.etapes && Number(etat.etape) > Number(etat.etapes)) {
    delete etat.etape;
    delete etat.etapes;
  }
  if (etat.focus && etat.focus !== "true" && etat.focus !== "false") delete etat.focus;
  if (etat.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(etat.deadline)) delete etat.deadline;
  if (statut && !["actif", "labo", "attente", "pause", "clos"].includes(statut)) statut = null;
  return Object.keys(etat).length || statut ? { etat, statut } : null;
}

// --- Plan step 10a: one sentence for the user, the fields for the code, on the same line ------------

/**
 * New format written by the Manager (10b): `- [ ] [Projet] <sentence>. <!-- tb: etape=2; etapes=6; etape_nom="Signature" -->`.
 * The HTML comment is invisible in Obsidian and in the board, and stays on the same line, because the board
 * re-reads the exact first line before ticking. When it is there, the board reads it and nothing else;
 * without it, the old parser (`parseChanges`) reads the text.
 */
const TB_COMMENT = /\s*<!--\s*tb:([\s\S]*?)-->\s*$/;

/** Fields a proposal can write, in the order they are shown and written. `statut` is the entry note's. */
export const FIELD_ORDER = ["etape", "etapes", "etape_nom", "next_action", "attente_de", "deadline", "focus", "statut"] as const;
export type FieldKey = (typeof FIELD_ORDER)[number];
export const FIELD_LABEL: Record<FieldKey, string> = {
  etape: "Étape n°",
  etapes: "sur",
  etape_nom: "Nom de l'étape",
  next_action: "Prochaine tâche",
  attente_de: "Attend",
  deadline: "Échéance (AAAA-MM-JJ)",
  focus: "Focus (true ou false)",
  statut: "Statut du projet",
};

function parseTbBody(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  for (;;) {
    while (i < body.length && /[\s;]/.test(body[i])) i++;
    const m = /^([a-z_]+)=/.exec(body.slice(i));
    if (!m) break;
    i += m[0].length;
    let v = "";
    if (body[i] === '"') {
      i++;
      while (i < body.length && body[i] !== '"') {
        if (body[i] === "\\" && i + 1 < body.length) i++;
        v += body[i++];
      }
      i++;
    } else {
      while (i < body.length && body[i] !== ";") v += body[i++];
      v = v.trim();
    }
    out[m[1]] = v;
  }
  return out;
}

/** The sentence without its `<!-- tb: … -->` comment, and the fields of that comment (null: no comment). */
export function splitProposal(text: string): { sentence: string; fields: Record<string, string> | null } {
  const m = TB_COMMENT.exec(text);
  if (!m) return { sentence: text.trim(), fields: null };
  return { sentence: text.slice(0, m.index).trim(), fields: parseTbBody(m[1]) };
}

/** `fields` (flat, `statut` included) as changes, through the same checks as the old parser. */
export function changesFromFields(fields: Record<string, string>): ProposalChanges | null {
  const etat: Record<string, string> = {};
  let statut: string | null = null;
  for (const k of FIELD_ORDER) {
    const v = fields[k]?.trim();
    if (!v) continue;
    if (k === "statut") statut = v.toLowerCase();
    else etat[k] = v;
  }
  return sanitize(etat, statut);
}

/** What validating writes: the comment when there is one (alone), else the old parser. */
export function parseProposal(text: string): ProposalChanges | null {
  const { fields } = splitProposal(text);
  return fields ? changesFromFields(fields) : parseChanges(text);
}

/** Fields of a proposal as the « Modifier » boxes show them, in `FIELD_ORDER` (only those it writes). */
export function fieldsOf(c: ProposalChanges | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!c) return out;
  for (const k of FIELD_ORDER) {
    const v = k === "statut" ? c.statut : c.etat[k];
    if (v) out[k] = v;
  }
  return out;
}

/** `<!-- tb: … -->` for flat fields (empty ones left out); "" when none is left. */
export function buildTb(fields: Record<string, string>): string {
  const parts: string[] = [];
  for (const k of FIELD_ORDER) {
    const v = (fields[k] ?? "").replace(/\s+/g, " ").trim().replace(/-->/g, "- ->");
    if (!v) continue;
    parts.push(/^[\w.-]+$/.test(v) ? `${k}=${v}` : `${k}="${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  }
  return parts.length ? `<!-- tb: ${parts.join("; ")} -->` : "";
}

/** The version the user saves: his sentence plus a comment rebuilt from the boxes. */
export function composeProposal(sentence: string, fields: Record<string, string>): string {
  const tb = buildTb(fields);
  const s = sentence.replace(/\s+/g, " ").trim();
  return tb ? `${s} ${tb}` : s;
}

/**
 * Text shown to the user. New format: the sentence. Old format: the backticked assignments and the
 * trailing « → … » that only carried them are left out (what the board will write is said by « Écrira »).
 */
export function displayText(text: string): string {
  const { sentence, fields } = splitProposal(text);
  if (fields) return sentence;
  let t = sentence;
  const arrow = t.search(/\s→\s+(?=.*`(?:etape|etapes|etape_nom|focus|statut|next_action|deadline|attente_de)\s*:)/);
  if (arrow >= 0) t = t.slice(0, arrow);
  t = t.replace(/\s*`(?:etape|etapes|etape_nom|focus|statut|next_action|deadline|attente_de)\s*:\s*[^`]+`(?:\s*[,;])?/g, "");
  return t.replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/[\s,;:→—-]+$/, "").trim() || sentence;
}

// --- Age and order (10a) ---------------------------------------------------------------------

/** A proposal not ticked after this many days is no longer shown (the Manager redoes it if it still holds). */
export const PROPOSAL_MAX_AGE_DAYS = 7;
/** Proposals shown at once; the others sit behind « + N autres ». */
export const PROPOSALS_SHOWN = 3;

/** Whole calendar days from `day` (YYYY-MM-DD) to `now`, in local time; null without a date. */
export function proposalAge(day: string | null, now: Date): number | null {
  const m = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!m) return null;
  const a = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((b - a) / 86_400_000);
}

/** No date: never expires (nothing says how old it is). */
export const isExpired = (p: { day: string | null }, now: Date) => (proposalAge(p.day, now) ?? 0) > PROPOSAL_MAX_AGE_DAYS;

/**
 * Fresh proposals in this order: projects in Focus, then those that write something, then the newest;
 * the first `PROPOSALS_SHOWN` are `shown`, the rest `more`. `expired`: newest first.
 */
export function rankProposals<T extends { day: string | null; project: string | null; changes: ProposalChanges | null }>(
  list: T[],
  focus: Set<string>,
  now: Date,
): { shown: T[]; more: T[]; expired: T[] } {
  const byDay = (a: T, b: T) => (b.day ?? "").localeCompare(a.day ?? "");
  const fresh = list
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !isExpired(p, now))
    .sort((a, b) => Number(!!b.p.project && focus.has(b.p.project)) - Number(!!a.p.project && focus.has(a.p.project)) || Number(!!b.p.changes) - Number(!!a.p.changes) || byDay(a.p, b.p) || a.i - b.i)
    .map(({ p }) => p);
  return { shown: fresh.slice(0, PROPOSALS_SHOWN), more: fresh.slice(PROPOSALS_SHOWN), expired: list.filter((p) => isExpired(p, now)).sort(byDay) };
}

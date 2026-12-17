import { splitProposal } from "./proposalparse.ts";

/**
 * Plan step 10c (20/11): the brief question in buttons. Pure (no Node imports): the page uses it too,
 * to say what a choice will write before the click.
 *
 * Under `## Question`, after the question, the Manager's script writes 0 or 2 to 3 options, one line each:
 *   `- **A. Découper** : <one sentence> <!-- tb: effet=tache_modifier; projet="Maison Orée"; tache="…"; texte="…" -->`
 * The comment is invisible in Obsidian and in the board. `effet`:
 * - `aucun`: the choice is only recorded (answer file);
 * - `tache_modifier`: the task whose exact text is `tache` becomes `texte`;
 * - `tache_attente`: that task goes `#attente (texte)`;
 * - `tache_ajouter`: `texte` is added at the top of the tasks.
 * The Manager does not know line numbers: the task is found by its exact text in the project's entry note.
 */

export const OPTION_EFFECTS = ["aucun", "tache_modifier", "tache_attente", "tache_ajouter"] as const;
export type OptionEffect = (typeof OPTION_EFFECTS)[number];

export type BriefOption = {
  /** « A », « B »… */
  letter: string;
  /** Short label (5 words at most, the Manager's rule). */
  label: string;
  /** One sentence for the user, may be empty. */
  detail: string;
  effect: OptionEffect;
  project: string;
  /** Exact text of the task it acts on (modifier, attente). */
  task: string;
  /** New text (modifier, ajouter) or reason (attente). */
  text: string;
};

const OPTION_LINE = /^- \*\*([A-D])\.\s+(.+?)\*\*\s*(?::\s*)?(.*)$/;

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

/** One option line, null when the line is not one. Without a comment (or an unknown `effet`): no effect. */
export function parseOptionLine(line: string): BriefOption | null {
  const m = OPTION_LINE.exec(line.replace(/\r$/, ""));
  if (!m) return null;
  const { sentence, fields } = splitProposal(m[3]);
  const f = fields ?? {};
  const effect = (OPTION_EFFECTS as readonly string[]).includes(f.effet ?? "") ? (f.effet as OptionEffect) : "aucun";
  return { letter: m[1], label: norm(m[2]), detail: norm(sentence), effect, project: norm(f.projet ?? ""), task: norm(f.tache ?? ""), text: norm(f.texte ?? "") };
}

/**
 * The `## Question` section of a brief: the question alone (what the answer file quotes) and its options.
 * null when there is no section or no question. Options count only from 2 on (the Manager's rule: 0 or 2 to 3),
 * with distinct letters; otherwise the lines stay in the question as plain text.
 */
export function briefSection(text: string): { question: string; options: BriefOption[] } | null {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const at = lines.findIndex((l) => /^##\s+Question\s*$/i.test(l));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++;
  const body = lines.slice(at + 1, end);
  const options: BriefOption[] = [];
  const rest: string[] = [];
  for (const l of body) {
    const o = parseOptionLine(l);
    if (o) options.push(o);
    else rest.push(l);
  }
  const letters = new Set(options.map((o) => o.letter));
  const keep = options.length >= 2 && letters.size === options.length;
  const question = (keep ? rest : body).join("\n").trim();
  if (!question) return null;
  return { question, options: keep ? options : [] };
}

type TaskLike = { text: string; waiting: string | null; multiline: boolean };
type CardLike<T extends TaskLike> = { name: string; tasks: T[] | null };

export type OptionPlan<T extends TaskLike> =
  | { ok: true; effect: OptionEffect; project: string | null; task: T | null; to: string; writes: string }
  | { ok: false; message: string };

const q = (s: string, max = 80) => `« ${s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s} »`;

/**
 * What a choice writes, checked against the board's cards (page) or the entry note read again (server).
 * `writes` is the « Écrira » line. A task not found refuses the effect: the free answer stays possible.
 */
export function planOption<T extends TaskLike>(o: BriefOption, cards: CardLike<T>[]): OptionPlan<T> {
  if (o.effect === "aucun") return { ok: true, effect: o.effect, project: null, task: null, to: "", writes: "rien, noté pour le Manager" };
  const card = cards.find((c) => norm(c.name) === o.project);
  if (!o.project || !card) return { ok: false, message: `projet ${o.project ? q(o.project) : "absent"} inconnu du board, rien ne peut être appliqué` };
  if (!card.tasks) return { ok: false, message: `${o.project} n'a pas de section « Tâches », rien ne peut être appliqué` };
  if (o.effect === "tache_ajouter") {
    if (!o.text) return { ok: false, message: "pas de tâche à ajouter" };
    if (card.tasks.some((t) => norm(t.text) === o.text)) return { ok: false, message: `la tâche ${q(o.text)} existe déjà dans ${o.project}` };
    return { ok: true, effect: o.effect, project: o.project, task: null, to: o.text, writes: `ajoute ${q(o.text)} en tête des tâches de ${o.project}` };
  }
  const found = card.tasks.filter((t) => norm(t.text) === o.task);
  if (!o.task || !found.length) return { ok: false, message: `tâche ${o.task ? q(o.task) : "non nommée"} introuvable dans ${o.project}` };
  if (found.length > 1) return { ok: false, message: `plusieurs tâches ${q(o.task)} dans ${o.project}` };
  const t = found[0];
  if (t.multiline) return { ok: false, message: `la tâche ${q(o.task)} tient sur plusieurs lignes : à modifier dans Obsidian` };
  if (o.effect === "tache_modifier") {
    if (!o.text) return { ok: false, message: "pas de nouveau texte pour la tâche" };
    if (o.text === norm(t.text)) return { ok: false, message: "la tâche est déjà écrite ainsi" };
    return { ok: true, effect: o.effect, project: o.project, task: t, to: o.text, writes: `la tâche ${q(t.text, 60)} de ${o.project} devient ${q(o.text)}` };
  }
  const why = o.text.replace(/[()]/g, "");
  return { ok: true, effect: o.effect, project: o.project, task: t, to: why, writes: `la tâche ${q(t.text, 60)} de ${o.project} passe en attente${why ? ` (${why})` : ""}` };
}

/** The answer written for a choice (Superviseur/reponses/<day>.md), read by the Manager. */
export function choiceAnswer(o: BriefOption, writes: string): string {
  return `Choix : ${o.letter}, ${o.label}${o.effect === "aucun" ? "" : `\nAppliqué par le board : ${writes}.`}`;
}

/** An answer that is a choice: the buttons are not offered again (one effect per question). */
export const isChoice = (answer: string) => /^Choix : [A-D],/.test(answer);

import { briefSection } from "./briefoptions.ts";

/**
 * Plan step 2 (8c, 13/11): create a project and answer the brief question from the board.
 * Pure (no Node imports): the page uses the name check and the slug too, to say before the click
 * what will be created or why it is refused.
 */

const nfc = (s: string) => s.normalize("NFC");

export const NATURES = ["client", "perso"] as const;
export type Nature = (typeof NATURES)[number];
/** Statut of a new project (`clos` makes no sense at creation). */
export const NEW_STATUTS = ["actif", "labo", "attente", "pause"] as const;
export type NewStatut = (typeof NEW_STATUTS)[number];

export const NAME_MAX = 60;

/** State note slug, like the Manager's: `Prêt à Partir` → `pret-a-partir`. */
export function etatSlug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** What already exists in the vault, for the collision checks (all compared case-insensitively). */
export type Existing = {
  /** Folder names under Projects/. */
  folders: string[];
  /** Slugs of Superviseur/projets/etat-<slug>.md. */
  etatSlugs: string[];
  /** Base names (without .md) of every note of the vault: Obsidian resolves [[X]] by file name. */
  noteNames?: string[];
};

export type NameCheck = { ok: true; name: string; slug: string } | { ok: false; message: string };

const RESERVED = new Set(["claude", "agents", "changelog", "readme", "memory", "inbox", "projects", "stack", "superviseur"]);

/**
 * A project name the board may create: one folder `Projects/<name>/`, notes `<name>.md` and
 * `Journal <name>.md`, a state note `etat-<slug>.md`. APFS is case-insensitive: "terminal board"
 * would land in the existing "Terminal Board" folder, hence the lower-case comparisons.
 */
export function checkProjectName(raw: string, existing: Existing): NameCheck {
  const name = nfc(raw).replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, message: "Nom vide." };
  if (name.length > NAME_MAX) return { ok: false, message: `Nom trop long (${NAME_MAX} caractères au plus).` };
  if (/^[._-]/.test(name)) return { ok: false, message: "Le nom ne peut pas commencer par « . », « _ » ou « - »." };
  if (/[/\\:#|^[\]*?"<>{}`]/.test(name) || /[\u0000-\u001f\u007f]/.test(name))
    return { ok: false, message: "Caractères refusés : / \\ : # | ^ [ ] * ? \" < > { } ` (chemins et liens Obsidian)." };
  if (/\.md$/i.test(name) || name.endsWith(".")) return { ok: false, message: "Le nom ne peut pas finir par « . » ni par « .md »." };
  if (/^journal\s/i.test(name)) return { ok: false, message: "« Journal … » est le nom des journaux de projet." };
  const lower = name.toLowerCase();
  if (RESERVED.has(lower)) return { ok: false, message: "Nom réservé du vault." };
  const slug = etatSlug(name);
  if (!slug) return { ok: false, message: "Il faut au moins une lettre ou un chiffre." };
  const same = (list: string[] | undefined, v: string) => (list ?? []).some((x) => nfc(x).toLowerCase() === v);
  if (same(existing.folders, lower)) return { ok: false, message: "Ce projet existe déjà (dossier Projects/ du même nom, majuscules comprises)." };
  if (same(existing.etatSlugs, slug)) return { ok: false, message: `Une note d'état etat-${slug}.md existe déjà chez le Manager.` };
  if (same(existing.noteNames, lower) || same(existing.noteNames, `journal ${lower}`))
    return { ok: false, message: "Une note du vault porte déjà ce nom : les liens [[…]] deviendraient ambigus." };
  return { ok: true, name, slug };
}

/** `2026-11-13` → `13/11/2026`. */
export const frDay = (day: string) => day.split("-").reverse().join("/");

/** One line, no Markdown heading or list marker at the start (it goes into a sentence of the note). */
export function cleanLine(s: string, max: number): string {
  const t = nfc(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s{2,}/g, " ").trim().replace(/^[#>\-*+\s]+/, "");
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

export type NewProject = { name: string; slug: string; nature: Nature; statut: NewStatut; about: string; task: string; day: string; folder?: string };

export const FOLDER_MAX = 400;

export type FolderCheck = { ok: true; abs: string; shown: string } | { ok: false; message: string };

/**
 * Optional folder linked at creation (17/12): typed or pasted, absolute or `~/…`. The entry note cites it
 * under « Chemins », and the folder resolver (collectors/projects.ts) maps it, and every subfolder, to the project.
 * Pure: the server also checks that the folder exists and is not cited by another project. `null` when empty.
 * Never a container folder (~/Sites, My Drive/WORK/CLIENTS): the resolver would not use it.
 */
export function checkFolder(raw: string, home: string): FolderCheck | null {
  let t = nfc(raw).trim().replace(/^(['"])(.*)\1$/, "$2").replace(/\\ /g, " ").trim();
  if (!t) return null;
  if (t.length > FOLDER_MAX) return { ok: false, message: "Chemin trop long." };
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029`]/.test(t)) return { ok: false, message: "Caractère refusé dans le chemin (retour à la ligne ou accent grave)." };
  if (t === "~" || t.startsWith("~/")) t = home + t.slice(1);
  if (!t.startsWith("/")) return { ok: false, message: "Chemin complet attendu : /Users/… ou ~/…" };
  const parts = t.split("/").filter(Boolean);
  if (parts.some((x) => x === "." || x === "..")) return { ok: false, message: "Chemin sans « . » ni « .. »." };
  const abs = "/" + parts.join("/");
  if (!abs.startsWith(home + "/")) return { ok: false, message: "Le dossier doit être dans ton dossier personnel (~/…)." };
  const rel = abs.slice(home.length + 1).split("/");
  const drive = rel.indexOf("My Drive");
  const deep = drive >= 0 ? rel.length - drive - 1 >= 3 : rel.length >= 2;
  if (!deep) return { ok: false, message: "Dossier trop général (comme ~/Sites ou WORK/CLIENTS) : choisis le dossier du projet." };
  return { ok: true, abs, shown: "~" + abs.slice(home.length) };
}

export const entryRel = (p: { name: string }) => `Projects/${p.name}/${p.name}.md`;
export const journalRel = (p: { name: string }) => `Projects/${p.name}/Journal ${p.name}.md`;
export const etatRel = (p: { slug: string }) => `Superviseur/projets/etat-${p.slug}.md`;

/** The CLAUDE.md list is written by an agent in a session (or by the user), never by the board: a task says so. */
export const LIST_TASK = "Ajouter la ligne du projet à la liste du `CLAUDE.md` du vault (agent en session ou l'utilisateur : le board n'y écrit pas)";

/** Entry note, format of 13/11: frontmatter with statut, what it is, paths, short dated state, Tâches, Liens. */
export function entryNoteText(p: NewProject): string {
  const tasks = [p.task ? `- [ ] ${p.task}` : null, `- [ ] ${LIST_TASK}`].filter(Boolean);
  return [
    "---",
    `date: ${p.day}`,
    `project: ${p.name}`,
    `statut: ${p.statut}`,
    "source: terminal-board",
    "tags: []",
    "---",
    "",
    `# ${p.name}`,
    "",
    p.about || "Ce qu'est le projet : à compléter.",
    "",
    "## Chemins",
    "",
    p.folder ? `- Dossier : \`${p.folder}\` (relié depuis le board : les terminaux ouverts dans ce dossier vont à ce projet)` : "À compléter (dossier de code, Drive).",
    "",
    `## État au ${frDay(p.day)}`,
    "",
    `- Projet créé par l'utilisateur depuis le board (Terminal Board), nature ${p.nature}. Note d'état du Manager : \`${etatRel(p)}\`.`,
    "",
    "## Tâches",
    "",
    ...tasks,
    "",
    "## Liens",
    "",
    `- Journal : [[Journal ${p.name}]].`,
    "",
  ].join("\n");
}

export function journalNoteText(p: NewProject): string {
  return [
    "---",
    `date: ${p.day}`,
    `project: ${p.name}`,
    "source: terminal-board",
    "tags: [journal]",
    "---",
    "",
    `# Journal ${p.name}`,
    "",
    `Historique du projet [[${p.name}]] : entrées datées ajoutées à la fin, dans l'ordre chronologique, jamais réécrites (format du 13/11).`,
    "",
    `### ${p.day} — projet créé depuis le board (terminal-board)`,
    "",
    `Note d'entrée, journal et note d'état du Manager créés par l'utilisateur depuis le board ; statut \`${p.statut}\`, nature ${p.nature}${p.folder ? ` ; dossier relié \`${p.folder}\`` : ""}.`,
    "",
  ].join("\n");
}

/** State note, from Superviseur/modeles/modele-etat-projet.md. `last_touched` is left to the Manager. */
export function etatNoteText(p: NewProject): string {
  const q = (s: string) => `"${s.replace(/\\/g, "/").replace(/"/g, "'")}"`;
  return [
    "---",
    `date: ${p.day}`,
    `project: ${p.name}`,
    "source: terminal-board",
    "tags: [etat-projet]",
    "type: etat-projet",
    `nature: ${p.nature}`,
    "etape:",
    "etapes:",
    'etape_nom: ""',
    "focus: false",
    `next_action: ${q(p.task)}`,
    "deadline:",
    "last_touched:",
    'derniere_preuve: ""',
    "revue_tous_les: 7",
    'attente_de: ""',
    "---",
    "",
    `# État — ${p.name}`,
    "",
    `Note gérée par le Manager. La note d'entrée [[${p.name}]] fait foi pour tout le reste. Créée par l'utilisateur depuis le board le ${frDay(p.day)} ; \`nature\` fixée à la création.`,
    "",
    "## Historique des preuves",
    "",
    "<!-- Une ligne par preuve retenue : date, fichier ou commit. -->",
    "",
  ].join("\n");
}

/** CHANGELOG.md block, in the format of the agents' entries (vault-lint looks for each created file name). */
export function changelogBlock(p: NewProject): string[] {
  return [
    "",
    `## ${p.day} — terminal-board`,
    `- Action : create — ${entryRel(p)}, ${journalRel(p)}`,
    `- Raison : projet créé par l'utilisateur depuis le board (8c du plan [[261113_plan-board-vault-manager]]) ; note d'état \`${etatRel(p)}\` ; ligne de la liste du \`CLAUDE.md\` à ajouter par un agent`,
  ];
}

// --- Brief question (8c) -----------------------------------------------------

/** The question of the `## Question` section of a brief, trimmed, without its option lines (10c); null when absent or empty. */
export function briefQuestion(text: string): string | null {
  return briefSection(text)?.question ?? null;
}

export const ANSWER_MAX = 3000;

/** the user's answer, as Markdown paragraphs: no heading (it would cut the file into sections), no frontmatter fence. */
export function cleanAnswer(s: string): string {
  return nfc(s)
    .replace(/\r\n?/g, "\n")
    // Control characters (but line breaks and tabs) and U+2028/2029 out.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, "").replace(/^(\s*)(#|---)/, "$1\\$2"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, ANSWER_MAX);
}

export const answerRel = (day: string) => `Superviseur/reponses/${day}.md`;

export const answerHeading = (hhmm: string) => `## Réponse de ${hhmm} (board)`;

/** New answer file: frontmatter, the question as read in the brief (quoted), then the first answer. */
export function answerFileText(day: string, briefFile: string, question: string, hhmm: string, answer: string): string {
  return [
    "---",
    `date: ${day}`,
    "project: Manager agent",
    "source: terminal-board",
    "tags: [superviseur, reponse-brief]",
    "type: reponse-brief",
    `brief: "${briefFile}"`,
    "---",
    "",
    `# Réponse au brief du ${frDay(day)}`,
    "",
    "Écrite par l'utilisateur depuis le board (Terminal Board). Une réponse suivante est ajoutée à la fin, jamais à la place.",
    "",
    "## Question",
    "",
    ...question.split("\n").map((l) => (l ? `> ${l}` : ">")),
    "",
    answerHeading(hhmm),
    "",
    answer,
    "",
  ].join("\n");
}

/** A further answer, appended at the end of the file. */
export function answerAppend(text: string, hhmm: string, answer: string): string {
  return (text.endsWith("\n") ? text : text + "\n") + ["", answerHeading(hhmm), "", answer, ""].join("\n");
}

/** Answers already in a file: time and text of each `## Réponse de HH:MM` section. */
export function readAnswers(text: string): { at: string; text: string }[] {
  const out: { at: string; text: string }[] = [];
  const parts = text.split(/^## Réponse de (\d{2}:\d{2})[^\n]*$/m);
  for (let i = 1; i + 1 < parts.length; i += 2) out.push({ at: parts[i], text: parts[i + 1].trim() });
  return out;
}

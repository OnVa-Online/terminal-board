import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 10c: the brief question in buttons. A throwaway vault that is its own git repo.
const vault = mkdtempSync(join(tmpdir(), "tb-vault10c-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data10c-"));

const { briefSection, parseOptionLine, planOption, choiceAnswer, isChoice } = await import("./briefoptions.ts");
const { readBriefQuestion } = await import("./collectors/brief.ts");
const { Board } = await import("./state.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const lastFiles = () => git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n").sort();
const commits = () => Number(git("rev-list", "--count", "HEAD"));

const ENTRY = "Projects/Maison Orée/Maison Orée.md";
const entryText = [
  "---",
  "date: 2026-10-01",
  "project: Maison Orée",
  "statut: actif",
  "source: manuel",
  "tags: []",
  "---",
  "",
  "# Maison Orée",
  "",
  "## Tâches",
  "",
  "- [ ] Relancer Paul sur la quotation (OVO-2026-011)",
  "- [ ] Refaire la page « Prices » du site",
  "",
  "## Liens",
  "",
].join("\n");

const briefText = (options: string[]) =>
  [
    "---",
    "date: 2026-11-21",
    "---",
    "",
    "☀️ Samedi",
    "",
    "## Question",
    "",
    "La relance de Paul est reportée pour la 3e fois.",
    "Que fait-on de cette tâche ?",
    "",
    ...options,
    "",
    "## 💪 Coach",
    "",
    "- séance A",
    "",
  ].join("\n");

const OPTIONS = [
  '- **A. Découper** : Écrire d\'abord le message, l\'envoyer ensuite. <!-- tb: effet=tache_modifier; projet="Maison Orée"; tache="Relancer Paul sur la quotation (OVO-2026-011)"; texte="Écrire le message de relance à Paul" -->',
  '- **B. Attendre lundi** : Paul est absent jusqu\'à lundi. <!-- tb: effet=tache_attente; projet="Maison Orée"; tache="Relancer Paul sur la quotation (OVO-2026-011)"; texte="Paul absent jusqu\'au 23/11" -->',
  "- **C. Abandonner** : Tu me le dis, je n'y touche plus. <!-- tb: effet=aucun -->",
];

put(ENTRY, entryText);
put("Projects/Maison Orée/Journal Maison Orée.md", "---\ndate: 2026-10-01\nproject: Maison Orée\nsource: manuel\ntags: []\n---\n\n# Journal\n");
put("Superviseur/daily/brief-2026-11-21.md", briefText(OPTIONS));
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

const newBoard = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);

test("parseOptionLine: label, sentence, fields; no comment means no effect", () => {
  const a = parseOptionLine(OPTIONS[0])!;
  assert.equal(a.letter, "A");
  assert.equal(a.label, "Découper");
  assert.equal(a.detail, "Écrire d'abord le message, l'envoyer ensuite.");
  assert.equal(a.effect, "tache_modifier");
  assert.equal(a.project, "Maison Orée");
  assert.equal(a.task, "Relancer Paul sur la quotation (OVO-2026-011)");
  assert.equal(a.text, "Écrire le message de relance à Paul");
  const plain = parseOptionLine("- **B. Déléguer** : à Paul.")!;
  assert.equal(plain.effect, "aucun");
  assert.equal(plain.detail, "à Paul.");
  assert.equal(parseOptionLine("- **Note** : rien")?.letter, undefined);
  assert.equal(parseOptionLine("- simple puce"), null);
  assert.equal(parseOptionLine('- **A. X** <!-- tb: effet=supprimer -->')!.effect, "aucun", "unknown effect: none");
});

test("briefSection: the question alone, options apart; a single option line stays in the question", () => {
  const s = briefSection(briefText(OPTIONS))!;
  assert.equal(s.question, "La relance de Paul est reportée pour la 3e fois.\nQue fait-on de cette tâche ?");
  assert.deepEqual(s.options.map((o) => o.letter), ["A", "B", "C"]);
  const one = briefSection(briefText([OPTIONS[0]]))!;
  assert.equal(one.options.length, 0);
  assert.match(one.question, /\*\*A\. Découper\*\*/);
  assert.equal(briefSection(briefText([OPTIONS[0], OPTIONS[0]]))!.options.length, 0, "same letter twice: not options");
  assert.equal(briefSection("# B\n\n## Question\n\n" + OPTIONS[0] + "\n" + OPTIONS[1] + "\n"), null, "options without a question: no question");
});

test("planOption: found, not found, ambiguous, multiline, no section, add, none", () => {
  const tasks = [
    { text: "Relancer Paul sur la quotation (OVO-2026-011)", waiting: null, multiline: false },
    { text: "Refaire la page « Prices » du site", waiting: null, multiline: false },
  ];
  const cards = [{ name: "Maison Orée", tasks }];
  const [a, b, c] = briefSection(briefText(OPTIONS))!.options;
  const pa = planOption(a, cards);
  assert.equal(pa.ok, true);
  assert.match(pa.ok ? pa.writes : "", /devient « Écrire le message de relance à Paul »/);
  const pb = planOption(b, cards);
  assert.match(pb.ok ? pb.writes : "", /passe en attente \(Paul absent jusqu'au 23\/11\)/);
  assert.deepEqual(planOption(c, cards), { ok: true, effect: "aucun", project: null, task: null, to: "", writes: "rien, noté pour le Manager" });

  const gone = planOption({ ...a, task: "Tâche qui n'existe plus" }, cards);
  assert.equal(gone.ok, false);
  assert.match(gone.ok ? "" : gone.message, /introuvable dans Maison Orée/);
  assert.equal(planOption(a, [{ name: "Maison Orée", tasks: [...tasks, tasks[0]] }]).ok, false, "two tasks with that text");
  assert.equal(planOption(a, [{ name: "Maison Orée", tasks: [{ ...tasks[0], multiline: true }] }]).ok, false);
  assert.equal(planOption(a, [{ name: "Maison Orée", tasks: null }]).ok, false, "no ## Tâches");
  assert.equal(planOption({ ...a, project: "Inconnu" }, cards).ok, false);
  assert.equal(planOption({ ...a, text: a.task }, cards).ok, false, "nothing to change");
  const add = planOption({ ...a, effect: "tache_ajouter", task: "", text: "Appeler Paul" }, cards);
  assert.match(add.ok ? add.writes : "", /ajoute « Appeler Paul » en tête des tâches de Maison Orée/);
  assert.equal(planOption({ ...a, effect: "tache_ajouter", task: "", text: tasks[1].text }, cards).ok, false, "already there");
  assert.equal(isChoice(choiceAnswer(c, "x")), true);
  assert.equal(choiceAnswer(c, "rien"), "Choix : C, Abandonner");
});

test("answerBrief with a choice: answer and task in one commit; a second choice is refused", async () => {
  const board = newBoard();
  const b = readBriefQuestion(vault)!;
  assert.equal(b.options.length, 3);
  const before = commits();
  const r = await board.answerBrief(b.day, b.rev, { choice: "A" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(commits(), before + 1, "one write, one commit");
  assert.deepEqual(lastFiles(), ["Projects/Maison Orée/Maison Orée.md", "Superviseur/journal-board.md", "Superviseur/reponses/2026-11-21.md"]);
  assert.match(read(ENTRY), /\n- \[ \] Écrire le message de relance à Paul\n- \[ \] Refaire la page/);
  const ans = read("Superviseur/reponses/2026-11-21.md");
  assert.match(ans, /\n> La relance de Paul est reportée pour la 3e fois\.\n> Que fait-on de cette tâche \?\n\n## Réponse de/, "the question alone is quoted");
  assert.doesNotMatch(ans, /Découper\*\*/);
  assert.match(ans, /\nChoix : A, Découper\nAppliqué par le board : la tâche « Relancer Paul sur la quotation \(OVO-2026-011\) » de Maison Orée devient « Écrire le message de relance à Paul »\.\n$/);
  assert.match(read("Superviseur/journal-board.md"), /choix A « Découper » à la question du brief du 21\/11 → Maison Orée : tâche modifiée « Écrire le message de relance à Paul »/);
  assert.equal(git("status", "--porcelain"), "", "everything committed, the brief untouched");

  const b2 = readBriefQuestion(vault)!;
  const again = await board.answerBrief(b2.day, b2.rev, { choice: "C" });
  assert.equal(again.ok, false);
  assert.match((again as { message: string }).message, /Déjà choisi/);
  const free = await board.answerBrief(b2.day, b2.rev, { text: "Et je l'envoie lundi." });
  assert.equal(free.ok, true, "the free answer stays possible");
});

test("answerBrief with a choice: task not found or brief changed writes nothing; no effect writes the answer only", async () => {
  // Fresh day: the old answer file belongs to the 21st.
  put(ENTRY, entryText);
  put("Superviseur/daily/brief-2026-11-22.md", briefText(OPTIONS).replace("2026-11-21", "2026-11-22"));
  git("add", "Projects", "Superviseur");
  git("commit", "-q", "-m", "day 22");
  const board = newBoard();
  let b = readBriefQuestion(vault)!;
  assert.equal(b.day, "2026-11-22");

  // The task was done meanwhile (Obsidian): B finds nothing, nothing is written.
  put(ENTRY, entryText.replace("- [ ] Relancer Paul sur la quotation (OVO-2026-011)\n", ""));
  git("commit", "-q", "-am", "task gone");
  const before = commits();
  const gone = await board.answerBrief(b.day, b.rev, { choice: "B" });
  assert.equal(gone.ok, false);
  assert.equal((gone as { status: number }).status, 409);
  assert.match((gone as { message: string }).message, /introuvable/);
  assert.equal(commits(), before);
  assert.equal(git("status", "--porcelain"), "");

  // The brief changed since it was read: refused.
  put("Superviseur/daily/brief-2026-11-22.md", read("Superviseur/daily/brief-2026-11-22.md") + "\nAjout.\n");
  const stale = await board.answerBrief(b.day, b.rev, { choice: "C" });
  assert.equal(stale.ok, false);
  assert.equal((stale as { status: number }).status, 409);
  git("commit", "-q", "-am", "brief edited");

  // C has no effect: only the answer file.
  b = readBriefQuestion(vault)!;
  const none = await board.answerBrief(b.day, b.rev, { choice: "C" });
  assert.equal(none.ok, true, JSON.stringify(none));
  assert.deepEqual(lastFiles(), ["Superviseur/journal-board.md", "Superviseur/reponses/2026-11-22.md"]);
  assert.match(read("Superviseur/reponses/2026-11-22.md"), /\nChoix : C, Abandonner\n$/);
  assert.equal((await board.answerBrief(b.day, readBriefQuestion(vault)!.rev, { choice: "Z" })).ok, false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 2 (8c): create a project, answer the brief question. A throwaway vault that is its own git repo.
const vault = mkdtempSync(join(tmpdir(), "tb-vault8c-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data8c-"));

const { checkProjectName, etatSlug, briefQuestion, cleanAnswer, readAnswers } = await import("./projectcreate.ts");
const { VaultWriter } = await import("./vaultwrite.ts");
const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { readBriefQuestion } = await import("./collectors/brief.ts");
const { Board } = await import("./state.ts");
const { localDay } = await import("./collectors/history.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const lastFiles = () => git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n").sort();
const commits = () => Number(git("rev-list", "--count", "HEAD"));
const today = localDay();

put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Agence**\n- `Mairie de Val-Fleuri/` — [[Mairie de Val-Fleuri]] : client.\n\n## Conventions\n");
put("CHANGELOG.md", "# CHANGELOG\n\n## 2026-11-12 — claude-code\n- Action : create — Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md\n- Raison : test\n");
put("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md", "---\ndate: 2026-10-01\nproject: Mairie de Val-Fleuri\nstatut: actif\nsource: manuel\ntags: []\n---\n\n# Mairie\n");
put("Projects/Terminal Board/Terminal Board.md", "---\ndate: 2026-11-04\nproject: Terminal Board\nstatut: actif\nsource: manuel\ntags: []\n---\n\n# Terminal Board\n");
put("Superviseur/projets/etat-revue-lisiere.md", "---\ndate: 2026-10-22\nproject: Revue Lisière\ntype: etat-projet\nnature: perso\nfocus: false\n---\n\n# État\n");
put("Memory/Decisions/261113_plan-board-vault-manager.md", "---\ndate: 2026-11-13\nproject:\nsource: claude-code\ntags: []\n---\n\n# Plan\n");
put("Stack/Ghostty.md", "---\ndate: 2026-11-04\nproject:\nsource: claude-code\ntags: []\n---\n\n# Ghostty\n");
put(
  "Superviseur/daily/brief-2026-11-12.md",
  "---\ndate: 2026-11-12\n---\n\n☀️ Jeudi\n\n## Question\n\nAncienne question ?\n",
);
put(
  "Superviseur/daily/brief-2026-11-13.md",
  "---\ndate: 2026-11-13\n---\n\n☀️ Vendredi\n\n## Pourquoi ces priorités\n\n- a\n\n## Question\n\nAffiche Noël : A0 seul aujourd'hui, ou un jour de plus ?\n\n## 💪 Coach\n\n- séance A\n",
);
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "CHANGELOG.md", "Projects", "Superviseur", "Memory", "Stack");
git("commit", "-q", "-m", "init");

const newBoard = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);

test("etatSlug: like the Manager's state notes", () => {
  assert.equal(etatSlug("Prêt à Partir"), "pret-a-partir");
  assert.equal(etatSlug("Mairie de Val-Fleuri"), "mairie-de-val-fleuri");
  assert.equal(etatSlug("Démos studio"), "demos-studio");
});

test("checkProjectName: refusals (case-insensitive collisions, characters, reserved names)", () => {
  const ex = { folders: ["Terminal Board"], etatSlugs: ["revue-lisiere"], noteNames: ["Ghostty", "Journal Maison Orée"] };
  const bad = (n: string) => assert.equal(checkProjectName(n, ex).ok, false, n);
  bad("");
  bad("terminal board"); // same folder on APFS
  bad("TERMINAL BOARD");
  bad("Revue-Lisiere"); // etat-revue-lisiere.md exists
  bad("ghostty"); // a note of the vault: [[Ghostty]] would be ambiguous
  bad("Maison Orée"); // its journal name exists
  bad(".cache");
  bad("_archive");
  bad("a/b");
  bad("a:b");
  bad("Projet #2");
  bad("x|y");
  bad("[[x]]");
  bad("CLAUDE");
  bad("Changelog");
  bad("Journal X");
  bad("note.md");
  bad("x".repeat(61));
  bad("—");
  const ok = checkProjectName("  Boulangerie   Durand ", ex);
  assert.deepEqual(ok, { ok: true, name: "Boulangerie Durand", slug: "boulangerie-durand" });
  assert.equal(checkProjectName("Café Lumière", ex).ok, true);
});

test("briefQuestion and cleanAnswer", () => {
  assert.equal(briefQuestion("# B\n\n## Question\n\nQ1 ?\nsuite\n\n## Coach\n- x\n"), "Q1 ?\nsuite");
  assert.equal(briefQuestion("# B\n\n## Question\n\n\n## Coach\n"), null);
  assert.equal(briefQuestion("# B\n"), null);
  assert.equal(cleanAnswer("  ## titre\r\n---\nok\n\n\n\nfin  "), "\\## titre\n\\---\nok\n\nfin");
  assert.deepEqual(readAnswers("x\n## Réponse de 09:12 (board)\n\nA\n\n## Réponse de 10:00 (board)\n\nB\n"), [
    { at: "09:12", text: "A" },
    { at: "10:00", text: "B" },
  ]);
});

test("readBriefQuestion: the newest brief only", () => {
  const b = readBriefQuestion(vault)!;
  assert.equal(b.day, "2026-11-13");
  assert.equal(b.file, "Superviseur/daily/brief-2026-11-13.md");
  assert.match(b.question, /^Affiche Noël/);
  assert.deepEqual(b.answers, []);
});

test("createProject: entry note, journal, state note and CHANGELOG in one [board] commit", async () => {
  const board = newBoard();
  const before = commits();
  const res = await board.createProject({ name: "Café Lumière", nature: "client", statut: "labo", about: "Site vitrine d'un café, Auch.", task: "Appeler la gérante" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(commits(), before + 1);
  assert.deepEqual(lastFiles(), [
    "CHANGELOG.md",
    "Projects/Café Lumière/Café Lumière.md",
    "Projects/Café Lumière/Journal Café Lumière.md",
    "Superviseur/journal-board.md",
    "Superviseur/projets/etat-cafe-lumiere.md",
  ]);
  assert.match(git("log", "-1", "--format=%s"), /^\[board\] Café Lumière : projet créé \(client, labo\)$/);
  const entry = read("Projects/Café Lumière/Café Lumière.md");
  assert.match(entry, /^---\ndate: \d{4}-\d{2}-\d{2}\nproject: Café Lumière\nstatut: labo\nsource: terminal-board\ntags: \[\]\n---\n/);
  assert.match(entry, /\n## Tâches\n\n- \[ \] Appeler la gérante\n- \[ \] Ajouter la ligne du projet à la liste du `CLAUDE.md`/);
  assert.match(entry, /\[\[Journal Café Lumière\]\]/);
  const etat = read("Superviseur/projets/etat-cafe-lumiere.md");
  assert.match(etat, /\ntype: etat-projet\nnature: client\n/);
  assert.match(etat, /\nnext_action: "Appeler la gérante"\n/);
  assert.match(etat, /\nlast_touched:\n/);
  const cl = read("CHANGELOG.md");
  assert.ok(cl.startsWith("# CHANGELOG\n\n## 2026-11-12"), "existing CHANGELOG kept as is");
  assert.match(cl, new RegExp(`\\n\\n## ${today} — terminal-board\\n- Action : create — Projects/Café Lumière/Café Lumière\\.md, Projects/Café Lumière/Journal Café Lumière\\.md\\n- Raison : .+\\n$`));
  assert.match(read("Superviseur/journal-board.md"), /Café Lumière : projet créé \(client, labo\)/);
  // The CLAUDE.md is never touched.
  assert.equal(git("status", "--porcelain", "--", "CLAUDE.md"), "");

  // The kanban picks it up at once, with tasks and a journal: 8b works on it.
  const { cards } = readKanbanFiles(vault);
  const c = cards.find((x) => x.name === "Café Lumière")!;
  assert.equal(c.column, "active");
  assert.equal(c.statut, "labo");
  assert.equal(c.nature, "client");
  assert.equal(c.tracked, true);
  assert.equal(c.journal, true);
  assert.equal(c.nextAction, "Appeler la gérante");
  assert.deepEqual(c.tasks!.map((t) => t.text), ["Appeler la gérante", "Ajouter la ligne du projet à la liste du `CLAUDE.md` du vault (agent en session ou l'utilisateur : le board n'y écrit pas)"]);
  const done = await board.taskAction("Café Lumière", c.entryRev!, { action: "done", line: c.tasks![0].line });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.match(read("Projects/Café Lumière/Journal Café Lumière.md"), new RegExp(`\\n- ${today} — fait : Appeler la gérante \\(board\\)\\n$`));
});

test("createProject: refused without writing anything (existing project, other case, bad input)", async () => {
  const board = newBoard();
  const before = commits();
  for (const name of ["café lumière", "Terminal Board", "revue-lisiere", "a/b"]) {
    const r = await board.createProject({ name, nature: "perso", statut: "actif" });
    assert.equal(r.ok, false, name);
  }
  assert.equal((await board.createProject({ name: "Nouveau", nature: "ami", statut: "actif" })).ok, false);
  assert.equal((await board.createProject({ name: "Nouveau", nature: "perso", statut: "clos" })).ok, false);
  assert.equal(commits(), before);
  assert.equal(existsSync(join(vault, "Projects/Nouveau")), false);
  assert.equal(git("status", "--porcelain"), "");
});

test("createProject: no `about` nor task, statut actif", async () => {
  const board = newBoard();
  const r = await board.createProject({ name: "Atelier Vélo", nature: "perso", statut: "actif" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const entry = read("Projects/Atelier Vélo/Atelier Vélo.md");
  assert.match(entry, /\nstatut: actif\n/);
  assert.match(entry, /\n## Tâches\n\n- \[ \] Ajouter la ligne/);
  assert.match(read("Superviseur/projets/etat-atelier-velo.md"), /\nnext_action: ""\n/);
});

test("VaultWriter create: never overwrites, and rolls back created files and folders on a failure", async () => {
  const w = new VaultWriter(vault);
  const before = commits();
  const exists = await w.write([{ path: join(vault, "Stack/Ghostty.md"), expectRev: null, create: true, apply: () => "x" }], "test");
  assert.equal(exists.ok, false);
  assert.equal((exists as { error: string }).error, "exists");
  // Second file's folder cannot be made (its parent is a file): the first one is removed again.
  const r = await w.write(
    [
      { path: join(vault, "Projects/Rollback/Rollback.md"), expectRev: null, create: true, apply: () => "a\n" },
      { path: join(vault, "Stack/Ghostty.md/sub/x.md"), expectRev: null, create: true, apply: () => "b\n" },
    ],
    "test",
  );
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(vault, "Projects/Rollback")), false);
  assert.equal(commits(), before);
});

test("answerBrief: first answer creates the file with the question, the second is appended", async () => {
  const board = newBoard();
  const b = readBriefQuestion(vault)!;
  const r1 = await board.answerBrief(b.day, b.rev, { text: "A0 seul aujourd'hui,\nl'A4 lundi." });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.deepEqual(lastFiles(), ["Superviseur/journal-board.md", "Superviseur/reponses/2026-11-13.md"]);
  const f = read("Superviseur/reponses/2026-11-13.md");
  assert.match(f, /^---\ndate: 2026-11-13\nproject: Manager agent\nsource: terminal-board\ntags: \[superviseur, reponse-brief\]\ntype: reponse-brief\nbrief: "Superviseur\/daily\/brief-2026-11-13\.md"\n---\n/);
  assert.match(f, /\n## Question\n\n> Affiche Noël : A0 seul aujourd'hui, ou un jour de plus \?\n\n## Réponse de \d{2}:\d{2} \(board\)\n\nA0 seul aujourd'hui,\nl'A4 lundi\.\n$/);
  assert.equal(git("status", "--porcelain", "--", "Superviseur/daily"), "", "the brief is not written");

  const b2 = readBriefQuestion(vault)!;
  assert.equal(b2.answers.length, 1);
  const r2 = await board.answerBrief(b2.day, b2.rev, { text: "Finalement les deux." });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  const f2 = read("Superviseur/reponses/2026-11-13.md");
  assert.ok(f2.startsWith(f), "the first answer is kept as is");
  assert.deepEqual(readBriefQuestion(vault)!.answers.map((a) => a.text), ["A0 seul aujourd'hui,\nl'A4 lundi.", "Finalement les deux."]);
});

test("answerBrief: refused when the brief changed, for another day, or empty", async () => {
  const board = newBoard();
  const b = readBriefQuestion(vault)!;
  const before = commits();
  assert.equal((await board.answerBrief("2026-11-12", b.rev, { text: "x" })).ok, false);
  assert.equal((await board.answerBrief(b.day, b.rev, { text: "   " })).ok, false);
  put("Superviseur/daily/brief-2026-11-13.md", read("Superviseur/daily/brief-2026-11-13.md") + "\nAjout du Manager.\n");
  const stale = await board.answerBrief(b.day, b.rev, { text: "x" });
  assert.equal(stale.ok, false);
  assert.equal((stale as { status: number }).status, 409);
  assert.equal(commits(), before);
});

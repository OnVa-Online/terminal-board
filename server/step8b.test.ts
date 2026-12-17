import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 2 (8b) and « Écarter » / « Modifier » (13/11): a throwaway vault that is its own git repo. Set before importing config.
const vault = mkdtempSync(join(tmpdir(), "tb-vault8b-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data8b-"));

const { applyTaskOp, markProposal, readTaskSection, splitWaiting } = await import("./vaultwrite.ts");
const { readProposals } = await import("./collectors/proposals.ts");
const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { Board } = await import("./state.ts");
const { localDay } = await import("./collectors/history.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const lastFiles = () => git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n").sort();
const today = localDay();

const ENTRY = "Projects/Prêt à Partir/Prêt à Partir.md";
const JOURNAL = "Projects/Prêt à Partir/Journal Prêt à Partir.md";
put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Agence**\n- `Mairie de Val-Fleuri/` — [[Mairie de Val-Fleuri]] : client.\n\n**Produits et perso**\n- `Prêt à Partir/` — [[Prêt à Partir]] : démo.\n");
put(
  ENTRY,
  "---\ndate: 2026-10-22\nproject: Prêt à Partir\nstatut: actif\nsource: claude-code\ntags: []\n---\n\n# Prêt à Partir\n\nÉtat court.\n\n## Tâches\n\n- [ ] Relire les offres ([[261023_offres]])\n- [ ] Décider de la veille (page muette quand le Mac dort) #attente (moi)\n- [ ] Publier le site\n\n## Liens\n\n- [[Journal Prêt à Partir]]\n",
);
put(JOURNAL, "---\ndate: 2026-11-13\nproject: Prêt à Partir\nsource: claude-code\ntags: []\n---\n\n# Journal Prêt à Partir\n\n- 2026-11-12 — fait : ancienne tâche (claude-code)\n");
put("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md", "---\ndate: 2026-10-01\nproject: Mairie de Val-Fleuri\nstatut: attente\n---\n\n# Mairie\n\n## Prochain pas\n\n- appeler\n");
put(
  "Superviseur/projets/etat-pret-a-partir.md",
  '---\ndate: 2026-11-04\nproject: Prêt à Partir\ntype: etat-projet\nnature: perso\netape: \netapes: \netape_nom: ""\nfocus: false\nnext_action: "Ancienne"\n---\n\n# État\n',
);
put(
  "Superviseur/propositions.md",
  "---\ndate: 2026-10-21\n---\n\n# Propositions\n\n## 2026-11-04 — étapes\n\n- [ ] **Prêt à Partir** (mission : site) : 1 Étude · 2 Site · 3 Mise en ligne. **Étape en cours : 2**.\n  → `etape: 2`, `etapes: 3`, `etape_nom: \"Site\"`.\n- [ ] **Mairie de Val-Fleuri** : découpage à revoir.\n",
);
put("Superviseur/daily/brief-2026-11-13.md", "---\ndate: 2026-11-13\n---\n\n## Propositions\n\n- [ ] **Mairie de Val-Fleuri** : découpage à revoir.\n");
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

const newBoard = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
const names = new Set(["Prêt à Partir", "Mairie de Val-Fleuri"]);
const card = (_b: unknown, name = "Prêt à Partir") => readKanbanFiles(vault).cards.find((c) => c.name === name)!;

test("splitWaiting: the last #attente counts, parentheses before it stay in the text", () => {
  assert.deepEqual(splitWaiting("Décider (page muette) #attente (moi)"), { text: "Décider (page muette)", waiting: "moi" });
  assert.deepEqual(splitWaiting("Tâche #attente"), { text: "Tâche", waiting: "" });
  assert.deepEqual(splitWaiting("Tâche #attente Paul"), { text: "Tâche", waiting: "Paul" });
  assert.deepEqual(splitWaiting("Lire #attentes du client"), { text: "Lire #attentes du client", waiting: null });
  assert.deepEqual(splitWaiting("Ouverte"), { text: "Ouverte", waiting: null });
});

test("readTaskSection / applyTaskOp: one line per action, the rest untouched", () => {
  const t = "# X\n\n## Tâches\n\n- [ ] A\n- [ ] B #attente (Paul)\n  suite de B\n- [ ] C\n\n## Liens\n- [ ] pas une tâche\n";
  const sec = readTaskSection(t)!;
  assert.deepEqual(sec.tasks.map((x) => [x.line, x.text, x.waiting, x.multiline]), [[5, "A", null, false], [6, "B", "Paul", true], [8, "C", null, false]]);
  assert.equal(applyTaskOp(t, { op: "add", text: "D", top: false }), t.replace("- [ ] C\n", "- [ ] C\n- [ ] D\n"));
  assert.equal(applyTaskOp(t, { op: "add", text: "D", top: true }), t.replace("- [ ] A\n", "- [ ] D\n- [ ] A\n"));
  assert.equal(applyTaskOp(t, { op: "remove", line: 5, raw: "- [ ] A" }), t.replace("- [ ] A\n", ""));
  assert.equal(applyTaskOp(t, { op: "remove", line: 5, raw: "- [ ] autre" }), null, "line changed");
  assert.equal(applyTaskOp(t, { op: "remove", line: 6, raw: "- [ ] B #attente (Paul)" }), null, "multi-line task left to Obsidian");
  assert.equal(applyTaskOp(t, { op: "swap", line: 8, raw: "- [ ] C", dir: -1 }), null, "no swap with a multi-line task");
  assert.equal(applyTaskOp(t, { op: "swap", line: 8, raw: "- [ ] C", dir: 1 }), null, "already last");
  const empty = "# X\n\n## Tâches\n\n## Liens\n";
  assert.equal(applyTaskOp(empty, { op: "add", text: "Première", top: false }), "# X\n\n## Tâches\n\n- [ ] Première\n\n## Liens\n");
  assert.equal(applyTaskOp("# X\n\n## Tâches\n", { op: "add", text: "Première", top: false }), "# X\n\n## Tâches\n\n- [ ] Première\n");
  assert.equal(applyTaskOp("# X\n", { op: "add", text: "A", top: false }), null, "no section: nothing is created");
});

test("markProposal: mark first, the Manager's text and its continuation kept, a version added below", () => {
  const t = "- [ ] **X** : texte\n  suite\n- [ ] autre\n";
  assert.equal(markProposal(t, 1, "- [ ] **X** : texte", "Écartée le D (board)"), "- [x] **Écartée le D (board)** : **X** : texte\n  suite\n- [ ] autre\n");
  assert.equal(markProposal(t, 1, "- [ ] **X** : texte", "Remplacée", ["- [x] **Version** : neuf"]), "- [x] **Remplacée** : **X** : texte\n  suite\n- [x] **Version** : neuf\n- [ ] autre\n");
  assert.equal(markProposal(t, 1, "- [ ] autre", "M"), null);
});

test("board: « Écarter » ticks every copy with the mark, applies nothing, does not come back", async () => {
  const b = newBoard();
  const p = readProposals(names, vault).find((x) => x.project === "Mairie de Val-Fleuri")!;
  assert.equal(p.copies.length, 1);
  const res = await b.dismissProposal(p.id, p.rev, "plus d'actualité\n(fini)");
  assert.equal(res.ok, true);
  const mark = `- [x] **Écartée le ${today} (board), motif : plus d'actualité (fini)** : **Mairie de Val-Fleuri** : découpage à revoir.`;
  assert.ok(read("Superviseur/propositions.md").includes(mark + "\n"));
  assert.ok(read("Superviseur/daily/brief-2026-11-13.md").includes(mark + "\n"));
  assert.equal(readProposals(names, vault).filter((x) => x.project === "Mairie de Val-Fleuri").length, 0);
  assert.match(read("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md"), /^statut: attente$/m);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Mairie de Val-Fleuri : proposition écartée (plus d'actualité (fini))");
  assert.deepEqual(lastFiles(), ["Superviseur/daily/brief-2026-11-13.md", "Superviseur/journal-board.md", "Superviseur/propositions.md"]);
});

test("board: « Modifier » keeps the Manager's version, adds the user's and applies only his", async () => {
  const b = newBoard();
  const p = readProposals(names, vault).find((x) => x.project === "Prêt à Partir")!;
  assert.deepEqual(p.changes?.etat, { etape: "2", etapes: "3", etape_nom: "Site" });
  const mine = "**Prêt à Partir** : 1 Étude · 2 Site · 3 Contenus · 4 Mise en ligne → `etape: 3`, `etapes: 4`, `etape_nom: \"Contenus\"`";
  const res = await b.validateProposal(p.id, p.rev, mine + "\n");
  assert.equal(res.ok, true);
  const text = read("Superviseur/propositions.md");
  assert.ok(text.includes(`- [x] **Remplacée le ${today} par la version de l'utilisateur (board)** : **Prêt à Partir** (mission : site)`));
  assert.ok(text.includes("  → `etape: 2`, `etapes: 3`, `etape_nom: \"Site\"`.\n" + `- [x] **Version de l'utilisateur, validée le ${today} (board)** : ${mine}\n`), "inserted after the continuation line");
  const etat = read("Superviseur/projets/etat-pret-a-partir.md");
  assert.match(etat, /^etape: 3$/m);
  assert.match(etat, /^etapes: 4$/m);
  assert.match(etat, /^etape_nom: "Contenus"$/m);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Prêt à Partir : proposition modifiée et validée (étape 3 sur 4 « Contenus »)");
  assert.equal(readProposals(names, vault).length, 0);
});

test("board: tasks — add, wait, resume, reorder, edit", async () => {
  const b = newBoard();
  let c = card(b);
  assert.equal(c.journal, true);
  assert.deepEqual(c.tasks!.map((t) => [t.text, t.waiting]), [["Relire les offres ([[261023_offres]])", null], ["Décider de la veille (page muette quand le Mac dort)", "moi"], ["Publier le site", null]]);

  let res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "add", text: "  Écrire la FAQ\n", top: false });
  assert.equal(res.ok, true);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Prêt à Partir : tâche ajoutée « Écrire la FAQ »");
  assert.deepEqual(lastFiles(), ["Projects/Prêt à Partir/Prêt à Partir.md", "Superviseur/journal-board.md"]);

  // A stale rev is refused, nothing written.
  const before = read(ENTRY);
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "add", text: "Doublon", top: true });
  assert.equal(res.ok, false);
  assert.equal(read(ENTRY), before);

  c = card(b);
  const publish = c.tasks!.find((t) => t.text === "Publier le site")!;
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "wait", line: publish.line, reason: "accord (de) Paul" });
  assert.equal(res.ok, true);
  assert.match(read(ENTRY), /^- \[ \] Publier le site #attente \(accord de Paul\)$/m);

  c = card(b);
  const veille = c.tasks!.find((t) => t.waiting === "moi")!;
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "resume", line: veille.line });
  assert.equal(res.ok, true);
  assert.match(read(ENTRY), /^- \[ \] Décider de la veille \(page muette quand le Mac dort\)$/m);

  c = card(b);
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "up", line: c.tasks![1].line });
  assert.equal(res.ok, true);
  c = card(b);
  assert.deepEqual(c.tasks!.map((t) => t.text).slice(0, 2), ["Décider de la veille (page muette quand le Mac dort)", "Relire les offres ([[261023_offres]])"]);
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "up", line: c.tasks![0].line });
  assert.equal(res.ok, false, "already first");

  c = card(b);
  const pub = c.tasks!.find((t) => t.text === "Publier le site")!;
  res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "edit", line: pub.line, text: "Publier le site sur o2switch" });
  assert.equal(res.ok, true);
  assert.match(read(ENTRY), /^- \[ \] Publier le site sur o2switch #attente \(accord de Paul\)$/m, "waiting kept on edit");
  assert.match(read(ENTRY), /\n## Liens\n\n- \[\[Journal Prêt à Partir\]\]\n$/, "the rest of the note untouched");
});

test("board: « fait » moves the exact text to the end of the journal, in one commit", async () => {
  const b = newBoard();
  const c = card(b);
  const t = c.tasks!.find((x) => x.text.startsWith("Relire"))!;
  const res = await b.taskAction("Prêt à Partir", c.entryRev!, { action: "done", line: t.line });
  assert.equal(res.ok, true);
  assert.ok(read(JOURNAL).endsWith(`- 2026-11-12 — fait : ancienne tâche (claude-code)\n- ${today} — fait : Relire les offres ([[261023_offres]]) (board)\n`));
  assert.ok(!read(ENTRY).includes("Relire les offres"));
  assert.deepEqual(lastFiles(), ["Projects/Prêt à Partir/Journal Prêt à Partir.md", "Projects/Prêt à Partir/Prêt à Partir.md", "Superviseur/journal-board.md"]);

  // A waiting task done: the #attente suffix does not go to the journal.
  const c2 = card(b);
  const w = c2.tasks!.find((x) => x.waiting !== null)!;
  assert.equal((await b.taskAction("Prêt à Partir", c2.entryRev!, { action: "done", line: w.line })).ok, true);
  assert.ok(read(JOURNAL).endsWith(`— fait : Publier le site sur o2switch (board)\n`));
});

test("board: tasks refused without a section or a journal", async () => {
  const b = newBoard();
  const m = card(b, "Mairie de Val-Fleuri");
  assert.equal(m.tasks, null);
  const res = await b.taskAction("Mairie de Val-Fleuri", m.entryRev!, { action: "add", text: "X", top: false });
  assert.equal(res.ok, false);
  assert.equal((res as { error: string }).error, "no-section");

  put("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md", "---\ndate: 2026-10-01\nproject: Mairie de Val-Fleuri\nstatut: attente\n---\n\n# Mairie\n\n## Tâches\n\n- [ ] Appeler\n");
  const b2 = newBoard();
  const m2 = card(b2, "Mairie de Val-Fleuri");
  assert.equal(m2.journal, false);
  const done = await b2.taskAction("Mairie de Val-Fleuri", m2.entryRev!, { action: "done", line: m2.tasks![0].line });
  assert.equal((done as { error: string }).error, "no-journal");
  assert.match(read("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md"), /^- \[ \] Appeler$/m);
});

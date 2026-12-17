import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 2 (8a): writes in a throwaway vault that is its own git repo. Set before importing config.
const vault = mkdtempSync(join(tmpdir(), "tb-vault-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data-"));

const { parseChanges, planMove, proposalProject, readProposalLines, rev, setField, tickLine, VaultWriter } = await import("./vaultwrite.ts");
const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { readProposals } = await import("./collectors/proposals.ts");
const { Board } = await import("./state.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");

put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Agence**\n- `Mairie de Val-Fleuri/` — [[Mairie de Val-Fleuri]] : client.\n\n**Produits et perso**\n- `Prêt à Partir/` — [[Prêt à Partir]] : démo.\n");
put("Projects/Prêt à Partir/Prêt à Partir.md", "---\ndate: 2026-10-22\nproject: Prêt à Partir\nsource: claude-code\ntags: []\n---\n\n# Prêt à Partir\n\nCorps de la note.\n");
put("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md", "---\ndate: 2026-10-01\nproject: Mairie de Val-Fleuri\nstatut: attente\nsource: manuel\ntags: []\n---\n\n# Mairie\n");
put(
  "Superviseur/projets/etat-pret-a-partir.md",
  '---\ndate: 2026-11-04\nproject: Prêt à Partir\ntype: etat-projet\nnature: perso\netape: \netapes: \netape_nom: ""\nfocus: false\nnext_action: "Ancienne"\nlast_touched: 2026-11-06\n---\n\n# État\n',
);
put("Superviseur/propositions.md", "---\ndate: 2026-10-21\n---\n\n# Propositions\n\n## 2026-11-04\n\n- [x] **Mairie de Val-Fleuri** : déjà fait.\n- [ ] **Réglages** : facultatif.\n");
put(
  "Superviseur/daily/brief-2026-11-13.md",
  "---\ndate: 2026-11-13\n---\n\n## Priorités\n\n- [ ] pas une proposition\n\n## Propositions (à valider)\n\n- [ ] [Prêt à Partir] Étapes : 1 Site démo construit (phases 0 à 3) · 2 Renommage (08/11) · 3 Contenus relus ; en cours : 2\n- [ ] [Mairie de Val-Fleuri] Courriel à la médiathèque : le découper ?\n",
);
put("Memory/Sessions/untracked_session-x.md", "journal automatique, jamais commité par le board\n");
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

test("setField: replaces one line, inserts after an anchor, keeps the body", () => {
  const t = "---\ndate: 2026-01-01\nproject: X\nsource: manuel\n---\n\nstatut: pas ici\n";
  assert.equal(setField(t, "statut", "pause", ["project"]), "---\ndate: 2026-01-01\nproject: X\nstatut: pause\nsource: manuel\n---\n\nstatut: pas ici\n");
  const u = setField(setField(t, "statut", "pause", ["project"])!, "statut", "clos")!;
  assert.match(u, /^statut: clos$/m);
  assert.equal(u.match(/statut:/g)?.length, 2, "the body line is never touched");
  assert.equal(setField("pas de frontmatter", "statut", "clos"), null);
  assert.equal(setField(t, "focus", "true"), "---\ndate: 2026-01-01\nproject: X\nsource: manuel\nfocus: true\n---\n\nstatut: pas ici\n");
});

test("tickLine: only the expected unchecked line", () => {
  const t = "a\n- [ ] [X] faire\n- [ ] autre\n";
  assert.equal(tickLine(t, 2, "- [ ] [X] faire"), "a\n- [x] [X] faire\n- [ ] autre\n");
  assert.equal(tickLine(t, 2, "- [ ] [X] autre chose"), null);
  assert.equal(tickLine("- [x] fait\n", 1, "- [x] fait"), null);
});

test("proposals: unchecked boxes, under a Propositions heading in briefs", () => {
  const lines = readProposalLines("## Priorités\n- [ ] non\n## Propositions\n- [ ] [A] oui\n  suite\n- [x] [B] fait\n", true);
  assert.deepEqual(lines.map((l) => [l.line, l.text]), [[4, "[A] oui suite"]]);
  assert.equal(proposalProject("[Mairie de Val-Fleuri] next_action : …"), "Mairie de Val-Fleuri");
  assert.equal(proposalProject("**Maison Orée** (mission) : …"), "Maison Orée");
  assert.equal(proposalProject("Sans projet"), null);
});

test("parseChanges: the forms the Manager writes", () => {
  assert.deepEqual(
    parseChanges("[OnVa Online] Étapes : 1 Sauvegarde (08/11) · 2 Bascule sur o2switch (09/11) · 3 Article · 4 Témoignages factices remplacés et prix des pages fixés · 5 Pages ; en cours : 4"),
    { etat: { etapes: "5", etape: "4", etape_nom: "Témoignages factices remplacés et prix des pages fixés" }, statut: null },
  );
  assert.deepEqual(parseChanges('**Mairie** (…) → `etape: 3`, `etapes: 5`, `etape_nom: "Affiche Noël : accord de Laure"`.')?.etat, { etape: "3", etapes: "5", etape_nom: "Affiche Noël : accord de Laure" });
  assert.deepEqual(parseChanges("[Terminal Board] Étape 2 → 3 : Kanban des projets (preuve : …)")?.etat, { etape: "3", etape_nom: "Kanban des projets" });
  assert.equal(
    parseChanges("[Mairie] `next_action` : remplacer « Choisir la direction » (déjà fait) par « Obtenir les accords de Cathy et Laure »")?.etat.next_action,
    "Obtenir les accords de Cathy et Laure",
  );
  assert.equal(parseChanges("[TB] next_action : « Relancer le board » → « Tester devant le Mac »")?.etat.next_action, "Tester devant le Mac");
  assert.deepEqual(parseChanges("[Mairie] next_action : « Envoyer l'ébauche 2 » ; deadline 2026-10-30 → 2026-11-13 (fichiers à l'imprimeur)")?.etat, {
    next_action: "Envoyer l'ébauche 2",
    deadline: "2026-11-13",
  });
  assert.equal(parseChanges("[Mairie] deadline du 30/10 tenue : la passer au 2026-11-13 (fichiers à l'imprimeur)")?.etat.deadline, "2026-11-13");
  assert.equal(parseChanges("[Mairie] attente_de : ajouter « retours sur l'ébauche »"), null, "« ajouter » is not a value");
  assert.equal(parseChanges("**Brasserie Halte** : ajouter `statut: clos`.")?.statut, "clos");
  assert.equal(parseChanges("[Mairie] Courriel à la médiathèque reporté 3 fois : le découper ?"), null);
  assert.equal(parseChanges("[X] `statut: supprimé`"), null, "unknown statut values are dropped");
});

test("planMove: Focus in the state note, the rest in the entry note", () => {
  const card = { name: "X", nature: "perso", statut: "labo", column: "active", focus: false, nextAction: null, waitingFor: null, deadline: null, lastTouched: null, step: null, tracked: true, entryRev: "0".repeat(16), etatRev: "1".repeat(16) } as const;
  const plan = (c: object, to: string) => planMove({ ...card, ...c } as never, to as never);
  assert.deepEqual(plan({}, "paused"), { ok: true, edits: [{ file: "entry", key: "statut", value: "pause", after: ["project", "date"] }], summary: "X : En cours (labo) → En pause" });
  assert.equal((plan({}, "active") as { error: string }).error, "same");
  assert.deepEqual((plan({ statut: "pause", column: "paused" }, "active") as { edits: unknown[] }).edits, [{ file: "entry", key: "statut", value: "actif", after: ["project", "date"] }]);
  assert.deepEqual((plan({}, "focus") as { edits: unknown[] }).edits, [{ file: "etat", key: "focus", value: "true", after: ["etape_nom", "nature", "type"] }]);
  assert.deepEqual(
    (plan({ focus: true, column: "focus" }, "active") as { edits: { key: string }[] }).edits.map((e) => e.key),
    ["focus"],
    "leaving Focus for En cours keeps labo",
  );
  assert.deepEqual((plan({ focus: true, column: "focus" }, "closed") as { edits: { key: string }[] }).edits.map((e) => e.key), ["focus", "statut"]);
  assert.equal((plan({ tracked: false }, "focus") as { error: string }).error, "no-etat");
  assert.equal((plan({ statut: "clos", column: "closed" }, "focus") as { error: string }).error, "closed");
  assert.equal((plan({ entryRev: null }, "paused") as { error: string }).error, "no-entry");
});

test("writer: refuses a changed file and the vault CLAUDE.md", async () => {
  const w = new VaultWriter(vault);
  const path = join(vault, "Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md");
  const stale = await w.write([{ path, expectRev: "0".repeat(16), apply: (t) => setField(t, "statut", "pause") }], "test");
  assert.equal(stale.ok, false);
  assert.equal((stale as { error: string }).error, "changed");
  const claude = await w.write([{ path: join(vault, "CLAUDE.md"), expectRev: null, apply: (t) => t + "x" }], "test");
  assert.equal((claude as { error: string }).error, "path");
  const outside = await w.write([{ path: join(vault, "..", "x.md"), expectRev: null, apply: (t) => t }], "test");
  assert.equal((outside as { error: string }).error, "path");
  assert.equal(git("status", "--porcelain", "--", "Projects", "CLAUDE.md"), "");
});

test("board: a move writes the accented entry note, journals and commits only those files", async () => {
  git("add", "-N", "Memory/Sessions/untracked_session-x.md"); // something else pending: must stay out of the commit
  const board = new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
  const { cards } = readKanbanFiles(vault);
  const golf = cards.find((c) => c.name === "Prêt à Partir")!;
  assert.equal(golf.column, "active");
  assert.equal(golf.entryRev, rev(read("Projects/Prêt à Partir/Prêt à Partir.md")));

  const stale = await board.moveCard("Prêt à Partir", "paused", { entryRev: "f".repeat(16), etatRev: golf.etatRev });
  assert.equal((stale as { error: string }).error, "changed");

  const res = await board.moveCard("Prêt à Partir", "paused", { entryRev: golf.entryRev, etatRev: golf.etatRev });
  assert.deepEqual(res, { ok: true, committed: true, message: "Écrit et commité dans le vault." });
  assert.match(read("Projects/Prêt à Partir/Prêt à Partir.md"), /^project: Prêt à Partir\nstatut: pause\nsource: claude-code$/m);
  assert.match(read("Projects/Prêt à Partir/Prêt à Partir.md"), /Corps de la note\.\n$/);
  assert.match(read("Superviseur/journal-board.md"), /^source: terminal-board$/m);
  assert.match(read("Superviseur/journal-board.md"), /— Prêt à Partir : En cours → En pause \(Projects\/Prêt à Partir\/Prêt à Partir\.md\)\n$/);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Prêt à Partir : En cours → En pause");
  const files = git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").trim().split("\n").sort();
  assert.deepEqual(files, ["Projects/Prêt à Partir/Prêt à Partir.md", "Superviseur/journal-board.md"]);
  assert.match(git("status", "--porcelain"), /untracked_session-x\.md/, "the other pending file is left alone");

  // To Focus, from the new state (fresh revs from the published state).
  const after = board.state.projects.find((c) => c.name === "Prêt à Partir")!;
  assert.equal(after.column, "paused");
  const f = await board.moveCard("Prêt à Partir", "focus", { entryRev: after.entryRev, etatRev: after.etatRev });
  assert.equal(f.ok, true);
  assert.match(read("Superviseur/projets/etat-pret-a-partir.md"), /^focus: true$/m);
  assert.equal(board.state.projects.find((c) => c.name === "Prêt à Partir")!.column, "focus");
});

test("board: validating a proposal ticks it and applies the recognized fields", async () => {
  const board = new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
  const list = readProposals(new Set(["Prêt à Partir", "Mairie de Val-Fleuri"]), vault);
  assert.deepEqual(
    list.map((p) => [p.file, p.line, p.project, !!p.changes]),
    [
      ["Superviseur/propositions.md", 10, null, false],
      ["Superviseur/daily/brief-2026-11-13.md", 11, "Prêt à Partir", true],
      ["Superviseur/daily/brief-2026-11-13.md", 12, "Mairie de Val-Fleuri", false],
    ],
  );
  const golf = list[1];
  const res = await board.validateProposal(golf.id, golf.rev);
  assert.equal(res.ok, true);
  const etat = read("Superviseur/projets/etat-pret-a-partir.md");
  assert.match(etat, /^etape: 2$/m);
  assert.match(etat, /^etapes: 3$/m);
  assert.match(etat, /^etape_nom: "Renommage"$/m);
  assert.match(read("Superviseur/daily/brief-2026-11-13.md"), /^- \[x\] \[Prêt à Partir\] Étapes/m);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Prêt à Partir : proposition validée (étape 2 sur 3 « Renommage »)");

  // Same id again: the line moved on, nothing is written twice.
  const again = await board.validateProposal(golf.id, golf.rev);
  assert.equal(again.ok, false);

  // Nothing recognized: the box only.
  const mairie = readProposals(new Set(["Prêt à Partir", "Mairie de Val-Fleuri"]), vault).find((p) => p.project === "Mairie de Val-Fleuri")!;
  const m = await board.validateProposal(mairie.id, mairie.rev);
  assert.equal(m.ok, true);
  assert.match(read("Superviseur/daily/brief-2026-11-13.md"), /^- \[x\] \[Mairie de Val-Fleuri\] Courriel/m);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Mairie de Val-Fleuri : proposition validée (case cochée seulement, à appliquer par un agent)");
  assert.match(read("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md"), /^statut: attente$/m, "entry note untouched");
});

test("board: one validation ticks every copy of a repeated proposal", async () => {
  const line = "- [ ] [Prêt à Partir] `next_action: Relire les offres`";
  put("Superviseur/daily/brief-2026-11-13.md", read("Superviseur/daily/brief-2026-11-13.md") + line + "\n");
  put("Superviseur/daily/brief-2026-11-14.md", "---\ndate: 2026-11-14\n---\n\n## Propositions (à valider)\n\n" + line + "\n");
  const board = new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
  const names = new Set(["Prêt à Partir", "Mairie de Val-Fleuri"]);
  const list = readProposals(names, vault).filter((p) => p.text.includes("Relire les offres"));
  assert.equal(list.length, 1, "shown once");
  assert.equal(list[0].file, "Superviseur/daily/brief-2026-11-14.md");
  assert.equal(list[0].day, "2026-11-14");
  assert.deepEqual(list[0].copies.map((c) => c.file), ["Superviseur/daily/brief-2026-11-13.md"]);
  const res = await board.validateProposal(list[0].id, list[0].rev);
  assert.equal(res.ok, true);
  assert.match(read("Superviseur/daily/brief-2026-11-14.md"), /^- \[x\] \[Prêt à Partir\] `next_action/m);
  assert.match(read("Superviseur/daily/brief-2026-11-13.md"), /^- \[x\] \[Prêt à Partir\] `next_action/m);
  assert.equal(readProposals(names, vault).filter((p) => p.text.includes("Relire les offres")).length, 0, "does not come back");
  assert.match(read("Superviseur/projets/etat-pret-a-partir.md"), /^next_action: "Relire les offres"$/m);
  const files = git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n").sort();
  assert.deepEqual(files, ["Superviseur/daily/brief-2026-11-13.md", "Superviseur/daily/brief-2026-11-14.md", "Superviseur/journal-board.md", "Superviseur/projets/etat-pret-a-partir.md"]);
});

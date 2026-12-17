import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 3 (8d, the user 13/11): with a `## Tâches` section, the next action is the first open task not waiting.
const vault = mkdtempSync(join(tmpdir(), "tb-vault8d-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data8d-"));

const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { Board } = await import("./state.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");

const ENTRY = "Projects/Prêt à Partir/Prêt à Partir.md";
put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Produits et perso**\n- `Prêt à Partir/` — [[Prêt à Partir]] : démo.\n");
put(
  ENTRY,
  "---\ndate: 2026-10-22\nproject: Prêt à Partir\nstatut: actif\nsource: claude-code\ntags: []\n---\n\n# Prêt à Partir\n\n## Tâches\n\n- [ ] Décider de la veille #attente (moi)\n- [ ] Relire les offres\n- [ ] Publier le site\n\n## Liens\n",
);
put("Projects/Prêt à Partir/Journal Prêt à Partir.md", "---\ndate: 2026-11-13\nproject: Prêt à Partir\nsource: claude-code\ntags: []\n---\n\n# Journal\n");
put("Projects/Mairie/Mairie.md", "---\ndate: 2026-10-01\nproject: Mairie\nstatut: actif\n---\n\n# Mairie\n");
put("Superviseur/projets/etat-pret-a-partir.md", '---\ndate: 2026-11-04\nproject: Prêt à Partir\ntype: etat-projet\nnature: perso\nfocus: false\nnext_action: "Ancienne"\n---\n\n# État\n');
put("Superviseur/projets/etat-mairie.md", '---\ndate: 2026-11-04\nproject: Mairie\ntype: etat-projet\nnature: client\nfocus: false\nnext_action: "Appeler la mairie"\n---\n\n# État\n');
put(
  "Superviseur/propositions.md",
  "---\ndate: 2026-10-21\n---\n\n# Propositions\n\n- [ ] [Prêt à Partir] Remplacer `next_action` « Ancienne » par « Écrire la page tarifs ».\n- [ ] [Mairie] Remplacer `next_action` « Appeler la mairie » par « Envoyer le devis ».\n",
);
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

const card = (name: string) => readKanbanFiles(vault).cards.find((c) => c.name === name)!;

test("card next action: first open task not waiting; state note value without a Tâches section", () => {
  assert.equal(card("Prêt à Partir").nextAction, "Relire les offres");
  assert.equal(card("Mairie").nextAction, "Appeler la mairie");
});

test("validated next_action on a project with tasks: added at the top of the tasks, and in the state note", async () => {
  const board = new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
  // Proposals are read with the kanban; find the Prêt à Partir one through the board itself.
  (board as unknown as { refreshKanban: (f: boolean) => void }).refreshKanban(true);
  const p = board["proposals" as never] as { id: string; rev: string; project: string | null; changes: unknown }[];
  const golf = p.find((x) => x.project === "Prêt à Partir")!;
  assert.ok(golf?.changes, "next_action recognized");
  const res = await board.validateProposal(golf.id, golf.rev);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match(read(ENTRY), /\n## Tâches\n\n- \[ \] Écrire la page tarifs\n- \[ \] Décider de la veille #attente \(moi\)\n/);
  assert.match(read("Superviseur/projets/etat-pret-a-partir.md"), /\nnext_action: "Écrire la page tarifs"\n/);
  assert.equal(card("Prêt à Partir").nextAction, "Écrire la page tarifs");

  // Without a Tâches section: the state note only, the entry note is untouched.
  const p2 = board["proposals" as never] as { id: string; rev: string; project: string | null }[];
  const mairie = p2.find((x) => x.project === "Mairie")!;
  const before = read("Projects/Mairie/Mairie.md");
  const r2 = await board.validateProposal(mairie.id, mairie.rev);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(read("Projects/Mairie/Mairie.md"), before);
  assert.match(read("Superviseur/projets/etat-mairie.md"), /\nnext_action: "Envoyer le devis"\n/);
});

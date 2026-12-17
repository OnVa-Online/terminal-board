import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Step 9c, « Garder ces Focus » end to end: a throwaway vault that is its own git repo. Set before importing config.
const vault = mkdtempSync(join(tmpdir(), "tb-vault9c-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data9c-"));
const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { Board } = await import("./state.ts");
const { focusMoves } = await import("../web/src/bilan.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const project = (name: string, slug: string, statut: string, focus: boolean) => {
  put(`Projects/${name}/${name}.md`, `---\ndate: 2026-11-01\nproject: ${name}\nstatut: ${statut}\n---\n\n# ${name}\n`);
  put(`Superviseur/projets/etat-${slug}.md`, `---\ndate: 2026-11-01\nproject: ${name}\ntype: etat-projet\nnature: perso\nfocus: ${focus}\nnext_action: ""\n---\n\n# État\n`);
};
put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Produits et perso**\n- `Alpha/` — [[Alpha]]\n- `Beta/` — [[Beta]]\n- `Gamma/` — [[Gamma]]\n");
project("Alpha", "alpha", "attente", true);
project("Beta", "beta", "actif", false);
project("Gamma", "gamma", "actif", false);
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");
const commits = () => Number(git("rev-list", "--count", "HEAD"));
const board = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);

/** What the page does: the moves of one click, with the revs read once before the first write, stopping at the first refusal. */
async function keep(b: InstanceType<typeof Board>, chosen: string[]) {
  const cards = readKanbanFiles(vault).cards;
  const out: { project: string; ok: boolean }[] = [];
  for (const m of focusMoves(cards, new Set(chosen))) {
    const r = await b.moveCard(m.card.name, m.to, { entryRev: m.card.entryRev, etatRev: m.card.etatRev });
    out.push({ project: m.card.name, ok: r.ok });
    if (!r.ok) break;
  }
  return out;
}

test("step 9c: « Garder ces Focus » swaps Focus with one commit per project, statut untouched", async () => {
  const before = commits();
  assert.deepEqual(await keep(board(), ["Beta"]), [
    { project: "Alpha", ok: true },
    { project: "Beta", ok: true },
  ]);
  assert.equal(commits(), before + 2);
  assert.match(git("log", "-2", "--format=%s"), /\[board\]/);
  assert.match(read("Superviseur/projets/etat-alpha.md"), /^focus: false$/m);
  assert.match(read("Projects/Alpha/Alpha.md"), /^statut: attente$/m, "a waiting project stays waiting");
  assert.match(read("Superviseur/projets/etat-beta.md"), /^focus: true$/m);
  const cards = readKanbanFiles(vault).cards;
  assert.equal(cards.find((c) => c.name === "Alpha")!.column, "waiting");
  assert.equal(cards.find((c) => c.name === "Beta")!.column, "focus");
});

test("step 9c: a refusal stops the chain, the moves before it stay committed", async () => {
  const b = board();
  const cards = readKanbanFiles(vault).cards;
  // Gamma's state note changes after the page read it.
  put("Superviseur/projets/etat-gamma.md", read("Superviseur/projets/etat-gamma.md").replace("# État", "# État\n\nModifié ailleurs."));
  const before = commits();
  const out: { project: string; ok: boolean }[] = [];
  for (const m of focusMoves(cards, new Set(["Gamma"]))) {
    const r = await b.moveCard(m.card.name, m.to, { entryRev: m.card.entryRev, etatRev: m.card.etatRev });
    out.push({ project: m.card.name, ok: r.ok });
    if (!r.ok) break;
  }
  assert.deepEqual(out, [
    { project: "Beta", ok: true },
    { project: "Gamma", ok: false },
  ]);
  assert.equal(commits(), before + 1);
  assert.match(read("Superviseur/projets/etat-beta.md"), /^focus: false$/m);
  assert.match(read("Superviseur/projets/etat-gamma.md"), /^focus: false$/m);
});

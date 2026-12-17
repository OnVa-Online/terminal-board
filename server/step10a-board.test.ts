import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Plan step 10a, end to end on a throwaway vault: the tb comment is what gets written, also for an edited version.
const vault = mkdtempSync(join(tmpdir(), "tb-vault-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data-"));
const { readProposals } = await import("./collectors/proposals.ts");
const { composeProposal } = await import("./proposalparse.ts");
const { Board } = await import("./state.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");

put("CLAUDE.md", "# Vault\n\n**Produits et perso**\n- `Prêt à Partir/` — [[Prêt à Partir]] : démo.\n");
put("Projects/Prêt à Partir/Prêt à Partir.md", "---\ndate: 2026-10-22\nproject: Prêt à Partir\nsource: claude-code\ntags: []\n---\n\n# Prêt à Partir\n");
put("Superviseur/projets/etat-pret-a-partir.md", '---\ndate: 2026-11-04\nproject: Prêt à Partir\ntype: etat-projet\nnature: perso\netape: \netapes: \netape_nom: ""\nfocus: false\nnext_action: "Ancienne"\nlast_touched: 2026-11-06\n---\n\n# État\n');
put(
  "Superviseur/daily/brief-2026-11-20.md",
  '---\ndate: 2026-11-20\n---\n\n## Propositions\n\n- [ ] [Prêt à Partir] Passer à l\'étape « Renommage » (2 sur 3). <!-- tb: etape=2; etapes=3; etape_nom="Renommage" -->\n- [ ] [Prêt à Partir] Mettre en attente de Paul. <!-- tb: attente_de="Paul" -->\n',
);
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects", "Superviseur");
git("commit", "-q", "-m", "init");

const names = new Set(["Prêt à Partir"]);
const board = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);

test("a tb comment is read by the collector and written on validation", async () => {
  const list = readProposals(names, vault);
  assert.equal(list.length, 2);
  assert.deepEqual(list[0].changes, { etat: { etape: "2", etapes: "3", etape_nom: "Renommage" }, statut: null });
  const res = await board().validateProposal(list[0].id, list[0].rev);
  assert.equal(res.ok, true);
  const etat = read("Superviseur/projets/etat-pret-a-partir.md");
  assert.match(etat, /^etape: 2$/m);
  assert.match(etat, /^etape_nom: "Renommage"$/m);
  assert.match(read("Superviseur/daily/brief-2026-11-20.md"), /^- \[x\] \[Prêt à Partir\] Passer à l'étape/m);
  assert.equal(git("log", "-1", "--format=%s"), "[board] Prêt à Partir : proposition validée (étape 2 sur 3 « Renommage »)");
});

test("an edited version: the corrected boxes are what is applied", async () => {
  const p = readProposals(names, vault)[0];
  const version = composeProposal("[Prêt à Partir] Mettre en attente de Laure.", { attente_de: "Laure" });
  const res = await board().validateProposal(p.id, p.rev, version);
  assert.equal(res.ok, true);
  assert.match(read("Superviseur/projets/etat-pret-a-partir.md"), /^attente_de: "Laure"$/m);
  const brief = read("Superviseur/daily/brief-2026-11-20.md");
  assert.match(brief, /^- \[x\] \*\*Remplacée le \d{4}-\d{2}-\d{2} par la version de l'utilisateur \(board\)\*\* : \[Prêt à Partir\] Mettre en attente de Paul\./m);
  assert.match(brief, /^- \[x\] \*\*Version de l'utilisateur.*: \[Prêt à Partir\] Mettre en attente de Laure\. <!-- tb: attente_de=Laure -->$/m);
});

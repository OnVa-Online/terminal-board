import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agencyProjects, assignColumn, buildCard, compareCards, readFrontmatter, readKanban } from "./collectors/kanban.ts";

test("frontmatter: flat keys, quotes stripped, empty values are null", () => {
  const fm = readFrontmatter(`---
type: etat-projet
nature: client
etape:
etape_nom: ""
next_action: "Relancer Paul : devis OVO-2026-010"
deadline: 2026-10-30
tags: [etat-projet]
  nested: ignored
- list item
---
# Body: not read
statut: never
`);
  assert.equal(fm.type, "etat-projet");
  assert.equal(fm.nature, "client");
  assert.equal(fm.etape, null);
  assert.equal(fm.etape_nom, null);
  assert.equal(fm.next_action, "Relancer Paul : devis OVO-2026-010");
  assert.equal(fm.deadline, "2026-10-30");
  assert.equal(fm.nested, undefined);
  assert.equal(fm.statut, undefined);
  assert.deepEqual(readFrontmatter("no frontmatter\nstatut: actif"), {});
});

test("columns: closed wins, then focus, then statut (empty = actif)", () => {
  assert.equal(assignColumn("clos", true), "closed");
  assert.equal(assignColumn("pause", true), "focus");
  assert.equal(assignColumn("actif", true), "focus");
  assert.equal(assignColumn("pause", false), "paused");
  assert.equal(assignColumn("attente", false), "waiting");
  assert.equal(assignColumn("labo", false), "active");
  assert.equal(assignColumn(null, false), "active");
  assert.equal(assignColumn("Attente", false), "waiting");
});

test("attente_de does not move a focus project to En attente", () => {
  const c = buildCard("Maison Orée", null, { focus: "true", nature: "client", attente_de: "Paul — réponse au devis" }, new Set());
  assert.equal(c.column, "focus");
  assert.equal(c.waitingFor, "Paul — réponse au devis");
});

test("nature: state note first, else the Agence section of the vault CLAUDE.md", () => {
  const section = `
**Agence**
- \`Mairie de Val-Fleuri/\` — [[Mairie de Val-Fleuri]] : client.
  - \`Cathy Villadieu/\` — fiche cliente.
- \`Brasserie Halte/\` — [[Brasserie Halte]] : e-commerce.

**Produits et perso**
- \`Revue Lisière/\` — [[Revue Lisière]] : app macOS.
`;
  const agency = agencyProjects(section);
  assert.deepEqual([...agency].sort(), ["Brasserie Halte", "Mairie de Val-Fleuri"]);
  assert.equal(buildCard("Brasserie Halte", "clos", undefined, agency).nature, "client");
  assert.equal(buildCard("Revue Lisière", "pause", undefined, agency).nature, "perso");
  assert.equal(buildCard("Brasserie Halte", "clos", { nature: "perso" }, agency).nature, "perso");
});

test("steps only when both etape and etapes are numbers", () => {
  assert.deepEqual(buildCard("X", "labo", { etape: "2", etapes: "5", etape_nom: "États" }, new Set()).step, { current: 2, total: 5, name: "États" });
  assert.equal(buildCard("X", "labo", { etape: null, etapes: "5" }, new Set()).step, null);
});

test("order: nearest deadline, then most recently touched", () => {
  const mk = (name: string, deadline: string | null, lastTouched: string | null) =>
    ({ ...buildCard(name, null, undefined, new Set()), deadline, lastTouched });
  const sorted = [mk("C", null, "2026-11-01"), mk("B", "2026-11-10", null), mk("A", "2026-10-30", null), mk("D", null, "2026-11-05")].sort(compareCards);
  assert.deepEqual(sorted.map((c) => c.name), ["A", "B", "D", "C"]);
});

test("readKanban joins project folders and state notes (NFC names, linked entry notes)", () => {
  const vault = mkdtempSync(join(tmpdir(), "tb-kanban-"));
  const nfd = "Prêt à Partir"; // decomposed, as macOS may write it
  mkdirSync(join(vault, "Projects", nfd), { recursive: true });
  mkdirSync(join(vault, "Projects", "Location Studio"), { recursive: true });
  mkdirSync(join(vault, "Projects", "Old Client"), { recursive: true });
  mkdirSync(join(vault, "Superviseur", "projets"), { recursive: true });
  writeFileSync(join(vault, "CLAUDE.md"), "## Projets\n\n**Agence**\n- `Old Client/` — [[Old Client]] : x.\n\n**Produits et perso**\n- `Location Studio/` — [[260924_location-studio]] : y.\n\n## Autre\n");
  writeFileSync(join(vault, "Projects", "Location Studio", "260924_location-studio.md"), "---\nstatut: attente\n---\n");
  writeFileSync(join(vault, "Projects", "Old Client", "Old Client.md"), "---\nstatut: clos\n---\n");
  writeFileSync(join(vault, "Superviseur", "projets", "etat-pret.md"), "---\ntype: etat-projet\nproject: Prêt à Partir\nnature: perso\nfocus: true\n---\n");
  writeFileSync(join(vault, "Superviseur", "projets", "etat-orphan.md"), "---\ntype: etat-projet\nproject: Orphan\nnature: client\nfocus: false\n---\n");
  writeFileSync(join(vault, "Superviseur", "projets", "etat-other.md"), "---\ntype: autre\nproject: Ignored\n---\n");
  const cards = readKanban(vault);
  const by = new Map(cards.map((c) => [c.name, c]));
  assert.equal(cards.length, 4);
  assert.equal(by.get("Prêt à Partir")?.column, "focus");
  assert.equal(by.get("Prêt à Partir")?.tracked, true);
  assert.equal(by.get("Location Studio")?.column, "waiting");
  assert.equal(by.get("Old Client")?.column, "closed");
  assert.equal(by.get("Old Client")?.nature, "client");
  assert.equal(by.get("Orphan")?.column, "active");
  assert.equal(by.has("Ignored"), false);
});

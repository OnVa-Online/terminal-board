import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTb,
  changesFromFields,
  composeProposal,
  displayText,
  fieldsOf,
  isExpired,
  parseChanges,
  parseProposal,
  proposalAge,
  rankProposals,
  splitProposal,
} from "./proposalparse.ts";
import type { ProposalChanges } from "./types.ts";

// Plan step 10a: the board reads « one sentence + <!-- tb: … --> », shows the sentence, hides old proposals.

const NEW = '[Maison Orée] Passer à l\'étape « Signature du devis » (2 sur 6). <!-- tb: etape=2; etapes=6; etape_nom="Signature du devis" -->';
const OLD = "**Maison Orée** (mission : nouveau site) : 1 Étude et devis · 2 Signature et acompte · 3 Contenus. **Étape en cours : 2** (devis OVO-2026-010 envoyé le 26/10, réponse attendue). → `etape: 2`, `etapes: 6`, `etape_nom: \"Signature du devis\"`.";

test("tb comment: sentence and fields are split, the comment alone decides what is written", () => {
  const { sentence, fields } = splitProposal(NEW);
  assert.equal(sentence, "[Maison Orée] Passer à l'étape « Signature du devis » (2 sur 6).");
  assert.deepEqual(fields, { etape: "2", etapes: "6", etape_nom: "Signature du devis" });
  assert.deepEqual(parseProposal(NEW), { etat: { etape: "2", etapes: "6", etape_nom: "Signature du devis" }, statut: null });
  // Backticks in the sentence are ignored when the comment is there.
  assert.deepEqual(parseProposal("[X] Fait `etape: 9`. <!-- tb: next_action=\"Relire\" -->"), { etat: { next_action: "Relire" }, statut: null });
  // An empty comment writes nothing: the box is only ticked.
  assert.equal(parseProposal("[X] Rien à écrire. <!-- tb: -->"), null);
  assert.equal(splitProposal("[X] Pas de commentaire").fields, null);
});

test("tb comment: the usual checks apply, quotes and semicolons survive", () => {
  assert.equal(parseProposal("[X] a <!-- tb: etape=7; etapes=3 -->"), null, "step after the last one is refused");
  assert.equal(parseProposal("[X] a <!-- tb: statut=nimporte -->"), null);
  assert.deepEqual(parseProposal("[X] a <!-- tb: statut=pause; deadline=2026-12-01; focus=false -->"), { etat: { deadline: "2026-12-01", focus: "false" }, statut: "pause" });
  const c = parseProposal('[X] a <!-- tb: attente_de="Paul; réponse « ok » \\"vite\\"" -->');
  assert.equal(c?.etat.attente_de, 'Paul; réponse « ok » "vite"');
});

test("old format is still read as before", () => {
  assert.deepEqual(parseProposal(OLD), parseChanges(OLD));
  assert.equal(parseProposal(OLD)?.etat.etape, "2");
  assert.equal(parseProposal("[X] Courriel : le découper ?"), null);
});

test("displayText: the sentence only, old assignments and trailing arrow left out", () => {
  assert.equal(displayText(NEW), "[Maison Orée] Passer à l'étape « Signature du devis » (2 sur 6).");
  assert.equal(
    displayText(OLD),
    "**Maison Orée** (mission : nouveau site) : 1 Étude et devis · 2 Signature et acompte · 3 Contenus. **Étape en cours : 2** (devis OVO-2026-010 envoyé le 26/10, réponse attendue).",
  );
  assert.equal(displayText("[X] `next_action: Relire` et c'est tout"), "[X] et c'est tout");
  // A « → » that carries no assignment stays.
  assert.equal(displayText("[X] Étape 2 → 3 : Livraison."), "[X] Étape 2 → 3 : Livraison.");
  assert.equal(displayText("[X] Texte simple."), "[X] Texte simple.");
});

test("« Modifier »: boxes rebuilt into a comment the parser reads back", () => {
  const c = parseProposal(NEW) as ProposalChanges;
  const fields = fieldsOf(c);
  assert.deepEqual(Object.keys(fields), ["etape", "etapes", "etape_nom"]);
  assert.equal(composeProposal("[Maison Orée] Étape 3.", { ...fields, etape: "3", etape_nom: "Contenus; maquette" }), '[Maison Orée] Étape 3. <!-- tb: etape=3; etapes=6; etape_nom="Contenus; maquette" -->');
  const back = parseProposal(composeProposal("[E] a", { ...fields, etape: "3", etape_nom: 'Dit "oui" \\ non' }));
  assert.equal(back?.etat.etape, "3");
  assert.equal(back?.etat.etape_nom, 'Dit "oui" \\ non');
  // An emptied box drops the field; nothing left: just the sentence.
  assert.equal(composeProposal("[E] a", { etape: "", etapes: " " }), "[E] a");
  assert.equal(buildTb({ next_action: "fin --> ici" }), '<!-- tb: next_action="fin - -> ici" -->');
  assert.deepEqual(changesFromFields({ statut: "Pause" }), { etat: {}, statut: "pause" });
});

test("age and order: 7 days, Focus first, then what writes, then newest, 3 shown", () => {
  const now = new Date(2026, 10, 20, 9, 30);
  assert.equal(proposalAge("2026-11-20", now), 0);
  assert.equal(proposalAge("2026-11-13", now), 7);
  assert.equal(proposalAge(null, now), null);
  assert.equal(isExpired({ day: "2026-11-13" }, now), false, "exactly 7 days still shown");
  assert.equal(isExpired({ day: "2026-11-12" }, now), true);
  assert.equal(isExpired({ day: null }, now), false, "no date: never expires");
  // Across a month and a year boundary.
  assert.equal(proposalAge("2025-12-31", new Date(2026, 0, 2)), 2);

  const w = { etat: { etape: "2" }, statut: null } as ProposalChanges;
  const mk = (id: string, day: string | null, project: string | null, changes: ProposalChanges | null) => ({ id, day, project, changes });
  const list = [
    mk("old", "2026-10-22", "A", w),
    mk("plain-new", "2026-11-20", "B", null),
    mk("writes-old", "2026-11-14", "B", w),
    mk("focus-plain", "2026-11-18", "F", null),
    mk("writes-new", "2026-11-19", "C", w),
    mk("nodate", null, null, null),
  ];
  const r = rankProposals(list, new Set(["F"]), now);
  assert.deepEqual(r.shown.map((p) => p.id), ["focus-plain", "writes-new", "writes-old"]);
  assert.deepEqual(r.more.map((p) => p.id), ["plain-new", "nodate"]);
  assert.deepEqual(r.expired.map((p) => p.id), ["old"]);
});

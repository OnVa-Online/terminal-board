import { test } from "node:test";
import assert from "node:assert/strict";
import { viewFromHash, autoView, VIEWS } from "../web/src/views.ts";

test("step 9a: addresses open the right view", () => {
  assert.equal(viewFromHash("#planifier"), "planifier");
  assert.equal(viewFromHash("#faire"), "faire");
  assert.equal(viewFromHash("#bilan"), "bilan");
  assert.equal(viewFromHash("#terminaux"), "terminaux");
});

test("step 9a: old links and the Manager notification open Planifier", () => {
  assert.equal(viewFromHash("#projets"), "planifier");
  assert.equal(viewFromHash("#question"), "planifier");
  assert.equal(viewFromHash("#projet/Brasserie%20Halte"), "planifier");
});

test("step 9a: no address, unknown address, automatic choice", () => {
  assert.equal(viewFromHash(""), null);
  assert.equal(viewFromHash("#autre"), null);
  assert.equal(autoView({ block: null, reviewHour: 18, now: new Date(2026, 10, 15, 10, 0) }).view, "planifier");
  assert.deepEqual(VIEWS.map((v) => v.id), ["planifier", "faire", "bilan", "terminaux"]);
});

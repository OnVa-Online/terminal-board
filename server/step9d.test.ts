import { test } from "node:test";
import assert from "node:assert/strict";
import { afterReview, autoChange, autoView, type AutoInput } from "../web/src/views.ts";

const at = (h: number, m = 0) => new Date(2026, 10, 16, h, m);
const block = { project: "Mairie de Val-Fleuri", startedAt: "2026-11-16T09:00:00.000Z" };
const input = (over: Partial<AutoInput> = {}): AutoInput => ({ block: null, reviewHour: 18, now: at(10), ...over });

test("step 9d: Faire while a block runs, Bilan from reviewHour, else Planifier", () => {
  assert.equal(autoView(input()).view, "planifier");
  assert.equal(autoView(input({ block })).view, "faire");
  assert.equal(autoView(input({ now: at(18) })).view, "bilan");
  assert.equal(autoView(input({ now: at(17, 59) })).view, "planifier");
  // a running block wins over the review hour
  assert.equal(autoView(input({ block, now: at(19) })).view, "faire");
  assert.match(autoView(input({ block })).text, /Mairie de Val-Fleuri/);
});

test("step 9d: afterReview follows the hour setting", () => {
  assert.equal(afterReview(at(17, 59), 18), false);
  assert.equal(afterReview(at(18, 0), 18), true);
  assert.equal(afterReview(at(16, 30), 16), true);
});

test("step 9d: start, end and replacement of a block change the view", () => {
  assert.equal(autoChange(input(), input({ block })), true);
  assert.equal(autoChange(input({ block }), input()), true);
  assert.equal(autoChange(input({ block }), input({ block: { ...block, startedAt: "2026-11-16T10:00:00.000Z" } })), true);
});

test("step 9d: nothing else moves the view", () => {
  // same block, the clock ticks
  assert.equal(autoChange(input({ block }), input({ block, now: at(10, 30) })), false);
  // no block, the clock ticks before the review hour
  assert.equal(autoChange(input(), input({ now: at(15) })), false);
});

test("step 9d: reviewHour passing changes the view only when no block runs", () => {
  assert.equal(autoChange(input({ now: at(17, 59) }), input({ now: at(18, 0) })), true);
  assert.equal(autoChange(input({ block, now: at(17, 59) }), input({ block, now: at(18, 0) })), false);
  // midnight: the new day goes back to Planifier
  assert.equal(autoChange(input({ now: at(23, 59) }), input({ now: new Date(2026, 10, 17, 0, 0) })), true);
});

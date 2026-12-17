import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import type { BriefQuestion } from "../types.ts";
import { answerRel, readAnswers } from "../projectcreate.ts";
import { briefSection } from "../briefoptions.ts";
import { rev } from "../vaultwrite.ts";

/**
 * Plan step 2 (8c): the question of the newest Manager brief (`## Question` of
 * Superviseur/daily/brief-AAAA-MM-JJ.md) and the answers already written in
 * Superviseur/reponses/AAAA-MM-JJ.md (same day as the brief, so an answer matches its question).
 * Read with the kanban; the text stays in memory (the page shows it, nothing is logged).
 */
export function readBriefQuestion(vault = config.vault): BriefQuestion | null {
  let name: string | undefined;
  try {
    name = readdirSync(join(vault, "Superviseur", "daily"))
      .filter((n) => /^brief-\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .sort()
      .pop();
  } catch {
    return null;
  }
  if (!name) return null;
  const file = `Superviseur/daily/${name}`;
  let text: string;
  try {
    text = readFileSync(join(vault, file), "utf8").normalize("NFC");
  } catch {
    return null;
  }
  const section = briefSection(text);
  if (!section) return null;
  const day = name.slice(6, 16);
  let answers: BriefQuestion["answers"] = [];
  try {
    answers = readAnswers(readFileSync(join(vault, answerRel(day)), "utf8").normalize("NFC"));
  } catch {
    /* not answered yet */
  }
  return { day, file, rev: rev(text), question: section.question, options: section.options, answers };
}

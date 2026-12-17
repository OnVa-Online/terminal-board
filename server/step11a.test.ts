import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Step 11a (28/11): free notes « j'ai fait X » at the end of the project journal. Throwaway vault, its own git repo.
const vault = mkdtempSync(join(tmpdir(), "tb-vault11a-"));
process.env.TB_VAULT = vault;
process.env.TB_DATA_DIR = mkdtempSync(join(tmpdir(), "tb-data11a-"));

const { Board } = await import("./state.ts");
const { localDay } = await import("./collectors/history.ts");
const { readKanbanFiles } = await import("./collectors/kanban.ts");
const { askAfterBlock, defaultNoteProject, noteProjects, ASK_AFTER_BLOCK_MS } = await import("../web/src/notes.ts");

const git = (...args: string[]) => execFileSync("git", args, { cwd: vault, encoding: "utf8" }).replace(/\n$/, "");
const put = (rel: string, text: string) => {
  mkdirSync(join(vault, rel, ".."), { recursive: true });
  writeFileSync(join(vault, rel), text);
};
const read = (rel: string) => readFileSync(join(vault, rel), "utf8");
const today = localDay();

const JOURNAL = "Projects/Mairie de Val-Fleuri/Journal Mairie de Val-Fleuri.md";
put("CLAUDE.md", "# Vault\n\n## Projets\n\n**Agence**\n- `Mairie de Val-Fleuri/` — [[Mairie de Val-Fleuri]] : client.\n");
put("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md", "---\ndate: 2026-10-01\nproject: Mairie de Val-Fleuri\nstatut: actif\n---\n\n# Mairie\n\n## Tâches\n\n- [ ] Appeler\n");
put(JOURNAL, "---\ndate: 2026-11-13\nproject: Mairie de Val-Fleuri\nsource: claude-code\ntags: []\n---\n\n# Journal\n\n- 2026-11-12 — fait : ancienne (claude-code)\n");
put("Projects/Sans Journal/Sans Journal.md", "---\ndate: 2026-10-01\nproject: Sans Journal\n---\n\n# Sans Journal\n");
put("Projects/Fini/Fini.md", "---\ndate: 2026-10-01\nproject: Fini\nstatut: clos\n---\n\n# Fini\n");
put("Projects/Fini/Journal Fini.md", "---\ndate: 2026-10-01\n---\n\n# Journal Fini\n");
mkdirSync(join(vault, "Superviseur"), { recursive: true });
git("init", "-q");
git("config", "user.email", "test@example.invalid");
git("config", "user.name", "Test");
git("add", "CLAUDE.md", "Projects");
git("commit", "-q", "-m", "init");

const newBoard = () => new Board(async () => ({ ok: true, running: true, terminals: [] }) as never);
const cards = () => readKanbanFiles(vault).cards;

test("noteProjects: a journal and not closed, Focus first", () => {
  const names = noteProjects(cards()).map((c) => c.name);
  assert.deepEqual(names, ["Mairie de Val-Fleuri"]);
});

test("defaultNoteProject: running block, then last block, then the first of the list", () => {
  const projects = cards();
  const intent = (current: string | null, last: string | null) =>
    ({
      intent: {
        current: current ? { project: current } : null,
        last: last ? { project: last, end: new Date().toISOString() } : null,
      },
    }) as never;
  assert.equal(defaultNoteProject({ projects, concentration: intent(null, null) }), "Mairie de Val-Fleuri");
  assert.equal(defaultNoteProject({ projects, concentration: intent("Mairie de Val-Fleuri", null) }), "Mairie de Val-Fleuri");
  // A project without a journal is never offered.
  assert.equal(defaultNoteProject({ projects, concentration: intent("Sans Journal", "Sans Journal") }), "Mairie de Val-Fleuri");
  assert.equal(defaultNoteProject({ projects: [], concentration: null as never }), null);
});

test("askAfterBlock: once per block, within 3 h, only for a project with a journal", () => {
  const projects = cards();
  const now = new Date("2026-11-30T15:00:00");
  const last = (project: string, minutesAgo: number) => ({ project, start: "", end: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), planned: 50, on: 40, off: 0, none: 0, timeUp: true });
  assert.equal(askAfterBlock(null, now, null, projects), false);
  const l = last("Mairie de Val-Fleuri", 5);
  assert.equal(askAfterBlock(l, now, null, projects), true);
  assert.equal(askAfterBlock(l, now, l.end, projects), false, "answered or skipped on this device");
  assert.equal(askAfterBlock(last("Mairie de Val-Fleuri", ASK_AFTER_BLOCK_MS / 60_000), now, null, projects), false, "too old");
  assert.equal(askAfterBlock(last("Mairie de Val-Fleuri", -1), now, null, projects), false, "end in the future");
  assert.equal(askAfterBlock(last("Sans Journal", 5), now, null, projects), false);
});

test("addNote: one « fait » line at the end of the journal, journal-board line, one [board] commit", async () => {
  const b = newBoard();
  const res = await b.addNote("Mairie de Val-Fleuri", "  - [x] Appelé la secrétaire\npour   le devis  ");
  assert.equal(res.ok, true, JSON.stringify(res));
  const j = read(JOURNAL);
  assert.ok(j.endsWith(`- 2026-11-12 — fait : ancienne (claude-code)\n- ${today} — fait : Appelé la secrétaire pour le devis (board)\n`), j);
  assert.match(read("Superviseur/journal-board.md"), /Mairie de Val-Fleuri : noté « Appelé la secrétaire pour le devis » → journal/);
  assert.match(git("log", "-1", "--format=%s"), /^\[board\] Mairie de Val-Fleuri : noté/);
  const files = git("-c", "core.quotepath=false", "show", "--name-only", "--format=", "HEAD").split("\n").sort();
  assert.deepEqual(files, [JOURNAL, "Superviseur/journal-board.md"]);
  // The entry note is untouched.
  assert.match(read("Projects/Mairie de Val-Fleuri/Mairie de Val-Fleuri.md"), /- \[ \] Appeler\n$/);
});

test("addNote: long text cut, refusals write nothing", async () => {
  const b = newBoard();
  const before = git("rev-parse", "HEAD");
  assert.equal((await b.addNote("Mairie de Val-Fleuri", "   ")).ok, false);
  assert.equal((await b.addNote("Mairie de Val-Fleuri", "- [ ] ")).ok, false);
  const nj = await b.addNote("Sans Journal", "texte");
  assert.equal(nj.ok, false);
  assert.equal(!nj.ok && nj.error, "no-journal");
  const unknown = await b.addNote("Inconnu", "texte");
  assert.equal(!unknown.ok && unknown.status, 404);
  assert.equal(git("rev-parse", "HEAD"), before);
  const long = await b.addNote("Mairie de Val-Fleuri", "x".repeat(500));
  assert.equal(long.ok, true);
  const lastLine = read(JOURNAL).trimEnd().split("\n").pop()!;
  assert.equal(lastLine, `- ${today} — fait : ${"x".repeat(299)}… (board)`);
});

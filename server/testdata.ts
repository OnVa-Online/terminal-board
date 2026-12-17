import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Imported first by tests that run the board (`tick`): a throwaway ~/.terminal-board, set before
 * config.ts is evaluated, so that no test writes the real time, history or token day files.
 */
process.env.TB_DATA_DIR ??= mkdtempSync(join(tmpdir(), "tb-data-"));

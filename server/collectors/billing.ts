import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config, paths } from "../config.ts";
import { localDay } from "./history.ts";
import type { BillingDoc, BillingState, InvoiceStatus, QuoteStatus } from "../types.ts";

/**
 * Step 5: quotes and invoices.
 * - Status from the register of the vault (TB_REGISTER, default `registre-devis-factures.md` at the vault root), kept by
 *   the user and the devis / quotation / facture / invoice skills: « Signé », « Payée ».
 * - The billing folder (TB_BILLING: Devis|Factures/<Client>/) gives file names only:
 *   a PDF is never opened (that would download it). Only OVO numbers count; `Invoice_*` files are not in the register.
 * - No amounts anywhere: they stay in the PDFs.
 */

const nfc = (s: string) => s.normalize("NFC");
const pad = (n: number) => String(n).padStart(2, "0");

/** First JJ/MM/AAAA (or MM/AAAA) of a cell → YYYY-MM-DD (or YYYY-MM). */
export function parseDay(cell: string | null): string | null {
  if (!cell) return null;
  const d = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(cell);
  if (d) return `${d[3]}-${pad(Number(d[2]))}-${pad(Number(d[1]))}`;
  const m = /(?:^|\D)(\d{1,2})\/(\d{4})(?:\D|$)/.exec(cell);
  return m ? `${m[2]}-${pad(Number(m[1]))}` : null;
}

/** `?`, `—`, `-` and empty cells carry no value. */
const value = (cell: string | undefined): string | null => {
  const v = cell?.trim() ?? "";
  return v === "" || v === "?" || v === "—" || v === "–" || v === "-" ? null : v;
};
const isNone = (cell: string | undefined) => ["—", "–", "-"].includes(cell?.trim() ?? "");
const yes = (cell: string | undefined) => !!cell && (/^oui\b/i.test(cell.trim()) || /\d{1,2}\/\d{1,2}\/\d{4}/.test(cell));

export type RegisterRow = Record<string, string>;

/** Markdown tables under "## <title>": header cells → row values. */
export function parseTables(md: string): Map<string, RegisterRow[]> {
  const out = new Map<string, RegisterRow[]>();
  let section = "";
  let header: string[] | null = null;
  for (const line of nfc(md).split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      section = h[1];
      header = null;
      continue;
    }
    if (!line.trim().startsWith("|")) {
      header = null;
      continue;
    }
    const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (!header) {
      header = cells;
      continue;
    }
    const row: RegisterRow = {};
    header.forEach((k, i) => (row[k] = cells[i] ?? ""));
    out.set(section, [...(out.get(section) ?? []), row]);
  }
  return out;
}

const cell = (row: RegisterRow, ...keys: string[]) => {
  for (const k of keys) if (k in row) return row[k];
  return undefined;
};

export function quoteStatus(row: RegisterRow): { status: QuoteStatus; doneDay: string | null } {
  const signed = cell(row, "Signé");
  if (value(cell(row, "Facture"))) return { status: "invoiced", doneDay: parseDay(signed ?? null) };
  if (yes(signed)) return { status: "signed", doneDay: parseDay(signed ?? null) };
  if (isNone(signed)) return { status: "dropped", doneDay: null };
  if (/attente/i.test(signed ?? "")) return { status: "pending", doneDay: null };
  return { status: value(cell(row, "Envoyé")) ? "pending" : "draft", doneDay: null };
}

export function invoiceStatus(row: RegisterRow): { status: InvoiceStatus; doneDay: string | null } {
  const paid = cell(row, "Payée", "Payé");
  return yes(paid) ? { status: "paid", doneDay: parseDay(paid ?? null) } : { status: "unpaid", doneDay: null };
}

const NUMBER = /^((?:FACT-)?OVO-\d{4}-\d{3})/;

export type DriveDoc = { number: string; kind: "quote" | "invoice"; folder: string };

/** OVO-numbered files of Devis/<Client>/ and Factures/<Client>/ (names only, one level down). */
export function listDriveDocs(root = config.billingDir): DriveDoc[] {
  const out: DriveDoc[] = [];
  for (const [sub, kind] of [["Devis", "quote"], ["Factures", "invoice"]] as const) {
    let clients: string[] = [];
    try {
      clients = readdirSync(join(root, sub), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      continue;
    }
    for (const folder of clients) {
      let names: string[] = [];
      try {
        names = readdirSync(join(root, sub, folder));
      } catch {
        continue;
      }
      for (const n of names) {
        const m = NUMBER.exec(nfc(n));
        if (!m) continue;
        const isInvoice = m[1].startsWith("FACT-");
        if (isInvoice !== (kind === "invoice")) continue;
        if (!out.some((d) => d.number === m[1])) out.push({ number: m[1], kind, folder: nfc(folder) });
      }
    }
  }
  return out;
}

/** Client name (register) or Drive folder → vault project: config `clients`, else the same name as a project. */
export function clientProject(client: string, names: string[], manual: Map<string, string>): string | null {
  const c = nfc(client).trim();
  const fromConfig = manual.get(c.toLowerCase());
  if (fromConfig) return fromConfig;
  return names.find((n) => n.toLowerCase() === c.toLowerCase()) ?? null;
}

export function loadClientMap(file = paths.projectsConfig): Map<string, string> {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { clients?: { name?: unknown; project?: unknown }[] };
    return new Map(
      (raw.clients ?? [])
        .filter((c): c is { name: string; project: string } => typeof c.name === "string" && typeof c.project === "string")
        .map((c) => [nfc(c.name).trim().toLowerCase(), nfc(c.project)]),
    );
  } catch {
    return new Map();
  }
}

const daysBetween = (fromDay: string, today: string) => {
  const [y1, m1, d1] = fromDay.split("-").map(Number);
  const [y2, m2, d2] = today.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1 || 1)) / 86_400_000);
};

const OPEN = new Set(["pending", "draft", "unpaid"]);

export function buildBilling(
  register: string | null,
  drive: DriveDoc[],
  names: string[],
  manual: Map<string, string>,
  now = new Date(),
  termDays = config.paymentTermDays,
): BillingState {
  const today = localDay(now);
  const tables = register ? parseTables(register) : new Map<string, RegisterRow[]>();
  const docs = new Map<string, BillingDoc>();
  const onDrive = new Map(drive.map((d) => [d.number, d]));
  const add = (kind: BillingDoc["kind"], row: RegisterRow) => {
    const number = cell(row, "N°", "N", "Numéro")?.trim() ?? "";
    if (!NUMBER.test(number)) return;
    const client = cell(row, "Client")?.trim() || onDrive.get(number)?.folder || "?";
    const sent = value(cell(row, "Envoyé", "Envoi / dépôt", "Envoi"));
    const issued = parseDay(value(cell(row, kind === "quote" ? "Émis" : "Émise", "Émis", "Émise")));
    const { status, doneDay } = kind === "quote" ? quoteStatus(row) : invoiceStatus(row);
    docs.set(number, {
      kind,
      number,
      client,
      project: clientProject(client, names, manual) ?? (onDrive.get(number) ? clientProject(onDrive.get(number)!.folder, names, manual) : null),
      issued,
      sent,
      sentDay: parseDay(sent),
      status,
      doneDay,
      linked: value(cell(row, kind === "quote" ? "Facture" : "Devis")),
      age: null,
      late: false,
      onDrive: onDrive.has(number),
      inRegister: true,
      note: value(cell(row, "Note")),
    });
  };
  for (const [section, rows] of tables) {
    const kind = /^devis/i.test(section) ? "quote" : /^factures?/i.test(section) ? "invoice" : null;
    if (kind) for (const r of rows) add(kind, r);
  }
  for (const d of drive) {
    if (docs.has(d.number)) continue;
    docs.set(d.number, {
      kind: d.kind,
      number: d.number,
      client: d.folder,
      project: clientProject(d.folder, names, manual),
      issued: null,
      sent: null,
      sentDay: null,
      status: d.kind === "quote" ? "draft" : "unpaid",
      doneDay: null,
      linked: null,
      age: null,
      late: false,
      onDrive: true,
      inRegister: false,
      note: null,
    });
  }
  const out = [...docs.values()].map((d) => {
    if (!OPEN.has(d.status)) return d;
    const from = d.sentDay ?? (d.issued && d.issued.length === 10 ? d.issued : null);
    const age = from ? daysBetween(from, today) : null;
    return { ...d, age, late: d.kind === "invoice" && age !== null && age > termDays };
  });
  out.sort((a, b) => a.number.localeCompare(b.number));
  return { ok: true, error: null, register: tables.size > 0, termDays, docs: out };
}

export const emptyBilling = (error: string | null = "starting"): BillingState => ({ ok: false, error, register: false, termDays: config.paymentTermDays, docs: [] });

export function readBilling(names: string[], now = new Date()): BillingState {
  let register: string | null = null;
  try {
    register = readFileSync(paths.register, "utf8");
  } catch {
    /* no register: Drive names only */
  }
  try {
    const state = buildBilling(register, listDriveDocs(), names, loadClientMap(), now);
    if (!register) return { ...state, error: "no-register" };
    return state;
  } catch (e) {
    return emptyBilling((e as Error).message);
  }
}

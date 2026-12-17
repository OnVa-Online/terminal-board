import type { AgendaEvent, BillingDoc, BillingState } from "../../../server/types.ts";
import { hhmm } from "../format.ts";
import { addDays, dayKey } from "../dayplan.ts";

const pad = (n: number) => String(n).padStart(2, "0");

/** "10:00–12:00", "journée". */
export function eventTime(e: AgendaEvent): string {
  if (e.allDay) return "journée";
  const s = hhmm(new Date(e.start));
  return e.end ? `${s}–${hhmm(new Date(e.end))}` : s;
}

/** "aujourd'hui", "demain", "lun. 10/11". */
export function dayLabel(day: string, now: Date): string {
  if (day === dayKey(now)) return "aujourd'hui";
  if (day === dayKey(addDays(now, 1))) return "demain";
  const [y, m, d] = day.split("-").map(Number);
  const wd = new Date(y, m - 1, d).toLocaleDateString("fr-FR", { weekday: "short" });
  return `${wd} ${pad(d)}/${pad(m)}`;
}

const isPast = (e: AgendaEvent, now: Date) => !e.allDay && !!e.end && new Date(e.end) <= now;
const isNow = (e: AgendaEvent, now: Date) => !e.allDay && new Date(e.start) <= now && (!e.end || new Date(e.end) > now);

export function EventRow({ e, now }: { e: AgendaEvent; now: Date }) {
  const cls = isNow(e, now) ? "now" : isPast(e, now) ? "past" : "";
  return (
    <li className={cls}>
      <span>
        <span className="etime">{eventTime(e)}</span>
        {e.title}
        {e.project && <span className="tag">{e.project}</span>}
        {isNow(e, now) && <span className="tag warn">en cours</span>}
      </span>
    </li>
  );
}

export const AGENDA_ERROR: Record<string, string> = {
  "no-calendar": "base de l'app Calendrier introuvable",
  denied: "lecture refusée par macOS : le serveur doit être lancé depuis Ghostty",
  unreadable: "base de l'app Calendrier illisible",
};

const shortDay = (day: string | null) => {
  if (!day) return null;
  const [y, m, d] = day.split("-");
  return d ? `${d}/${m}` : `${m}/${y}`;
};

/** One line for an open document: "Facture FACT-OVO-2026-003 · Chorus 12/10 · paiement non noté · 25 j". */
export function billingLine(d: BillingDoc): { text: string; late: boolean } {
  const kind = d.kind === "quote" ? "Devis" : "Facture";
  const parts = [`${kind} ${d.number}`];
  if (d.sent) parts.push(d.sentDay ? d.sent.replace(/\d{1,2}\/\d{1,2}\/\d{4}/, shortDay(d.sentDay)!) : d.sent);
  if (d.kind === "quote") parts.push(d.status === "pending" ? "attend la signature" : "envoi non noté");
  else parts.push("paiement non noté");
  if (d.age !== null) parts.push(`${d.age} j`);
  if (!d.inRegister) parts.push("absent du registre");
  return { text: parts.join(" · "), late: d.late };
}

export const isOpenDoc = (d: BillingDoc) => d.status === "pending" || d.status === "draft" || d.status === "unpaid";

/** "Devis et factures": open quotes and invoices without a payment noted (register of the vault, file names of the Drive). */
export function Billing({ billing }: { billing: BillingState }) {
  const open = billing.docs.filter(isOpenDoc);
  const quotes = open.filter((d) => d.kind === "quote");
  const invoices = open.filter((d) => d.kind === "invoice");
  const late = invoices.filter((d) => d.late).length;
  const missing = billing.docs.filter((d) => !d.inRegister).length;
  return (
    <div className="week billing">
      <div className="week-head">
        <h3>Devis et factures</h3>
        <div className="week-totals">
          <span>
            <b>{quotes.length}</b> devis en attente
          </span>
          <span>
            <b>{invoices.length}</b> facture{invoices.length > 1 ? "s" : ""} sans paiement noté
          </span>
          {late > 0 && (
            <span className="late">
              <b>{late}</b> au-delà de {billing.termDays} j
            </span>
          )}
        </div>
      </div>
      {!billing.ok ? (
        <p className="empty">{billing.error === "starting" ? "Lecture du registre…" : `Non lu (${billing.error})`}</p>
      ) : open.length ? (
        <ul className="list">
          {open.map((d) => {
            const l = billingLine(d);
            return (
              <li key={d.number} className={l.late ? "late" : ""}>
                <span>
                  <b>{d.project ?? d.client}</b>
                  {" · "}
                  {l.text}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="empty">Rien en attente.</p>
      )}
      <p className="knote">
        Statuts lus dans le registre du vault, documents dans le dossier de facturation (TB_BILLING). Un paiement non noté n'est pas forcément un impayé : dater « Payée »
        dans le registre.
        {!billing.register && " Registre introuvable : seuls les noms de fichiers sont lus."}
        {missing > 0 && ` ${missing} document${missing > 1 ? "s" : ""} du Drive absent${missing > 1 ? "s" : ""} du registre.`}
      </p>
    </div>
  );
}

import type { BoardState, Terminal } from "../../../server/types.ts";
import { AGENT_LABEL } from "../../../server/types.ts";
import { hhmm, minutes, when } from "../format.ts";
import type { View } from "../views.ts";
import { useFocus } from "./TerminalCard.tsx";
import { ReminderPill } from "./Reminders.tsx";
import { pillOf } from "../../../server/reminders.ts";

function WaitingRow({ t, now, frozen }: { t: Terminal; now: Date; frozen: boolean }) {
  const { focus, error, pending } = useFocus(t.id);
  const at = when(t.since, now);
  return (
    <div className="strip-row wait">
      <i className="ico wait" aria-hidden="true" />
      <p>
        <b>{t.project ?? "hors projet"}</b> · {AGENT_LABEL[t.agent]} t'attend{at ? ` depuis ${at}` : ""}
        {error && <span className="err"> · {error}</span>}
      </p>
      <button type="button" className="btn small" onClick={focus} disabled={pending || frozen}>
        {pending ? "…" : "Aller au terminal →"}
      </button>
    </div>
  );
}

/**
 * Sticky band under the tabs, in every view (plan step 9): a session that waits, a drift, the block in
 * progress (not in Faire, where it is shown in full). Renders nothing when it has nothing to say.
 */
export function Strip({ state, view, now, frozen, onOpen }: { state: BoardState; view: View; now: Date; frozen: boolean; onOpen: (v: View) => void }) {
  const waiting = state.terminals.filter((t) => t.agent !== "none" && (t.state === "waiting" || t.state === "other"));
  const cur = state.concentration?.intent.current ?? null;
  const rem = state.reminders;
  const todo = !!rem?.items.length && !!pillOf(rem.items, now, !!cur, state.concentration?.intent.last?.end ?? null, { lateMs: rem.lateMinutes * 60_000, afterBlockMs: rem.afterBlockMinutes * 60_000 });
  if (!waiting.length && !cur && !todo) return null;
  const left = cur?.endsAt ? Math.max(0, Math.ceil((Date.parse(cur.endsAt) - now.getTime()) / 60_000)) : null;
  return (
    <div className="strip" role="status">
      {waiting.map((t) => (
        <WaitingRow key={t.id} t={t} now={now} frozen={frozen} />
      ))}
      {cur?.drift && (
        <div className="strip-row drift-row">
          <p>
            <b>Dérive</b> : tu es sur {cur.drift.project} depuis {minutes(cur.drift.minutes)}. Retour à <b>{cur.project}</b> ?
          </p>
        </div>
      )}
      {todo && <ReminderPill state={state} now={now} />}
      {cur && view !== "faire" && (
        <div className="strip-row moment-row">
          <i className="ico focusmark" aria-hidden="true" />
          <p>
            Projet du moment : <b>{cur.project}</b> ·{" "}
            {cur.endsAt ? `jusqu'à ${hhmm(new Date(cur.endsAt))} (reste ${minutes(left ?? 0)})` : "jusqu'au soir"}
          </p>
          <button type="button" className="link" onClick={() => onOpen("faire")}>
            Faire →
          </button>
        </div>
      )}
    </div>
  );
}

/** Tab counter of Terminaux: sessions with an agent, orange when one waits. */
export const sessionCount = (terminals: Terminal[]) => terminals.filter((t) => t.agent !== "none").length;


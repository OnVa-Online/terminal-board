import type { BoardState, Reminder } from "../../../server/types.ts";
import { dueReminders, isSnoozed, pillOf, reminderSince, snoozeLabel, validatedLabel } from "../../../server/reminders.ts";
import { postJson, plain, useWriteNote, type WriteNote } from "./Write.tsx";
import { useTaskRun } from "./Tasks.tsx";

/**
 * Step 10d: the reminder of the tasks validated by a click (a proposal, an option of the question) and still open.
 * `ReminderPill` is the row of the sticky band (every view, the phone included); `ReminderBand` is what its link opens
 * in Faire. Both only read the state: « Fait » is the task action of 8b, « Plus tard » is kept in ~/.terminal-board.
 */

const lateMs = (s: BoardState) => (s.reminders?.lateMinutes ?? 120) * 60_000;
const afterBlockMs = (s: BoardState) => (s.reminders?.afterBlockMinutes ?? 15) * 60_000;
const laterHour = (s: BoardState) => s.reminders?.laterHour ?? 14;

/** « Plus tard · 14 h » (only while it is before) and « Demain ». */
function LaterButtons({ r, now, hour, onResult }: { r: Reminder; now: Date; hour: number; onResult?: (n: WriteNote) => void }) {
  const go = async (when: "today" | "tomorrow") => {
    const res = await postJson("/api/reminders/later", { id: r.id, when });
    onResult?.(res);
  };
  const today = now.getHours() * 60 + now.getMinutes() < hour * 60;
  return (
    <>
      {today && (
        <button type="button" className="link" onClick={() => void go("today")}>
          Plus tard · {hour} h
        </button>
      )}
      <button type="button" className="link" onClick={() => void go("tomorrow")}>
        Demain
      </button>
    </>
  );
}

/** Row of the sticky band: nothing during a block, nothing when no validated task is due. */
export function ReminderPill({ state, now }: { state: BoardState; now: Date }) {
  const rem = state.reminders;
  if (!rem?.items.length) return null;
  const cur = state.concentration?.intent.current ?? null;
  const pill = pillOf(rem.items, now, !!cur, state.concentration?.intent.last?.end ?? null, { lateMs: lateMs(state), afterBlockMs: afterBlockMs(state) });
  if (!pill) return null;
  const r = pill.reminder;
  return (
    <div className={`strip-row todo-row${pill.late ? " late" : ""}`}>
      <p>
        <b>{pill.next ? "Prochaine" : "À faire"}</b> {pill.next ? ": " : "· "}
        <a className="rtext" href="#rappel" title={`${r.project} · ${plain(r.text)}`}>
          {plain(r.text)}
        </a>
        {pill.next ? " ?" : ""}
        <span className="rmeta">
          {" "}
          · {r.project} · {validatedLabel(r.at, now)}
          {pill.more > 0 && <> · + {pill.more}</>}
        </span>
      </p>
      <span className="ract">
        <LaterButtons r={r} now={now} hour={laterHour(state)} />
      </span>
    </div>
  );
}

function ReminderRow({ r, state, now, onResult }: { r: Reminder; state: BoardState; now: Date; onResult: (n: WriteNote) => void }) {
  const p = state.projects.find((x) => x.name === r.project) ?? null;
  const t = p?.tasks?.find((x) => x.text === r.text && x.waiting === null) ?? null;
  const { busy, run } = useTaskRun(p!, onResult);
  const snoozed = isSnoozed(r, now);
  const late = !snoozed && now.getTime() - reminderSince(r) >= lateMs(state);
  return (
    <li className={`${late ? "late" : ""}${snoozed ? " snoozed" : ""}`}>
      <div className="rbody">
        <p className="ttext">{plain(r.text)}</p>
        <p className="rmeta">
          {r.project} · {validatedLabel(r.at, now)}
          {snoozed && r.snoozeUntil && <> · {snoozeLabel(r.snoozeUntil, now)}</>}
        </p>
      </div>
      <div className="ract">
        {p && t && (
          <button type="button" className="btn small" disabled={busy || t.multiline || !p.journal} title={p.journal ? "Fait : la tâche passe au journal du projet" : "Pas de journal du projet : à cocher dans Obsidian"} onClick={() => void run({ action: "done", line: t.line })}>
            Fait
          </button>
        )}
        {!snoozed && <LaterButtons r={r} now={now} hour={laterHour(state)} onResult={onResult} />}
      </div>
    </li>
  );
}

/** Faire without a block: the validated tasks, the ones due first. Rendered nothing when there is none. */
export function ReminderBand({ state, now }: { state: BoardState; now: Date }) {
  const [note, onResult] = useWriteNote();
  const items = state.reminders?.items ?? [];
  if (!items.length) return null;
  const due = dueReminders(items, now);
  const rest = items.filter((r) => isSnoozed(r, now));
  return (
    <section className="band band-remind" id="tb-rappel">
      <div className="band-head">
        <h2>À faire</h2>
        <p>Tâches que tu as validées d'un clic, encore ouvertes</p>
      </div>
      {note && (
        <p className={`wnote${note.ok ? "" : " err"}`} role="status">
          {note.text}
        </p>
      )}
      <ol className="rlist">
        {[...due, ...rest].map((r) => (
          <ReminderRow key={r.id} r={r} state={state} now={now} onResult={onResult} />
        ))}
      </ol>
    </section>
  );
}

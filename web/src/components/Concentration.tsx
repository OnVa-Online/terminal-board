import { useState } from "react";
import type { ConcentrationState, IntentState, ProjectCard, SwitchStats } from "../../../server/types.ts";
import { hhmm, minutes } from "../format.ts";
import { useNotifyPermission } from "../notify.ts";

const DAY = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const dayName = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return DAY[new Date(y, m - 1, d).getDay()];
};

async function send(method: "POST" | "DELETE", body?: unknown): Promise<string | null> {
  try {
    const res = await fetch("/api/intent", {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.ok ? null : "Le serveur a refusé.";
  } catch {
    return "Serveur injoignable.";
  }
}

const durationLabel = (m: number | null, away = false) => (m === null ? (away ? "Jusqu'à l'arrêt" : "Jusqu'au soir") : minutes(m));

/** Project picker: Focus projects first, then the others still open. */
export function Chooser({ projects, intent, onDone, onStarted }: { projects: ProjectCard[]; intent: IntentState; onDone?: () => void; onStarted?: () => void }) {
  const open = projects.filter((p) => p.column !== "closed");
  const focus = open.filter((p) => p.column === "focus");
  const others = open.filter((p) => p.column !== "focus").sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const [project, setProject] = useState(intent.current?.project ?? focus[0]?.name ?? others[0]?.name ?? "");
  const [length, setLength] = useState<number | null>(intent.durations[1] ?? intent.durations[0] ?? null);
  const [away, setAway] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!open.length) return <p className="empty">Aucun projet lu dans le vault.</p>;
  const go = async () => {
    setBusy(true);
    const e = await startBlock(project, length, away);
    setBusy(false);
    setErr(e);
    if (!e) {
      onDone?.();
      onStarted?.();
    }
  };
  return (
    <div className="chooser">
      <label className="sr" htmlFor="intent-project">
        Projet
      </label>
      <select id="intent-project" value={project} onChange={(e) => setProject(e.target.value)}>
        {focus.length > 0 && (
          <optgroup label="Focus">
            {focus.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </optgroup>
        )}
        <optgroup label={focus.length ? "Hors Focus" : "Projets"}>
          {others.map((p) => (
            <option key={p.name}>{p.name}</option>
          ))}
        </optgroup>
      </select>
      <div className="filters lengths" role="group" aria-label="Durée">
        {[...intent.durations, null].map((m) => (
          <button key={String(m)} type="button" className="chip" aria-pressed={length === m} onClick={() => setLength(m)}>
            {durationLabel(m, away)}
          </button>
        ))}
      </div>
      <label className="awaybox">
        <input type="checkbox" checked={away} onChange={(e) => setAway(e.target.checked)} /> Hors Mac
        <small>{away ? "le temps compte même loin du Mac (4 h au plus sans durée)" : ""}</small>
      </label>
      <div className="chooser-go">
        <button type="button" className="btn" disabled={busy || !project} onClick={go}>
          Commencer
        </button>
        {onDone && (
          <button type="button" className="link" onClick={onDone}>
            Annuler
          </button>
        )}
      </div>
      {err && <p className="err">{err}</p>}
    </div>
  );
}

/** On the project / elsewhere / no project, as one stacked bar with its legend. */
function Split({ on, off, none }: { on: number; off: number; none: number }) {
  const total = on + off + none;
  const parts = [
    { k: "on", n: on, label: "sur le projet" },
    { k: "off", n: off, label: "ailleurs" },
    { k: "none", n: none, label: "hors projet" },
  ];
  return (
    <div className="split">
      {total > 0 && (
        <div className="split-bar" role="img" aria-label={parts.map((p) => `${minutes(p.n)} ${p.label}`).join(", ")}>
          {parts
            .filter((p) => p.n > 0)
            .map((p) => (
              <i key={p.k} className={p.k} style={{ flexGrow: p.n }} title={`${minutes(p.n)} ${p.label}`} />
            ))}
        </div>
      )}
      <p className="legend">
        {parts.map((p) => (
          <span key={p.k}>
            <i className={p.k} aria-hidden="true" />
            <b>{minutes(p.n)}</b> {p.label}
          </span>
        ))}
      </p>
    </div>
  );
}

/** Start a block on `project` for `minutes` (null = until the evening). Returns an error text, or null. */
/** 11b: `away` = block « hors Mac » (counted from its start and end, no drift). */
export const startBlock = (project: string, minutes: number | null, away = false) => send("POST", away ? { project, minutes, away } : { project, minutes });

/** Ends the block of the moment (DELETE /api/intent). Returns an error text, or null. */
export const endBlock = () => send("DELETE");

/** Gauge of a timed block (none for « jusqu'au soir »): elapsed share of the planned length. */
function Gauge({ startedAt, endsAt, now }: { startedAt: string; endsAt: string | null; now: Date }) {
  if (!endsAt) return null;
  const total = Date.parse(endsAt) - Date.parse(startedAt);
  if (!(total > 0)) return null;
  const done = Math.min(100, Math.max(0, Math.round(((now.getTime() - Date.parse(startedAt)) / total) * 100)));
  return (
    <div className="gauge" role="progressbar" aria-label="Avancement du bloc" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done}>
      <i style={{ width: `${done}%` }} />
    </div>
  );
}

/** "Projet du moment". `onChange` / `onEnded` (plan step 9): "Changer" opens Planifier, "Terminer" opens Bilan. */
export function Intent({ intent, projects, now, onChange, onEnded, onStarted }: { intent: IntentState; projects: ProjectCard[]; now: Date; onChange?: () => void; onEnded?: () => void; onStarted?: () => void }) {
  const [changing, setChanging] = useState(false);
  const c = intent.current;
  const last = intent.last;
  return (
    <div>
      <h3 className="sub-h">Projet du moment</h3>
      {c && !changing ? (
        <div className={`moment${c.drift ? " drifting" : ""}`}>
          <p className="moment-name">{c.project}</p>
          <p className="front-meta">
            <span>
              {c.endsAt
                ? `jusqu'à ${hhmm(new Date(c.endsAt))} · reste ${minutes(Math.max(0, Math.ceil((Date.parse(c.endsAt) - now.getTime()) / 60_000)))}`
                : "jusqu'au soir"}
            </span>
            {!c.inFocus && <span className="tag warn">hors Focus</span>}
          </p>
          {c.drift && (
            <p className="drift" role="status">
              Dérive : tu es sur <b>{c.drift.project}</b> depuis {minutes(c.drift.minutes)}.
            </p>
          )}
          <Gauge startedAt={c.startedAt} endsAt={c.endsAt} now={now} />
          <Split on={c.on} off={c.off} none={c.none} />
          <div className="chooser-go">
            <button type="button" className="link" onClick={() => (onChange ? onChange() : setChanging(true))}>
              Changer de projet
            </button>
            <button
              type="button"
              className="link"
              onClick={async () => {
                if (!(await send("DELETE"))) onEnded?.();
              }}
            >
              Terminer le bloc
            </button>
          </div>
        </div>
      ) : (
        <Chooser projects={projects} intent={intent} onDone={c ? () => setChanging(false) : undefined} onStarted={onStarted} />
      )}
      <NotifyLine />
      {last && (
        <p className="off moment-last">
          <span>
            Dernier bloc · <b>{last.project}</b> · {minutes(last.on)} sur le projet, {minutes(last.off)} ailleurs
            {last.planned ? ` (${minutes(last.planned)} prévues)` : ""}
          </span>
          {intent.today.blocks > 1 && (
            <span>
              {intent.today.blocks} blocs aujourd'hui · {minutes(intent.today.on)} sur le projet, {minutes(intent.today.off)} ailleurs
            </span>
          )}
        </p>
      )}
    </div>
  );
}

/** Drift notifications on the Mac (browser): ask once, from a click (Firefox requires it). */
export function NotifyLine() {
  const [perm, ask] = useNotifyPermission();
  if (perm === "unsupported" || perm === "granted") return null;
  return (
    <p className="off notify-line">
      {perm === "default" ? (
        <span>
          Notification sur le Mac en cas de dérive :{" "}
          <button type="button" className="link" onClick={ask}>
            Activer
          </button>
        </span>
      ) : (
        <span>Notifications de dérive bloquées par le navigateur (cadenas de la barre d'adresse → Notifications).</span>
      )}
    </p>
  );
}

/** Columns: one per hour (or day), value on hover, a label under each. */
function Columns({ items, label }: { items: { key: string; label: string; value: number; tip: string; current?: boolean }[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="cols" role="img" aria-label={label}>
      {items.map((i) => (
        <div key={i.key} className={`col${i.current ? " current" : ""}`} title={i.tip}>
          <span className="col-plot">
            {i.value > 0 && <i style={{ height: `${Math.max(8, Math.round((i.value / max) * 100))}%` }} />}
          </span>
          <small>{i.label}</small>
        </div>
      ))}
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** Context switches of the day and the week (step 6). */
export function Switches({ switches, now }: { switches: SwitchStats; now: Date }) {
  const t = switches.today;
  const used = t.byHour.map((n, h) => (n ? h : -1)).filter((h) => h >= 0);
  const from = Math.min(8, now.getHours(), ...used);
  const to = Math.max(19, now.getHours(), ...used);
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const today = switches.week.at(-1)?.day;
  return (
    <div>
      <h3 className="sub-h">Changements de projet</h3>
      <div className="week-totals focus-totals">
        <span>
          <b>{t.switches}</b> aujourd'hui
        </span>
        {t.longest && (
          <span>
            <b>{minutes(t.longest.minutes)}</b> plus long bloc ({t.longest.project})
          </span>
        )}
        {t.current && (
          <span>
            <b>{minutes(t.current.minutes)}</b> bloc en cours ({t.current.project})
          </span>
        )}
      </div>
      {t.switches === 0 ? (
        <p className="empty">Aucun changement compté aujourd'hui.</p>
      ) : (
      <Columns
        label={`Changements par heure aujourd'hui : ${hours.map((h) => `${h} h ${t.byHour[h]}`).join(", ")}`}
        items={hours.map((h) => ({
          key: String(h),
          label: h % 2 === 0 ? `${h}` : "",
          value: t.byHour[h],
          tip: `${h} h : ${plural(t.byHour[h], "changement", "changements")}`,
          current: h === now.getHours(),
        }))}
      />
      )}
      {switches.week.length > 1 && switches.week.some((d) => d.switches > 0) && (
        <>
          <p className="cols-title">Cette semaine</p>
          <Columns
            label={`Changements par jour cette semaine : ${switches.week.map((d) => `${dayName(d.day)} ${d.switches}`).join(", ")}`}
            items={switches.week.map((d) => ({
              key: d.day,
              label: dayName(d.day),
              value: d.switches,
              tip: `${dayName(d.day)} : ${plural(d.switches, "changement", "changements")} · ${minutes(d.minutes)} comptées`,
              current: d.day === today,
            }))}
          />
        </>
      )}
      <p className="knote">
        Un changement compte quand un autre projet tient {switches.minRun} minutes de suite. Les minutes hors projet ne comptent pas, 30 minutes d'absence font une pause.
      </p>
    </div>
  );
}

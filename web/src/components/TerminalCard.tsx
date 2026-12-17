import { useState } from "react";
import { AGENT_LABEL, type Terminal } from "../../../server/types.ts";
import { ago, hoursSince, shortTty, tilde, when } from "../format.ts";
import { costLine } from "./Usage.tsx";

const STALE_HOURS = 12;
const CLOSE_HOURS = 48;

export type Tone = "wait" | "busy" | "idle" | "unknown";

export function toneOf(t: Terminal): Tone {
  if (t.state === "waiting" || t.state === "other") return "wait";
  if (t.state === "busy" || t.state === "idle") return t.state;
  return "unknown";
}

function stateLabel(t: Terminal, now: Date): string {
  const at = when(t.since, now);
  const base =
    t.state === "waiting" ? "T'attend"
    : t.state === "busy" ? "Travaille"
    : t.state === "idle" ? "Au repos"
    : t.state === "other" ? (t.rawStatus ?? "T'attend")
    : "État inconnu";
  return at ? `${base} · ${at}` : base;
}

/** "Aller au terminal": the only action of the board (focus, nothing written). */
export function useFocus(id: string) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function focus() {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/focus/${encodeURIComponent(id)}`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) setError(body.error ?? `erreur ${res.status}`);
    } catch {
      setError("serveur injoignable");
    } finally {
      setPending(false);
    }
  }
  return { focus, error, pending };
}

type Props = { t: Terminal; home: string | null; now: Date; frozen: boolean };

export function TerminalCard({ t, home, now, frozen }: Props) {
  const { focus, error, pending } = useFocus(t.id);
  const tone = toneOf(t);
  const idleHours = t.state === "idle" ? hoursSince(t.since, now) : 0;
  const stale = idleHours > STALE_HOURS;
  const a = t.activity;
  const agent = AGENT_LABEL[t.agent];

  const tags = [shortTty(t.tty)];
  if (t.remoteControl) tags.push("Remote Control");
  if (t.stateSource === "title") tags.push("état lu dans le titre");
  if (t.sessionNote) tags.push(t.sessionNote);

  return (
    <article className={["card", tone, stale ? "stale" : ""].filter(Boolean).join(" ")}>
      <div className="label on-solid">
        <span>
          <i className={`ico ${tone}`} />
          {stateLabel(t, now)}
        </span>
        <span>{agent}</span>
      </div>
      <div className="body">
        <p className="title">{t.title || t.command || "Terminal"}</p>
        {stale && (
          <span className="tag warn">
            inactive depuis {ago(idleHours)}
            {idleHours > CLOSE_HOURS ? " · à fermer ?" : ""}
          </span>
        )}
        {t.waiting && (
          <p className="waitmsg">
            {t.waiting.message ?? (t.waiting.kind === "permission_prompt" ? "Demande une autorisation" : "Attend ta réponse")}
          </p>
        )}
        {a && (a.prompt || a.reply) && (
          <div className="excerpt">
            {a.prompt && (
              <p className="prompt">
                <span className="who">Toi</span>
                {a.prompt}
              </p>
            )}
            {a.reply && (
              <p className="reply">
                <span className="who">{agent}{a.replyPartial ? " · en cours" : ""}</span>
                {a.reply}
              </p>
            )}
          </div>
        )}
        <dl className="meta">
          <dt>Projet</dt>
          <dd><b>{t.project ?? "hors projet"}</b></dd>
          {a?.model && (
            <>
              <dt>Modèle</dt>
              <dd>{a.model}</dd>
            </>
          )}
          <dt>Dossier</dt>
          <dd title={t.cwd}>{tilde(t.cwd, home)}</dd>
          {t.usage && (
            <>
              <dt>Coût API</dt>
              <dd title="Toute la session au tarif de l'API, ce que tu paierais sans abonnement">{costLine(t.usage)}</dd>
            </>
          )}
        </dl>
        {error && <p className="err">Aller au terminal : {error}</p>}
        <div className="foot">
          <span className="tag">{tags.join(" · ")}</span>
          <button className="btn" type="button" onClick={focus} disabled={pending || frozen}>
            {pending ? "…" : "Aller au terminal →"}
          </button>
        </div>
      </div>
    </article>
  );
}

/** A terminal without an agent: one line of the "Autres terminaux" list, with its focus button. */
export function OtherRow({ t, home, frozen }: { t: Terminal; home: string | null; frozen: boolean }) {
  const { focus, error, pending } = useFocus(t.id);
  return (
    <li>
      <span>
        {t.command ?? "terminal"}
        {" · "}
        <span className="mono">{tilde(t.cwd, home)}</span>
        {error && <span className="err"> · {error}</span>}
      </span>
      <span className="end">
        <span className="t">{shortTty(t.tty)}</span>
        <button className="link" type="button" onClick={focus} disabled={pending || frozen} title="Aller au terminal">
          {pending ? "…" : "Aller →"}
        </button>
      </span>
    </li>
  );
}

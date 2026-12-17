import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { BoardState, Terminal } from "../../server/types.ts";
import { OtherRow, TerminalCard, type Tone } from "./components/TerminalCard.tsx";
import { OffTerminal } from "./components/Desk.tsx";
import { Plan } from "./components/Plan.tsx";
import { Faire } from "./components/Faire.tsx";
import { Bilan } from "./components/Bilan.tsx";
import { Strip, sessionCount } from "./components/Strip.tsx";
import { VIEWS, useView } from "./views.ts";
import { useHashTarget } from "./useHashTarget.ts";
import { hhmm, tilde, when } from "./format.ts";
import { useBoard, useNow, useTheme, type Theme } from "./useBoard.ts";
import { useAudioUnlock, useBlockEndNotice, useDriftNotice } from "./notify.ts";

const byRecent = (a: Terminal, b: Terminal) => (b.since ?? "").localeCompare(a.since ?? "");

function Banner({ state, connection }: { state: BoardState | null; connection: string }) {
  if (connection === "lost") return <div className="banner">Serveur injoignable · reconnexion en cours…</div>;
  if (!state) return null;
  if (!state.ghostty.ok && state.ghostty.error !== "starting") {
    const last = state.ghostty.lastOkAt ? ` · dernier relevé ${hhmm(new Date(state.ghostty.lastOkAt))}` : "";
    return <div className="banner">Ghostty indisponible ({state.ghostty.error}){last}</div>;
  }
  if (state.ghostty.error === "not-running") return <div className="banner">Ghostty n'est pas ouvert</div>;
  return null;
}

function Band({ area, tone, title, note, count, children }: { area: string; tone: Tone; title: string; note: string; count: number; children: ReactNode }) {
  return (
    <section className={`band band-${area}`}>
      <div className="band-head">
        <i className={`ico big ${tone}`} />
        <h2>{title}</h2>
        <span className="n">{count}</span>
        <p>{note}</p>
      </div>
      <div className="cards">{children}</div>
    </section>
  );
}

/** Footer: ntfy alerts on or off (step 5). The topic never reaches the page. */
function alertsLabel(state: BoardState | null): string {
  const a = state?.alerts;
  if (!a || a.error === "starting") return "Alertes ntfy : …";
  if (!a.enabled && a.error === "disabled") return "Alertes ntfy coupées (TB_NTFY=1 pour les activer)";
  if (!a.enabled && a.error === "invalid-topic") return "Alertes ntfy coupées (sujet invalide : lettres, chiffres, - et _, 64 au plus)";
  if (!a.enabled) return "Alertes ntfy coupées (pas de sujet dans le trousseau)";
  if (a.error) return "Alertes ntfy : dernier envoi en échec";
  return `Alertes ntfy actives${a.dryRun ? " (essai, rien n'est envoyé)" : ""}${a.lastSentAt ? ` · dernière ${hhmm(new Date(a.lastSentAt))}` : ""}`;
}

const THEMES: { id: Theme; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "light", label: "Clair" },
  { id: "dark", label: "Sombre" },
];

const BOARD_TITLE = "Terminal Board";

/**
 * Height of whatever sticks at the top (`.masthead` on a computer, `.stick` on the phone), as `--sticky-h` on the root:
 * the targets of `#question`, `#projet/<name>`… scroll just under it.
 */
function useStickyHeight(top: RefObject<HTMLElement | null>, stick: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const measure = () => {
      const el = [top.current, stick.current].find((e) => e && getComputedStyle(e).position === "sticky");
      document.documentElement.style.setProperty("--sticky-h", `${el ? Math.round(el.getBoundingClientRect().height) : 0}px`);
    };
    const ro = new ResizeObserver(measure);
    for (const e of [top.current, stick.current]) if (e) ro.observe(e);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [top, stick]);
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

export function App() {
  const { state, connection } = useBoard();
  const topRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef<HTMLDivElement>(null);
  useStickyHeight(topRef, stickRef);
  const now = useNow();
  const [theme, setTheme] = useTheme();
  const intent = state ? (state.concentration?.intent ?? null) : undefined;
  const { view, why, show } = useView(
    state ? { block: intent?.current ? { project: intent.current.project, startedAt: intent.current.startedAt } : null, reviewHour: intent?.reviewHour ?? 18, now } : undefined,
  );
  useHashTarget(!!state && state.projects.length > 0, view);

  // Step 6: a drift shows in the tab title, so a background tab still says it.
  const drift = state?.concentration?.intent.current?.drift ?? null;
  useEffect(() => {
    document.title = drift ? `⚠ Dérive · ${BOARD_TITLE}` : BOARD_TITLE;
  }, [drift]);
  // ...and as a browser notification on the Mac (ntfy covers the phone).
  useAudioUnlock();
  useDriftNotice(state ? (state.concentration?.intent.current ?? null) : undefined);
  // Step 6: end of a timed block, chime + notification (ntfy covers the phone).
  useBlockEndNotice(state ? (state.concentration?.intent.last ?? null) : undefined);

  const home = state?.home ?? null;
  const frozen = connection !== "live" || !state?.ghostty.ok;

  const terminals = state?.terminals ?? [];
  const agents = terminals.filter((t) => t.agent !== "none");
  const waiting = agents.filter((t) => t.state === "waiting" || t.state === "other").sort(byRecent);
  const busy = agents.filter((t) => t.state === "busy").sort(byRecent);
  const idle = agents.filter((t) => t.state === "idle" || t.state === "unknown").sort(byRecent);
  const others = terminals.filter((t) => t.agent === "none");
  const closed = state?.closedToday ?? [];

  const card = (t: Terminal) => <TerminalCard key={t.id} t={t} home={home} now={now} frozen={frozen} />;
  const day = now.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  const clock = (
    <>
      <b>{hhmm(now)}</b>
      <small>{day}</small>
    </>
  );

  return (
    <div className={`page${frozen && state ? " frozen" : ""}`}>
      {/* Step 9e: one header line. Desktop: the whole `.masthead` sticks; phone: only `.stick` (pills + strip) sticks. */}
      <div className="masthead" ref={topRef}>
        <header className="brand">
          <div className="sun" aria-hidden="true" />
          <div className="brand-text">
            <div className="kicker">
              <span>Ghostty · Claude · Codex · OpenCode · Drive · Agenda</span>
              <span className="theme" role="group" aria-label="Thème">
                {THEMES.map((t) => (
                  <button key={t.id} type="button" aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>
                    {t.label}
                  </button>
                ))}
              </span>
            </div>
            <h1>
              Terminal <span>Board</span>
            </h1>
          </div>
          <p className="clock clock-m">{clock}</p>
        </header>
        <p className="clock clock-d">{clock}</p>
        <div className="stick" ref={stickRef}>
          <div className="modes-row">
            <nav className="modes" role="tablist" aria-label="Vue">
              {VIEWS.map((v) => (
                <button key={v.id} type="button" role="tab" id={`tab-${v.id}`} aria-selected={view === v.id} aria-controls={`pane-${v.id}`} onClick={() => show(v.id)}>
                  {v.label}
                  {v.id === "terminaux" && <span className={`n${waiting.length ? " on" : ""}`}>{sessionCount(terminals)}</span>}
                </button>
              ))}
            </nav>
            {why && (
              <p className="auto">
                <b>{why.title}</b>
                {why.detail && <span>{why.detail}</span>}
              </p>
            )}
          </div>
          {state && <Strip state={state} view={view} now={now} frozen={frozen} onOpen={show} />}
        </div>
      </div>
      <Banner state={state} connection={connection} />

      {!state ? (
        <section className="band">
          <p className="empty">Connexion au serveur…</p>
        </section>
      ) : (
        <main>
          <div className="pane" id="pane-planifier" role="tabpanel" aria-labelledby="tab-planifier" hidden={view !== "planifier"}>
            <Plan state={state} now={now} onStarted={() => show("faire")} />
          </div>
          <div className="pane" id="pane-faire" role="tabpanel" aria-labelledby="tab-faire" hidden={view !== "faire"}>
            <Faire state={state} now={now} home={home} frozen={frozen} onOpen={show} />
          </div>
          <div className="pane" id="pane-bilan" role="tabpanel" aria-labelledby="tab-bilan" hidden={view !== "bilan"}>
            <Bilan state={state} now={now} />
          </div>
          <div className="pane live-area" id="pane-terminaux" role="tabpanel" aria-labelledby="tab-terminaux" hidden={view !== "terminaux"}>
            {/* Step 9e: the header circles are gone, their counts are said here once. */}
            <p className={`tsum${waiting.length ? " wait" : ""}`}>
              <b>{plural(terminals.length, "terminal", "terminaux")}</b> · {plural(agents.length, "session", "sessions")} · {busy.length} travaille{busy.length > 1 ? "nt" : ""} ·{" "}
              <span>
                {waiting.length} t'attend{waiting.length > 1 ? "ent" : ""}
              </span>
            </p>
            {/* T'attend and Travaille only when a session waits or works: the line above already says "0". */}
            {waiting.length > 0 && (
              <Band area="wait" tone="wait" title="T'attend" note="Autorisation ou réponse demandée" count={waiting.length}>
                {waiting.map(card)}
              </Band>
            )}
            {busy.length > 0 && (
              <Band area="busy" tone="busy" title="Travaille" note="Un tour est en cours" count={busy.length}>
                {busy.map(card)}
              </Band>
            )}
            <Band area="idle" tone="idle" title="Au repos" note="Le plus récent d'abord" count={idle.length}>
              {state.duplicates.map((d) => (
                <div className="alert" key={d.cwd}>
                  <span>
                    {d.count} sessions ouvertes sur le même dossier : <b>{tilde(d.cwd, home)}</b>
                    {d.project ? ` (${d.project})` : ""}
                  </span>
                </div>
              ))}
              {idle.length ? idle.map(card) : <p className="empty">Aucune session au repos.</p>}
            </Band>
            {state.drive && <OffTerminal state={state} now={now} />}
            <section className="band band-rest">
              <div className="rest">
                <div>
                  <h2>
                    Autres terminaux <span className="n">{others.length}</span>
                  </h2>
                  {others.length ? (
                    <ul className="list">
                      {others.map((t) => (
                        <OtherRow key={t.id} t={t} home={home} frozen={frozen} />
                      ))}
                    </ul>
                  ) : (
                    <p className="empty">Aucun autre terminal.</p>
                  )}
                </div>
                <div>
                  <h2>
                    Fermées aujourd'hui <span className="n">{closed.length}</span>
                  </h2>
                  {closed.length ? (
                    <ul className="list">
                      {closed.map((c, i) => (
                        <li key={c.sessionId ?? i}>
                          <span>
                            <b>{c.project ?? "hors projet"}</b>
                            {" · "}
                            {c.title ?? (c.cwd ? tilde(c.cwd, home) : "session")}
                            {c.reason === "clear" && <span className="tag">/clear</span>}
                          </span>
                          <span className="t">{when(c.at, now)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="empty">Aucune session fermée aujourd'hui.</p>
                  )}
                </div>
              </div>
            </section>
          </div>
        </main>
      )}

      <footer>
        <span>{state?.ghostty.lastOkAt ? `Relevé ${hhmm(new Date(state.ghostty.lastOkAt))}` : "Pas encore de relevé"}</span>
        <span>{alertsLabel(state)}</span>
        <span>Rien n'est écrit dans Ghostty · le vault seulement depuis Planifier</span>
      </footer>
    </div>
  );
}

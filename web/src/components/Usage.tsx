import type { TokenCost, UsageState } from "../../../server/types.ts";
import { tokens, usd } from "../format.ts";

const AGENT: Record<string, string> = { claude: "Claude", codex: "Codex" };
const natureOf = (n: "client" | "perso" | null, project: string | null) => (!project ? "none" : n === "client" ? "client" : "perso");

/** "8,9 M tokens · ≈ 4,37 $", plus the tokens without a public price. */
export function costLine(c: TokenCost): string {
  return `${tokens(c.tokens)} tokens · ≈ ${usd(c.cost)}${c.unpriced ? ` · ${tokens(c.unpriced)} sans tarif` : ""}`;
}

/** Step 7: what the week's Claude Code and Codex sessions would cost at API rates, by project. */
export function UsageWeek({ usage, filter = "all" }: { usage: UsageState; filter?: "all" | "client" | "perso" }) {
  const rows = usage.byProject
    .filter((p) => p.week.tokens > 0)
    .filter((p) => filter === "all" || natureOf(p.nature, p.project) === filter)
    .slice(0, 8);
  const total = usage.week.cost;
  const share = (c: number) => (total > 0 ? (c / total) * 100 : 0);
  const pct = (c: number) => {
    const v = share(c);
    return v > 0 && v < 1 ? "< 1 %" : `${Math.round(v)} %`;
  };
  const checked = usage.checked ? usage.checked.split("-").reverse().join("/") : null;
  return (
    <div className="week usage">
      <div className="week-head">
        <h3>Coût IA</h3>
        <div className="week-totals">
          <span>
            <b>≈ {usd(usage.today.cost)}</b> aujourd'hui
          </span>
          <span>
            <b>≈ {usd(usage.week.cost)}</b> cette semaine
          </span>
          {usage.byAgent.map((a) => (
            <span key={a.agent}>
              {AGENT[a.agent]} <b>{usd(a.week.cost)}</b>
            </span>
          ))}
          <span>
            <b>{tokens(usage.week.tokens)}</b> tokens
          </span>
        </div>
      </div>
      {!usage.scannedAt ? (
        <p className="empty">{usage.error && usage.error !== "starting" ? `Lecture impossible (${usage.error}).` : "Lecture des sessions…"}</p>
      ) : rows.length ? (
        <ul className="week-bars">
          {rows.map((p) => (
            <li key={p.project ?? "-"} className={natureOf(p.nature, p.project)}>
              <span className="wname">{p.project ?? "hors projet"}</span>
              <span className="wbar" aria-hidden="true">
                <i style={{ width: `${Math.max(0.6, share(p.week.cost))}%` }} />
              </span>
              <span className="wpct">{pct(p.week.cost)}</span>
              <span className="wmin">
                ≈ {usd(p.week.cost)} · {tokens(p.week.tokens)}
                {p.today.tokens > 0 && <small> · aujourd'hui ≈ {usd(p.today.cost)}</small>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Aucune session Claude Code ou Codex cette semaine{filter === "client" ? " en clients" : filter === "perso" ? " en perso" : ""}.</p>
      )}
      <p className="knote">
        Ce que coûteraient les sessions sans abonnement, au tarif standard de l'API{checked ? ` (prix vérifiés le ${checked}, config/prices.json)` : ""}. Claude Code et Codex, sous-agents compris, lus dans
        leurs fichiers de session ; cache compté à son propre prix. Chaque barre est une part du coût de la semaine.
        {usage.unpriced.length > 0 && ` Sans tarif public, tokens comptés mais pas chiffrés : ${usage.unpriced.join(", ")}.`} OpenCode non compté (modèles locaux).
      </p>
    </div>
  );
}

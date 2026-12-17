import type { AppKind, BoardState, DeskNow, DriveFile, WeekTime } from "../../../server/types.ts";
import { hhmm, minutes, since } from "../format.ts";

const VIA: Record<NonNullable<DeskNow["via"]>, string> = {
  terminal: "terminal actif",
  document: "document",
  title: "titre de la fenêtre",
  lock: "document ouvert",
  drive: "dernier fichier du Drive",
};

function Front({ desk }: { desk: DeskNow | null }) {
  if (!desk) return <p className="empty">Premier plan non lu pour l'instant.</p>;
  if (desk.locked) return <p className="front-app off">Écran verrouillé</p>;
  return (
    <div className={`front${desk.present ? "" : " away"}`}>
      <p className="front-app">
        {desk.app ?? "App inconnue"}
        {desk.detail && <span> · {desk.detail}</span>}
      </p>
      <p className="front-meta">
        {desk.project ? (
          <>
            <b>{desk.project}</b>
            {desk.via && <span className="tag">{VIA[desk.via]}</span>}
          </>
        ) : (
          <span>hors projet</span>
        )}
        {!desk.present && <span className="tag warn">absent · pas de clavier ni de souris depuis 5 min</span>}
      </p>
      {desk.windowTitles === "denied" && (
        <p className="err">Titres des fenêtres non lus : il manque l'autorisation macOS « Accessibilité ».</p>
      )}
    </div>
  );
}

export function FileRow({ f, now, open }: { f: DriveFile; now: Date; open?: boolean }) {
  return (
    <li>
      <span>
        <b>{f.project ?? f.folder.split("/")[1]}</b>
        {" · "}
        {f.app}
        {f.count && f.count > 1 ? ` ×${f.count}` : ""}
        {" · "}
        <span className="mono">{f.name}</span>
      </span>
      <span className="t">{open ? "ouvert" : since(f.at, now)}</span>
    </li>
  );
}

/** "Hors terminal": front app now, documents open, recent files of the Drive. */
export function OffTerminal({ state, now }: { state: BoardState; now: Date }) {
  const { desk, drive } = state;
  const graphic = state.graphic?.apps ?? [];
  return (
    <section className="band band-desk">
      <div className="band-head">
        <i className="ico big desk" />
        <h2>Hors terminal</h2>
        <p>App au premier plan · fichiers du Drive ({drive.days} jours)</p>
      </div>
      <div className="rest">
        <div>
          <h3 className="sub-h">Au premier plan</h3>
          <Front desk={desk} />
          {/* Step 9e: the "graphiques" circle of the old header. */}
          <h3 className="sub-h">
            Apps graphiques <span className={`n${graphic.some((a) => a.front) ? " is-front" : ""}`}>{graphic.length}</span>
          </h3>
          {graphic.length ? (
            <p className="graphic">
              {graphic.map((a) => (
                <span key={a.name} className={`chip-app${a.front ? " is-front" : ""}`}>
                  {a.name}
                  {a.front && <small> · au premier plan</small>}
                </span>
              ))}
              <small className="tag">{state.graphic.minutes} dernières min</small>
            </p>
          ) : (
            <p className="empty">Aucune app graphique ces {state.graphic?.minutes ?? 30} dernières minutes.</p>
          )}
          {drive.open.length > 0 && (
            <>
              <h3 className="sub-h">
                Documents ouverts <span className="n">{drive.open.length}</span>
              </h3>
              <ul className="list">
                {drive.open.map((f, i) => (
                  <FileRow key={`${f.folder}${f.name}${i}`} f={f} now={now} open />
                ))}
              </ul>
            </>
          )}
        </div>
        <div>
          <h3 className="sub-h">Fichiers récents du Drive</h3>
          {!drive.ok ? (
            <p className="empty">{drive.error === "starting" ? "Lecture du Drive…" : `Drive illisible (${drive.error})`}</p>
          ) : drive.recent.length ? (
            <ul className="list">
              {drive.recent.map((f, i) => (
                <FileRow key={`${f.folder}${f.app}${i}`} f={f} now={now} />
              ))}
            </ul>
          ) : (
            <p className="empty">Aucun fichier modifié ces {drive.days} derniers jours.</p>
          )}
        </div>
      </div>
    </section>
  );
}

const KIND: Record<AppKind | "none", string> = {
  terminal: "terminal",
  design: "design",
  "3d": "3D",
  image: "image",
  video: "vidéo",
  browser: "navigateur",
  office: "bureautique",
  code: "code",
  other: "autre app",
  none: "non détaillé",
};

/** Where the "hors projet" minutes went: app kinds over the week, app names today (memory only). */
function NoneDetail({ week }: { week: WeekTime }) {
  const apps = week.noneApps?.apps.slice(0, 8) ?? [];
  const named = week.noneApps?.apps.reduce((a, x) => a + x.minutes, 0) ?? 0;
  const rest = week.noneToday - named;
  return (
    <div className="week-none">
      <p>
        <span className="lbl">Hors projet, semaine</span>
        {week.noneByKind.map((k) => (
          <span key={k.kind} className={`chip${k.kind === "none" ? " dim" : ""}`}>
            {KIND[k.kind]} <b>{minutes(k.minutes)}</b>
          </span>
        ))}
      </p>
      {week.noneToday > 0 && (
        <p>
          <span className="lbl">Aujourd'hui{week.noneApps ? `, depuis ${hhmm(new Date(week.noneApps.since))}` : ""}</span>
          {apps.map((a) => (
            <span key={a.name} className="chip">
              {a.name} <b>{minutes(a.minutes)}</b>
            </span>
          ))}
          {rest > 0 && (
            <span className="chip dim" title="Minutes comptées avant le démarrage du serveur, ou partagées entre plusieurs projets sans qu'aucun ne tienne 20 s">
              non nommé <b>{minutes(rest)}</b>
            </span>
          )}
        </p>
      )}
    </div>
  );
}

/** Week totals count a project without a nature as perso (server/timelog.ts). */
const natureOf = (n: "client" | "perso" | null) => (n === "client" ? "client" : "perso");

/** "Cette semaine": estimated time per project, all of them or only clients / perso (the Projets filter). */
export function Week({ week, filter = "all" }: { week: WeekTime; filter?: "all" | "client" | "perso" }) {
  const top = week.byProject.filter((p) => filter === "all" || natureOf(p.nature) === filter).slice(0, 8);
  // Every bar is a share of all the time counted this week (clients + perso + hors projet = 100 %).
  const share = (m: number) => (week.total > 0 ? (m / week.total) * 100 : 0);
  const pct = (m: number) => {
    const v = share(m);
    return v > 0 && v < 1 ? "< 1 %" : `${Math.round(v)} %`;
  };
  const [y, m, d] = week.start ? week.start.split("-") : ["", "", ""];
  const part = filter === "client" ? week.clients : week.perso;
  const split = [
    { id: "client", label: "clients", minutes: week.clients },
    { id: "perso", label: "perso", minutes: week.perso },
    { id: "none", label: "hors projet", minutes: week.none },
  ].filter((x) => x.minutes > 0);
  return (
    <div className="week">
      <div className="week-head">
        <h3>Cette semaine</h3>
        {filter === "all" ? (
          <div className="week-totals">
            <span>
              <b>{minutes(week.total)}</b> en tout
            </span>
            <span className="nat client">
              <b>{minutes(week.clients)}</b> clients
            </span>
            <span className="nat perso">
              <b>{minutes(week.perso)}</b> perso
            </span>
            {week.none > 0 && (
              <span className="nat none">
                <b>{minutes(week.none)}</b> hors projet
              </span>
            )}
          </div>
        ) : (
          <div className="week-totals">
            <span className={`nat ${filter}`}>
              <b>{minutes(part)}</b> {filter === "client" ? "clients" : "perso"}
            </span>
            <span>
              soit <b>{pct(part)}</b> des <b>{minutes(week.total)}</b> comptées
            </span>
          </div>
        )}
      </div>
      {week.total > 0 && (
        <div className="week-split" role="img" aria-label={split.map((x) => `${x.label} ${pct(x.minutes)}`).join(", ")}>
          {split.map((x) => (
            <i key={x.id} className={`${x.id}${filter !== "all" && filter !== x.id ? " dim" : ""}`} style={{ width: `${share(x.minutes)}%` }} title={`${x.label} : ${pct(x.minutes)}`}>
              {share(x.minutes) >= 8 && <span>{pct(x.minutes)}</span>}
            </i>
          ))}
        </div>
      )}
      {top.length ? (
        <ul className="week-bars">
          {top.map((p) => (
            <li key={p.project} className={natureOf(p.nature)}>
              <span className="wname">
                {p.project}
                {filter === "all" && <span className={`kind ${natureOf(p.nature)}`}>{natureOf(p.nature)}</span>}
              </span>
              <span className="wbar" aria-hidden="true">
                <i style={{ width: `${Math.max(0.6, share(p.minutes))}%` }} />
              </span>
              <span className="wpct">{pct(p.minutes)}</span>
              <span className="wmin">
                {minutes(p.minutes)}
                {p.today > 0 && <small> · aujourd'hui {minutes(p.today)}</small>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Rien de compté cette semaine{filter === "client" ? " en clients" : filter === "perso" ? " en perso" : ""} pour l'instant.</p>
      )}
      {filter === "all" && week.none > 0 && <NoneDetail week={week} />}
      <p className="knote">
        Estimation{week.start ? `, semaine du lundi ${d}/${m}/${y}` : ""}. Chaque barre est une part de tout le temps compté de la semaine (100 %). Une minute compte pour le projet du terminal actif ou du document au premier plan, quand
        le clavier ou la souris a servi dans les 5 dernières minutes. Hors projet : le type d'app est gardé, le nom de l'app seulement en mémoire, pour aujourd'hui.
      </p>
    </div>
  );
}

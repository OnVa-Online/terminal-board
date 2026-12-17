import { useState } from "react";
import type { BriefQuestion, ProjectCard, Terminal } from "../../../server/types.ts";
import { FOLDER_MAX, NAME_MAX, NEW_STATUTS, checkFolder, checkProjectName, etatSlug, type Nature, type NewStatut } from "../../../server/projectcreate.ts";
import { plain, postJson, type WriteNote } from "./Write.tsx";
import { isChoice, planOption } from "../../../server/briefoptions.ts";

/** Plan step 2 (8c): create a project and answer the brief question from the page. */

const STATUT_LABEL: Record<NewStatut, string> = { actif: "En cours (actif)", labo: "Labo (expérimentation)", attente: "En attente", pause: "En pause" };

const baseName = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

/** « Nouveau projet » form. The name is checked here like on the server (which also checks every note name of the vault). */
export function NewProject({ projects, terminals, home, onResult, onClose }: { projects: ProjectCard[]; terminals: Terminal[]; home: string | null; onResult: (n: WriteNote) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [nature, setNature] = useState<Nature>("perso");
  const [statut, setStatut] = useState<NewStatut>("actif");
  const [about, setAbout] = useState("");
  const [task, setTask] = useState("");
  const [folder, setFolder] = useState("");
  const [typing, setTyping] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickErr, setPickErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 17/12: optional linked folder; suggestions = folders of the open terminals that belong to no project.
  const fcheck = home ? checkFolder(folder, home) : null;
  const suggestions = home ? [...new Set(terminals.filter((t) => !t.project && t.cwd).map((t) => t.cwd))].map((c) => checkFolder(c, home)).filter((c) => c?.ok).map((c) => (c as { shown: string }).shown) : [];
  const typed = name.trim();
  const check = typed ? checkProjectName(name, { folders: projects.map((p) => p.name), etatSlugs: projects.map((p) => etatSlug(p.name)) }) : null;
  const n = check?.ok ? check.name : typed;
  // 17/12: « Choisir un dossier… » opens macOS's own dialog on the Mac (a browser never gives a full path).
  const onMac = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(location.hostname);
  const choose = (path: string) => {
    setFolder(path);
    setTyping(false);
    setPickErr(null);
  };
  const pick = async () => {
    setPicking(true);
    setPickErr(null);
    try {
      const res = await fetch("/api/pick-folder", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; path?: string; error?: string; message?: string } | null;
      if (data?.ok && data.path) choose(data.path);
      else if (data?.error !== "cancelled") setPickErr(data?.message ?? "La fenêtre ne s'est pas ouverte : tape le chemin.");
    } catch {
      setPickErr("Serveur injoignable.");
    }
    setPicking(false);
  };
  const chosen = fcheck?.ok && !typing ? fcheck.shown : null;
  const submit = async () => {
    if (!check?.ok || (fcheck && !fcheck.ok)) return;
    setBusy(true);
    const r = await postJson("/api/projects/create", { name, nature, statut, about, task, ...(fcheck?.ok ? { folder: fcheck.shown } : {}) });
    setBusy(false);
    onResult(r);
    if (r.ok) onClose();
  };
  return (
    <form
      className="newproject"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="np-head">
        <span className="h">Nouveau projet</span>
        <button className="btn small ghost" type="button" disabled={busy} onClick={onClose}>
          Annuler
        </button>
      </div>
      <label>
        <span className="lbl">Nom (dossier Projects/ et note d'entrée)</span>
        <input type="text" value={name} maxLength={NAME_MAX} placeholder="Ex. : Boulangerie Durand" autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      {check && !check.ok && (
        <p className="np-err" role="status">
          {check.message}
        </p>
      )}
      <div className="np-row">
        <div className="np-nature" role="group" aria-label="Nature">
          {(["client", "perso"] as Nature[]).map((v) => (
            <button key={v} className="chip" type="button" aria-pressed={nature === v} onClick={() => setNature(v)}>
              {v === "client" ? "Client" : "Perso"}
            </button>
          ))}
        </div>
        <label className="np-statut">
          <span className="sr">Statut</span>
          <select value={statut} onChange={(e) => setStatut(e.target.value as NewStatut)}>
            {NEW_STATUTS.map((s) => (
              <option key={s} value={s}>
                {STATUT_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        <span className="lbl">En une phrase (facultatif)</span>
        <input type="text" value={about} maxLength={300} placeholder="Ce qu'est le projet, pour qui" onChange={(e) => setAbout(e.target.value)} />
      </label>
      <label>
        <span className="lbl">Première tâche (facultatif, devient la prochaine action du Manager)</span>
        <input type="text" value={task} maxLength={300} placeholder="Un verbe et un objet" onChange={(e) => setTask(e.target.value)} />
      </label>
      <div className="np-folder">
        <span className="lbl">Dossier du projet (facultatif) : les terminaux ouverts dedans iront à ce projet</span>
        {chosen ? (
          <div className="np-chosen">
            <span className="fname">{baseName(chosen)}</span>
            <span className="fpath">{chosen}</span>
            <button className="btn small ghost" type="button" onClick={() => choose("")}>
              Retirer
            </button>
          </div>
        ) : (
          <div className="np-row">
            {onMac && (
              <button className="btn small" type="button" disabled={picking} onClick={() => void pick()}>
                {picking ? "Fenêtre ouverte sur le Mac…" : "Choisir un dossier…"}
              </button>
            )}
            {suggestions.map((f) => (
              <button key={f} className="chip" type="button" title={f} onClick={() => choose(f)}>
                {baseName(f)}
              </button>
            ))}
            {!typing && (
              <button className="np-link" type="button" onClick={() => setTyping(true)}>
                {onMac ? "ou taper le chemin" : "Taper le chemin"}
              </button>
            )}
          </div>
        )}
        {!chosen && suggestions.length > 0 && <span className="lbl np-hint">Les pastilles : dossiers des terminaux ouverts sans projet.</span>}
        {typing && (
          <input type="text" value={folder} maxLength={FOLDER_MAX} placeholder="~/Projects/mon-projet" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus onChange={(e) => setFolder(e.target.value)} />
        )}
      </div>
      {(pickErr || (fcheck && !fcheck.ok)) && (
        <p className="np-err" role="status">
          {pickErr ?? (fcheck && !fcheck.ok ? fcheck.message : "")}
        </p>
      )}
      <p className="np-meta">
        {check?.ok ? (
          <>
            Créera <code>Projects/{n}/{n}.md</code>{fcheck?.ok && <> (dossier <code>{fcheck.shown}</code> sous « Chemins »)</>}, <code>Journal {n}.md</code>, <code>Superviseur/projets/etat-{check.slug}.md</code> et une entrée du CHANGELOG, en un commit [board]. Le CLAUDE.md du vault n'est pas touché : une tâche de la note rappelle d'y ajouter la ligne (par un agent).
          </>
        ) : (
          "Note d'entrée au format du 13/11 (Tâches, journal), note d'état du Manager, entrée du CHANGELOG. Le CLAUDE.md du vault n'est jamais écrit par le board."
        )}
      </p>
      <div className="pact">
        <button className="btn small" type="submit" disabled={busy || !check?.ok || (fcheck !== null && !fcheck.ok)}>
          {busy ? "Écriture…" : "Créer le projet"}
        </button>
      </div>
    </form>
  );
}

/**
 * Question of the newest brief, with the user's answers; « Répondre » writes Superviseur/reponses/<day>.md.
 * 10c: the Manager's options as buttons, each with its « Écrira » line; one click = one write (answer and task
 * together). « Autre réponse… » keeps the free answer (a question built on a mistake, 13/11).
 */
export function BriefAnswer({ brief, projects, onResult }: { brief: BriefQuestion | null; projects: ProjectCard[]; onResult: (n: WriteNote) => void }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  if (!brief) return null;
  const day = brief.day.split("-").reverse().slice(0, 2).join("/");
  const answered = brief.answers.length > 0;
  const last = brief.answers[brief.answers.length - 1];
  const chosen = brief.answers.some((a) => isChoice(a.text));
  const options = chosen ? [] : brief.options;
  const showForm = options.length ? more : !answered || more;
  const send = async (body: { text: string } | { choice: string }) => {
    setBusy(true);
    const r = await postJson("/api/brief/answer", { day: brief.day, rev: brief.rev, ...body });
    setBusy(false);
    onResult(r);
    if (r.ok) {
      setDraft("");
      setMore(false);
    }
  };
  return (
    <details id="tb-question" className={`proposals brief${answered ? " answered" : ""}`} open={!answered || options.length > 0}>
      <summary>
        <span className="h">Question du Manager</span>
        <span className="from">brief du {day}</span>
        {answered && <span className="hint">répondu à {last.at}</span>}
      </summary>
      <p className="bq">{plain(brief.question)}</p>
      {brief.answers.map((a, i) => (
        <p key={i} className="ba">
          <span className="at">{a.at}</span> {plain(a.text)}
        </p>
      ))}
      {options.length > 0 && (
        <ul className="bopts">
          {options.map((o) => {
            const plan = planOption(o, projects);
            return (
              <li key={o.letter} className={plan.ok ? (o.effect === "aucun" ? "" : "applies") : "refused"}>
                <button className="btn small" type="button" disabled={busy || !plan.ok} onClick={() => void send({ choice: o.letter })}>
                  {o.letter}. {o.label}
                </button>
                {o.detail && <span className="bdetail">{plain(o.detail)}</span>}
                <span className="pmeta">{plan.ok ? `Écrira : ${plan.writes}.` : `Impossible : ${plan.message}. Réponds par « Autre réponse… ».`}</span>
              </li>
            );
          })}
        </ul>
      )}
      {showForm ? (
        <form
          className="pform"
          onSubmit={(e) => {
            e.preventDefault();
            void send({ text: draft });
          }}
        >
          <label>
            <span className="sr">Ta réponse</span>
            <textarea value={draft} rows={3} maxLength={3000} placeholder="Ta réponse, lue par le Manager" autoFocus={more} onChange={(e) => setDraft(e.target.value)} />
          </label>
          <p className="pmeta">
            <span>
              Écrira <code>Superviseur/reponses/{brief.day}.md</code>
              {answered ? " (ajoutée à la fin)" : " avec la question"}, lue par le Manager au prochain passage.
            </span>
          </p>
          <div className="pact">
            <button className="btn small" type="submit" disabled={busy || !draft.trim()}>
              {busy ? "Écriture…" : "Répondre"}
            </button>
            {more && (
              <button className="btn small ghost" type="button" disabled={busy} onClick={() => setMore(false)}>
                Annuler
              </button>
            )}
          </div>
        </form>
      ) : (
        <div className="pact">
          <button className="btn small ghost" type="button" onClick={() => setMore(true)}>
            {options.length ? "Autre réponse…" : "Compléter la réponse"}
          </button>
        </div>
      )}
    </details>
  );
}

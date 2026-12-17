# Terminal Board

Page web **locale** qui montre en direct les terminaux Ghostty d'un Mac : sessions d'agents de code (Claude Code, Codex, OpenCode, Antigravity CLI, Mistral Vibe) au travail, au repos ou en attente d'une réponse, projet de chaque terminal, sessions fermées du jour, bouton « Aller au terminal ». Elle y ajoute le kanban des projets d'un vault Obsidian, le temps passé par projet, l'agenda de Calendrier, le coût estimé des tokens et un « projet du moment » minuté.

> Projet personnel, partagé tel quel : pas de support ni de feuille de route garantie. Interface en français.

## Local seulement

- Le serveur écoute sur `127.0.0.1` et ne répond qu'aux en-têtes `Host` locaux (`127.0.0.1`, `localhost`, `[::1]` sur son port). Les écritures refusent toute `Origin` étrangère et les requêtes `cross-site` (protection contre le DNS rebinding). Aucun accès distant n'est prévu.
- Aucun appel réseau, aucun appel IA. Seule exception, **coupée par défaut** : des alertes push [ntfy](https://ntfy.sh) à texte fixe (« <projet> : une session t'attend »), activées par `TB_NTFY=1` et un sujet rangé dans le trousseau macOS (`security add-generic-password -a terminal-board -s ntfy-topic -w <sujet>`).
- Aucun secret dans le dépôt. Les prompts et réponses lus dans les transcripts restent en mémoire, jamais écrits sur disque.

## Ce que le board lit et écrit

- **Terminaux et sessions : lecture seule.** Une seule action : mettre un terminal au premier plan. Rien n'est jamais tapé dans Ghostty ni dans une session.
- Lecture : Ghostty (AppleScript), `~/.claude/` (registre des sessions, transcripts), `~/.codex/`, base d'OpenCode, `~/.gemini/antigravity-cli/`, `~/.vibe/`, base de Calendrier.app, dossiers de travail (noms de fichiers seulement).
- Écriture : `~/.terminal-board/` (temps par projet, compteurs de tokens, projet du moment) et, dans le vault, seulement ce que l'utilisateur déclenche dans la page (une ligne ou un champ à la fois, refus si la note a changé, un commit `[board]` des seuls fichiers touchés, jamais de push).

## Prérequis

- macOS, [Ghostty](https://ghostty.org), Node ≥ 23.6 (TypeScript exécuté directement).
- Un vault Obsidian organisé ainsi (le board s'en accommode s'il manque des parties) :
  - `Projects/<Projet>/<Projet>.md` : note d'entrée, `statut:` dans le frontmatter (`actif`, `attente`, `pause`, `clos`), section `## Tâches` facultative, journal `Projects/<Projet>/Journal <Projet>.md`.
  - `Superviseur/` : notes d'état d'un agent « Manager » (`projets/etat-*.md`), propositions (`propositions.md`, `daily/brief-*.md`), réponses (`reponses/`), journal du board (`journal-board.md`).
  - `Memory/Sessions/` : journaux de fin de session (facultatif).

## Lancer

```sh
npm install
TB_VAULT=~/Documents/MonVault npm start     # http://127.0.0.1:4317
npm test                                     # tests unitaires (node:test)
npm run typecheck
```

Service launchd (toujours lancé) : `TB_VAULT=~/Documents/MonVault scripts/service.sh install`, puis `restart | status | check | logs | uninstall` ; les variables `TB_*` présentes à l'installation sont écrites dans le LaunchAgent. Les autorisations macOS (Automatisation de Ghostty, Accessibilité, Accès complet au disque pour Calendrier) sont demandées au premier lancement ; une autorisation manquante vide une partie de la page sans rien casser, `scripts/service.sh check` dit laquelle.

« T'attend » de Claude Code : hook `Notification` HTTP, installé à la main par `python3 scripts/claude-hook.py install` (sauvegarde de `~/.claude/settings.json`, `uninstall` le retire).

## Réglages

| Variable | Rôle | Par défaut |
|---|---|---|
| `TB_VAULT` | Vault Obsidian | `~/Documents/Vault` |
| `TB_PORT` | Port local | `4317` |
| `TB_DRIVE` | Dossier de travail (`CLIENTS/*`, `PERSO/*`) suivi hors terminal | `~/Drive/WORK` |
| `TB_BILLING` | Devis et factures (`Devis/<Client>/`, `Factures/<Client>/`, noms seulement) | `~/Drive/ADMIN/Billing` |
| `TB_REGISTER` | Registre des devis et factures (Markdown) | `<vault>/registre-devis-factures.md` |
| `TB_DATA_DIR` | Données locales du board | `~/.terminal-board` |
| `TB_NTFY` | `1` pour activer les alertes ntfy | coupé |

Rattachement dossier → projet et agenda → projet : copier `config/projects.example.json` en `config/projects.json` et `config/agenda.example.json` en `config/agenda.json` (non suivis par git). Tarifs des modèles pour le coût estimé : `config/prices.json`, mis à jour à la main.

## Stack

Serveur Node + TypeScript ([Hono](https://hono.dev)), flux SSE ; page Vite + React, polices embarquées.

## Licence

MIT, voir [LICENSE](LICENSE).

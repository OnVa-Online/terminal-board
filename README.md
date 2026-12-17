# Terminal Board

**Un tableau de bord local pour travailler avec plusieurs agents de code en même temps sans perdre le fil.**

Quand on fait du « vibe coding » avec cinq ou six terminaux ouverts (Claude Code dans l'un, Codex dans un autre, un serveur de dev ailleurs), on finit par ne plus savoir quelle session travaille, laquelle attend une réponse depuis dix minutes, et sur quel projet on était censé avancer. Terminal Board est une page web qui tourne **sur votre Mac** et répond à ces questions d'un coup d'œil, sur l'ordinateur ou, si vous l'activez, sur votre téléphone :

- **Quels terminaux tournent, et dans quel état ?** Chaque session Claude Code, Codex, OpenCode, Antigravity CLI ou Mistral Vibe ouverte dans Ghostty est affichée avec son état (« travaille », « au repos », « t'attend »), sa dernière demande, le début de sa réponse, son projet et son coût estimé. Un bouton « Aller au terminal » met la bonne fenêtre au premier plan.
- **Sur quoi je suis censé travailler ?** On choisit un « projet du moment » pour un bloc de 25, 50 ou 90 minutes. La page suit le temps passé dessus, signale les dérives (dix minutes de suite sur un autre projet) et sonne à la fin du bloc.
- **Où en sont mes projets ?** Le kanban est lu dans un vault Obsidian (Focus, En cours, En attente, En pause, Clos), avec les tâches de chaque projet, l'agenda du jour, les créneaux libres, les documents récents et les devis et factures en attente.
- **Qu'ai-je fait aujourd'hui ?** Le Bilan rassemble le temps par projet, les tâches faites, les blocs, les changements de contexte et le coût des tokens (jour, semaine, mois).
- **Une session m'attend pendant que je suis loin du Mac ?** En option, la page s'ouvre sur le téléphone par [Tailscale](https://tailscale.com) et une notification [ntfy](https://ntfy.sh) prévient qu'une session attend une réponse.

> Projet personnel, partagé tel quel : pas de support ni de feuille de route garantie. Interface en français. Les captures ci-dessous ont été faites sur un **vault de démonstration** (projets, tâches, rendez-vous et sessions fictifs).

![Vue Faire : le projet du moment, son minuteur, ses tâches et ses sessions](docs/screenshots/faire.png)

## Les quatre vues

La page s'organise autour d'une journée de travail. Elle choisit seule la vue utile (Faire pendant un bloc, Bilan à partir de 18 h, Planifier sinon), et un clic sur les onglets reprend la main.

### Terminaux

Toutes les sessions d'agents, groupées par état. « T'attend » en tête : l'agent demande une autorisation ou pose une question. Pour chaque carte : la dernière demande (« toi ») et le début de la réponse, le projet, le modèle, le dossier et le coût de la session au tarif de l'API. Plus bas : l'application au premier plan, les apps graphiques utilisées récemment, les documents ouverts, les autres terminaux (serveurs, shells) et les sessions fermées dans la journée.

| Clair | Sombre |
|---|---|
| ![Vue Terminaux](docs/screenshots/terminaux.png) | ![Vue Terminaux, thème sombre](docs/screenshots/terminaux-sombre.png) |

### Planifier

La question du jour et les propositions d'un agent « Manager » (voir plus bas), à valider, modifier ou écarter d'un clic ; la frise de la journée avec les rendez-vous et les créneaux libres comptés en blocs ; la semaine ; les projets en Focus, avec leur prochaine tâche et les boutons pour lancer un bloc ; le reste du kanban, replié.

![Vue Planifier](docs/screenshots/planifier.png)

#### Créer un projet

« + Nouveau projet », dans le kanban ouvert : un nom, client ou perso, un statut, une phrase et une première tâche facultatives, et **un dossier facultatif**. « Choisir un dossier… » ouvre la fenêtre de choix de dossier de macOS, sur l'écran du Mac (le bouton n'apparaît pas sur le téléphone). Les pastilles proposent les dossiers des terminaux ouverts qui n'appartiennent encore à aucun projet. En dernier recours, on tape le chemin.

![Formulaire « Nouveau projet » : nom, nature, statut, première tâche, et une pastille pour le dossier d'un terminal ouvert sans projet](docs/screenshots/nouveau-projet.png)

Le dossier choisi est cité sous « Chemins » de la note d'entrée : les terminaux ouverts dedans, ou dans ses sous-dossiers, vont tout de suite au nouveau projet. Il est refusé s'il est hors du dossier personnel, trop général (`~/Sites`, `~/Projects`…), introuvable ou déjà relié à un autre projet. La création écrit la note d'entrée, le journal, la note d'état du Manager et une entrée du `CHANGELOG.md`, en un seul commit `[board]`.

![Le même formulaire, dossier choisi : la ligne du bas dit ce qui sera écrit](docs/screenshots/nouveau-projet-dossier.png)

### Faire

Le projet du moment en grand : minuteur, minutes sur le projet, ailleurs et hors projet, tâches dans l'ordre (cocher « Fait » les passe au journal du projet), sessions du projet, documents récents, prochain rendez-vous. « Ailleurs » signale les autres projets qui ont une session en attente.

### Bilan

La journée en six chiffres, ce qui a été fait (lu dans les journaux des projets), le temps par projet en bloc et hors bloc, ce qui est à relancer, la préparation du lendemain, puis le détail : temps et tokens par jour, semaine, mois et projet, concentration, semaine, devis et factures.

![Vue Bilan](docs/screenshots/bilan.png)

### Sur le téléphone

La page s'adapte aux écrans étroits : une colonne, gros boutons, la bande « t'attend » toujours visible en haut. Elle s'installe sur l'écran d'accueil comme une application. Voir [Sur le téléphone (facultatif)](#sur-le-téléphone-facultatif) pour l'activer.

| Faire | Terminaux | Planifier (thème sombre) |
|---|---|---|
| <img src="docs/screenshots/mobile-faire.png" alt="Vue Faire sur téléphone" width="260"> | <img src="docs/screenshots/mobile-terminaux.png" alt="Vue Terminaux sur téléphone : une session t'attend" width="260"> | <img src="docs/screenshots/mobile-planifier.png" alt="Vue Planifier sur téléphone, thème sombre" width="260"> |

## Local par défaut, téléphone en option

Sans réglage, le board ne sort pas du Mac :

- Le serveur écoute sur `127.0.0.1` et ne répond qu'aux noms locaux (`127.0.0.1`, `localhost`, `[::1]` sur son port). Toute autre adresse est refusée, même si elle pointe vers le Mac.
- Les écritures (boutons de la page) refusent toute requête venue d'un autre site, ce qui protège contre le DNS rebinding : une page web ouverte dans le navigateur ne peut ni lire le board ni écrire dans le vault.
- Aucun appel réseau, aucun appel à une IA.

Deux options, coupées par défaut, ouvrent l'accès au téléphone :

| Option | Ce qu'elle fait | Ce qui sort du Mac |
|---|---|---|
| `TB_TAILSCALE=1` | ajoute le nom Tailscale du Mac (`mon-mac.mon-reseau.ts.net`) aux adresses acceptées, pour ouvrir la page depuis le téléphone | rien : le trafic reste dans votre réseau Tailscale, chiffré |
| `TB_NTFY=1` | envoie des notifications par ntfy | un texte fixe avec le nom du projet (« Maison Orée : une session t'attend »), jamais le contenu d'une conversation, un titre ou un chemin |

**Aucun secret dans le dépôt.** Le nom Tailscale du Mac est lu au démarrage par `tailscale status`, jamais écrit nulle part. Le sujet ntfy (qui fait office de mot de passe) reste dans le trousseau macOS. Les demandes et réponses lues dans les sessions restent en mémoire : jamais écrites sur le disque, jamais envoyées.

**À savoir avant d'activer Tailscale** : tout appareil de votre réseau Tailscale pourra lire le board (dernières demandes aux agents comprises) et utiliser ses boutons, donc écrire dans le vault. Si vous partagez des appareils ou des nœuds avec d'autres personnes, limitez l'accès au Mac par les règles d'accès (ACL) de Tailscale. Les protections contre les autres sites restent actives.

## Ce que le board lit, et ce qu'il écrit

**Il ne tape jamais rien dans un terminal.** Sa seule action sur Ghostty : mettre un terminal au premier plan.

Il **lit**, sans rien modifier :

| Source | Pour quoi faire |
|---|---|
| Ghostty (AppleScript) | liste des terminaux : titre, dossier, processus |
| `~/.claude/` | état des sessions Claude Code, dernière demande et réponse, tokens |
| `~/.codex/` | idem pour Codex |
| base d'OpenCode, `~/.gemini/antigravity-cli/`, `~/.vibe/` | idem pour OpenCode, Antigravity CLI, Mistral Vibe |
| le vault Obsidian | projets, statuts, tâches, journaux, notes du Manager |
| base de Calendrier.app | rendez-vous des 7 prochains jours (comptes Google synchronisés compris) |
| dossier de travail, dossier de facturation | noms et dates des fichiers seulement, jamais leur contenu |
| app au premier plan, clavier et souris | temps passé par projet (une minute compte si vous êtes là) |

Le coût est compté pour Claude Code, Codex, Antigravity CLI et Mistral Vibe, au tarif public de l'API de chaque modèle : pour Antigravity et Vibe en offre gratuite, c'est ce que les sessions coûteraient sans elle ; un modèle local compte 0. Pour Mistral Vibe, l'état et les tokens viennent de fichiers qu'un hook de Vibe écrit dans `~/.vibe/vault-log/` (compteurs seulement, jamais de texte) ; ce hook n'est pas fourni ici, et sans lui Vibe n'a ni état ni coût.

Il **écrit** :

- dans `~/.terminal-board/` : le temps par projet et par jour, les compteurs de tokens par jour (jamais de texte), le projet du moment ;
- dans le vault, **seulement quand vous cliquez** : déplacer une carte du kanban, cocher ou ajouter une tâche, valider une proposition, répondre à la question, créer un projet, noter « j'ai fait… ». Chaque écriture touche une ligne ou un champ, est refusée si la note a changé depuis sa lecture, ne supprime rien et donne un commit git `[board] …` des seuls fichiers touchés (jamais de push). Le board n'écrit jamais le `CLAUDE.md` ni l'`AGENTS.md` du vault.

## Prérequis

- **macOS** et le terminal **[Ghostty](https://ghostty.org)**.
- **Node.js 23.6 ou plus récent** (le serveur exécute TypeScript directement) : `brew install node`.
- **Un vault Obsidian** versionné avec git, organisé ainsi (il manque une partie ? la page affiche simplement moins de choses) :

```
MonVault/
├── CLAUDE.md                         section « Projets » : **Agence** (clients) et le reste (perso)
├── Projects/
│   └── Maison Orée/
│       ├── Maison Orée.md            note d'entrée : `statut:` (actif, attente, pause, clos) et `## Tâches`
│       └── Journal Maison Orée.md    « - 2026-12-17 — fait : … » ajouté à la fin
├── Superviseur/                      notes de l'agent Manager (facultatif)
│   ├── projets/etat-maison-oree.md   `focus: true`, `next_action`, `deadline`, `attente_de`…
│   ├── daily/brief-2026-12-17.md     `## Question` et `## Propositions`
│   ├── propositions.md
│   └── reponses/                     réponses écrites depuis le board
├── Memory/Sessions/                  journaux de fin de session (facultatif)
└── registre-devis-factures.md        devis et factures (facultatif)
```

Le « Manager » est un agent planifié (non fourni ici) qui écrit chaque matin un brief dans `Superviseur/` : priorités, une question à choix, des propositions de mise à jour des projets. Le board les affiche et applique ce que vous validez. Sans lui, le kanban, les tâches, le temps et les terminaux fonctionnent normalement.

Format d'une proposition (la phrase pour vous, les champs pour le board, sur une seule ligne) :

```markdown
- [ ] [Maison Orée] La maquette est validée : je propose de passer à l'étape 4, Recette. <!-- tb: etape=4; etape_nom="Recette" -->
```

## Installation

```sh
git clone https://github.com/OnVa-Online/terminal-board.git
cd terminal-board
npm install

# Essai : la page se construit, puis le serveur démarre
TB_VAULT=~/Documents/MonVault npm start
# → ouvrir http://127.0.0.1:4317
```

Au premier lancement, macOS demande plusieurs autorisations pour `node` (ou pour le terminal qui le lance) :

| Autorisation | Sans elle |
|---|---|
| Automatisation → Ghostty | aucun terminal listé |
| Accessibilité | titre de la fenêtre au premier plan inconnu (temps par projet moins précis) |
| Accès complet au disque | agenda vide (la base de Calendrier est protégée) |
| Documents, dossiers cloud | vault ou documents illisibles |

Une autorisation manquante ne fait rien planter : elle vide une partie de la page. Après en avoir donné une, relancez le serveur.

### En service permanent (launchd)

Pour que le board tourne en permanence, sans onglet de terminal ouvert :

```sh
TB_VAULT=~/Documents/MonVault scripts/service.sh install   # construit la page, crée le LaunchAgent, le démarre
scripts/service.sh check     # ce que le board arrive à lire, partie par partie
scripts/service.sh restart   # après une mise à jour du code
scripts/service.sh logs      # dernières lignes des journaux
scripts/service.sh uninstall
```

Les variables `TB_*` présentes au moment de `install` sont écrites dans le LaunchAgent. Les autorisations macOS appartiennent alors à `node` : macOS les redemande une fois.

### « T'attend » pour Claude Code (facultatif)

Claude Code signale une demande d'autorisation par un hook. Pour que le board la voie tout de suite :

```sh
python3 scripts/claude-hook.py install     # sauvegarde ~/.claude/settings.json, ajoute un hook HTTP local
python3 scripts/claude-hook.py uninstall   # le retire
```

Le hook ne peut rien approuver ni refuser : il prévient seulement le board, sur `127.0.0.1`.

### Sur le téléphone (facultatif)

**1. Ouvrir la page par Tailscale**

1. Installez [Tailscale](https://tailscale.com/download) sur le Mac et sur le téléphone, connectés au même compte.
2. Activez HTTPS et les noms MagicDNS dans la console d'administration de Tailscale (une fois).
3. Lancez le board avec `TB_TAILSCALE=1` (pour le service : `TB_TAILSCALE=1 TB_VAULT=… scripts/service.sh install`).
4. Publiez la page dans votre réseau Tailscale, une fois (le réglage survit aux redémarrages) :
   ```sh
   tailscale serve --bg http://127.0.0.1:4317
   ```
5. Sur le téléphone, ouvrez `https://<nom-du-mac>.<votre-reseau>.ts.net/` (le nom exact s'affiche avec `tailscale status`), puis « Ajouter à l'écran d'accueil » dans le menu du navigateur.

Le Mac éteint, en veille ou hors de Tailscale, la page affiche « Mac injoignable » et se recharge seule dès qu'il répond.

**2. Recevoir les notifications ntfy**

1. Installez l'application [ntfy](https://ntfy.sh) sur le téléphone.
2. Choisissez un sujet long et aléatoire (sur le serveur public ntfy.sh, quiconque connaît le sujet peut lire les messages) :
   ```sh
   TOPIC="tb-$(openssl rand -hex 12)"
   security add-generic-password -a terminal-board -s ntfy-topic -w "$TOPIC"
   echo "$TOPIC"   # à saisir une fois dans l'application ntfy (« S'abonner »)
   ```
3. Lancez le board avec `TB_NTFY=1`. `scripts/service.sh check` dit si les alertes sont actives et si le lien Tailscale a été trouvé.

Les notifications : une session vous attend depuis 30 secondes (pas pendant que vous êtes au clavier dans un terminal), dérive pendant un bloc, fin d'un bloc minuté, tâche validée qui attend un créneau libre (`TB_NTFY_TASKS=0` pour couper celle-ci). Avec `TB_TAILSCALE=1`, toucher la notification ouvre la page. `TB_NTFY_DRY=1` les écrit dans le journal du serveur au lieu de les envoyer ; `TB_NTFY_SERVER` désigne votre propre serveur ntfy.

## Réglages

| Variable | Rôle | Par défaut |
|---|---|---|
| `TB_VAULT` | Vault Obsidian | `~/Documents/Vault` |
| `TB_PORT` | Port local | `4317` |
| `TB_DRIVE` | Dossier de travail suivi hors terminal (`CLIENTS/<Projet>/`, `PERSO/<Projet>/`) | `~/Drive/WORK` |
| `TB_BILLING` | Devis et factures (`Devis/<Client>/`, `Factures/<Client>/`, noms de fichiers seulement) | `~/Drive/ADMIN/Billing` |
| `TB_REGISTER` | Registre des devis et factures (Markdown) | `<vault>/registre-devis-factures.md` |
| `TB_DATA_DIR` | Données locales du board | `~/.terminal-board` |
| `TB_TAILSCALE` | `1` pour accepter le nom Tailscale du Mac (accès depuis le téléphone) | coupé |
| `TB_NTFY` | `1` pour activer les notifications ntfy | coupé |
| `TB_NTFY_SERVER` | serveur ntfy | `https://ntfy.sh` |
| `TB_NTFY_TASKS` | `0` pour couper la notification « tâche validée » | active avec `TB_NTFY` |
| `TB_NTFY_DRY` | `1` pour journaliser les notifications sans les envoyer | coupé |

Fichiers de configuration (non suivis par git) :

- `config/projects.json` : dossier → projet, quand le nom du dossier ne suffit pas (copier `config/projects.example.json`).
- `config/agenda.json` : agendas à ignorer, mots d'un rendez-vous → projet (copier `config/agenda.example.json`).
- `config/prices.json` : tarifs des modèles pour le coût estimé, à mettre à jour à la main.

## Développement

```sh
npm run dev        # page reconstruite à chaque modification, serveur relancé
npm test           # tests unitaires (node:test)
npm run typecheck
```

Serveur Node + TypeScript ([Hono](https://hono.dev)), état diffusé en direct par SSE ; page Vite + React, polices embarquées (aucun appel réseau).

## Licence

MIT, voir [LICENSE](LICENSE).

# MIGRATION.md — remplacé par la skill `/migrer-projet`

## Vers 0.73.0

Synchroniser via `/maj-workflow`. Rien à faire dans le projet : les maquettes suivantes partent du gabarit
`.claude/workflow/templates/MAQUETTE.html` (une page qui défile, les choix sous chaque écran). Les maquettes
déjà faites restent telles quelles.

## Vers 0.72.0

Synchroniser via `/maj-workflow`, puis lire ce qui suit.

- **Feuille de route** : rien à faire tout de suite. Au premier `/cadrer` ou `/nouveau-plan`, la section
  « Roadmap / jalons » de `PROJECT_BRIEF.md` est **déplacée** dans un nouveau `ROADMAP.md` (gabarit
  `.claude/workflow/templates/ROADMAP.md`), sans réécriture ; ensuite chaque cadrage, chaque plan et chaque
  clôture la met à jour. Un projet qui avait déjà un `ROADMAP.md` à lui le garde : le geste l'aligne sur le
  gabarit (états `à cadrer` / `cadré` / `planifié → P<n>` / `[x] livré`) sans en perdre de ligne.
- **Allow** : ajouter `"Bash(git merge --ff-only:*)"` à `permissions.allow` de `.claude/settings.json` (une
  session de vague parallèle s'en sert pour se recaler sur la branche du plan). `/maj-workflow` le signale.
- **Vagues parallèles** : une vague dont une fiche déclare `Environnement :` autre que `indifférent`
  (navigateur, copie principale) tourne désormais en série. Rien à changer dans les plans écrits.
- **`.gitignore`** : la ligne `.claude/vague-en-cours.json` ajoutée à la main après les incidents de
  novembre peut rester ; le moteur l'exclut aussi lui-même (`.git/info/exclude`).

## Vers 0.71.0

Synchroniser via `/maj-workflow`, puis lire ce qui suit.

- **Rien à faire après `/maj-workflow`** : un nouveau plan ne porte plus `validation-humaine`, et la
  maquette se tranche pendant `/nouveau-plan`.
- **Les plans déjà écrits gardent leurs arrêts.** Une vague marquée `validation-humaine` dans
  `plans/P<n>/index.md` s'arrête encore entre deux vagues. Pour en lever un : retirer `validation-humaine`
  de la ligne de la vague dans `plans/P<n>/index.md`, committer, puis relancer `/orchestrer-plan P<n>`.
- **Étendre un plan ancien qui porte le mot** : `verifier-plan --extension` avertit sans refuser.
- **Une session ne s'arrête plus sur un jugement d'aspect.** À la fin d'un plan, lire `VALIDATION.md` :
  les lignes « choix pris sans toi » sont les choix d'aspect que la session a pris seule. Si l'un d'eux
  ne convient pas, c'est une reprise après coup.

## Vers 0.70.0

Synchroniser via `/maj-workflow`, puis lire ce qui suit.

- **Nettoyer les copies restées dans le projet** : après `/maj-workflow`, lancer une fois
  `node .claude/workflow/bin/prochaine-action.mjs --retirer-copies` dans chaque projet qui a un dossier
  `.claude/worktrees/` (connus : MYO, ebm-msp, extension-firefox, robots-compagnons). Le script ne se
  lance pas seul : la note le dit, il faut le lancer.
- **Lancer un second plan** : `/nouveau-plan` puis `/orchestrer-plan P<n>` dans le dossier où le premier
  plan tourne. Le moteur demande « dans une copie » ou « ici » ; « dans une copie » crée le dossier frère
  `<projet>-P<n>` et te dit d'y ouvrir la conversation. Un plan seul reste dans le dossier principal.
- **Ce qu'il faut remettre dans une copie** : les dépendances (`npm ci` ou équivalent, quelques secondes)
  et les fichiers hors git (`.env*`, `.claude/settings.local.json`, corpus). La liste se met dans
  `.claude/copie-plan.json`. Sans `settings.local.json`, la copie n'a ni hook ni mod.
- **Tant qu'une copie de plan existe, `STATUS.md` ne bouge qu'aux clôtures** : les fichiers communs
  (`TASKS.md`, `STATUS.md`, `VALIDATION.md`) s'écrivent à la clôture du plan, sur `main`.
- **Projets dont `.git` est un fichier** : pas de copie de plan avant `node plugin/bin/rapatrier-git.mjs`
  (voir 0.69.0). Le moteur refuse la copie avec le motif.
- **Dépôt source (Templates)** : la copie d'un plan y est permise si `.claude/settings.local.json` est
  copié dans la copie ; le plugin chargé reste celui du dossier principal (chemin absolu du réglage local).

## Vers 0.69.1

Synchroniser via `/maj-workflow`. Rien à faire dans le projet : la règle « Maquettes » de
`CLAUDE-BASE.md` (publication en Artifact, choix à cocher dans la page) s'applique dès la session
suivante.

## Vers 0.69.0

Synchroniser via `/maj-workflow`, puis lire ce qui suit.

- **Nouvelle question à chaque `/nouveau-plan`** : sessions parallèles activées ou désactivées. Ta
  réponse s'inscrit en tête d'index (`Parallèle : oui | non`). Un plan sans cette ligne reste en série,
  comme avant.
- **Projets dont `.git` est un fichier** (déplacé dans `.gitdirs`) : le parallèle y repasse en série,
  avec la raison au lancement, car la copie isolée est refusée. Pour l'avoir, lancer une fois depuis
  Templates `node plugin/bin/rapatrier-git.mjs` (liste), puis `--appliquer <projet>`. L'original reste
  dans `.gitdirs` comme sauvegarde. Le script ne se lance pas seul : la note le dit, il faut le lancer.
- **Coût du parallèle** : chaque copie réinstalle ses dépendances, de l'ordre de 5 s et 100 Mo par
  session sur un petit projet, à multiplier par le nombre de sessions de la vague.
- **`validation-humaine` écrite hors du gras** : désormais lue et signalée par `verifier-plan`.
- **Identifiants `T-063` reconnus** ; `--lever-bloquant` (lève un bloquant mécanique quand une décision
  écrite le justifie) ; `incident.mjs` écrit l'en-tête d'un incident.
- **Agents en arrière-plan** : le paramètre d'outil est retiré de l'outil `Agent` ; tout agent part en
  arrière-plan, et on attend sa notification avant tout geste qui en dépend.
- **Gabarit de permissions complété** : `.claude/settings.json` peut être signalé DÉRIVE au
  `/maj-workflow` si tu l'as modifié localement.

## Vers 0.67.0

Synchroniser via `/maj-workflow`, puis lire ce qui suit. Rien d'autre à faire côté projet.

- **Plus de parallèle** : un plan qui porte « parallélisable » s'exécute en séquentiel, une session
  après l'autre. Le verrou de vague (`wave.lock`) n'existe plus.
- **Plus d'agents `session-<effort>`** : supprimés au prochain `/maj-workflow`. Le moteur porte
  l'effort directement dans l'appel d'agent.
- **`pastille` ignoré avec avertissement** : le mot n'arrête plus rien. Un plan ouvert qui le porte
  continue ; l'avertissement le signale. **ebm-msp-v2/P14** est le seul plan ouvert concerné (sessions
  S3 à S13, lignes « en clair » et bandeaux « conversation principale ») : ses arrêts passent désormais
  par l'arrêt relayé. Le plan n'a pas à être réécrit.
- **Commandes sans `cd`, gabarit de permissions élargi aux lectures seules** : vérifier
  `.claude/settings.json` au `/maj-workflow` ; il est signalé DÉRIVE s'il a été modifié localement.
- **Voie express** : un petit changement (moins de 150 lignes et 8 fichiers, hors dépendances,
  `n0.json` et zone d'un plan ouvert) se committe sans plan, avec la mention `Express :` dans le
  message ; un script en tient le bilan.

## Vers 0.48.0

Synchroniser le workflow via `/maj-workflow`. Les nouvelles sessions utilisent des listes
`- Lire : `chemin`` et `- Modifier : `chemin` (créer)` pour le vérificateur mécanique.
Les nouveaux index portent `Preuve N0 : requise` ; les anciens restent compatibles et ne
l'adoptent que sur décision explicite. En extension d'un ancien plan, lancer `verifier-plan.mjs`
avec `--extension` (les contrôles mécaniques restent actifs).
N0 final : `node .claude/workflow/bin/n0.mjs --session P<n>/S<k>` ; committer la preuve
`plans/P<n>/S<k>.n0.json` avec les fichiers validés. Tests ciblés : diagnostic seulement.
Revues : `Reprises : 0|1` et `Dépendances : bloquées|libres` ; champ de dépendances absent
avec bloquants = blocage conservateur. Les anciennes revues sans champ Couverture restent
lisibles ; `Couverture : en cours` ne vaut jamais revue terminée.


**Ce document est un renvoi, plus une procédure.** L'historique des migrations successives
(centralisation 2026-07-07 → plugin 2026-08-22 → vendoring 2026-08-24) vivait ici et décrivait, à la
fin, l'inverse du modèle courant : suivre l'ancienne Étape 5 recréait `enabledPlugins` et le double
chargement des skills que la bascule vendorée a précisément éliminés. Il a été retiré le 2026-08-25.

## Ce qu'il faut faire, selon le cas

| Situation | Faire |
| --- | --- |
| Projet neuf (repo vide) | `/nouveau-projet` — interview de cadrage puis instanciation complète |
| Projet existant, jamais outillé ou sous un ancien modèle (plugin, jonction, imports `@…`) | `/migrer-projet` — détecte le modèle en place, nettoie, vendorise |
| Projet déjà vendoré, en retard sur la source | `/maj-workflow` — synchronisation par manifeste |

Les trois skills sont vendorées dans `.claude/skills/` : elles fonctionnent depuis un simple clone,
sans rien installer.

## Vers 0.45.0

Rien à faire côté projet hors `/maj-workflow` : les changements sont l'orchestrateur, `WORKFLOW.md`
et le hook de racine, qui arrivent par la synchronisation. Un point à savoir : un **plan en cours**
dont l'index n'a pas de ligne `Clos :` recevra l'action `cloturer` (déroulement de `fin-de-plan.md`
par l'orchestrateur) à sa toute prochaine fin de plan — jamais retranché, jamais réécrit avant.

## Vers 0.41.0

Rien à faire côté projet hors `/maj-workflow` : les changements sont des textes de skills et deux
comportements de `prochaine-action.mjs`, qui arrivent par la synchronisation. Trois points à savoir :

- Un **plan en cours** dont l'orchestration s'appuyait sur l'ancien préflight délégué à
  `resumeur-git` se termine tel quel — le nouveau préflight (arbre sale rendu par le script) ne
  casse rien en route, il rend `question` au lieu de `lancer` si un fichier non commité intersecte
  la zone de la vague suivante.
- Les **rapports `.echec.md` existants** gardent leurs `## Issues` : l'orchestrateur les relaie
  telles quelles, sans les reformater.
- Un projet qui a déjà ses cinq hooks n'a rien à reprendre ; `/migrer-projet` les exigeait encore
  au nombre de quatre et pouvait déclarer complet un projet qui ne l'était pas — c'est le contrôle
  qui change, pas les hooks.

## Vers 0.40.0

Une mise à jour ordinaire pour tout projet vendoré : chaque session tourne désormais à son effort
écrit. *Remplacé ensuite (P20/S2) : les agents `session-<effort>` sont retirés, le champ `agent` du
moteur porte `{ subagent_type: "general-purpose", model, effort }` et l'effort se passe à l'outil
`Agent` — plus de réserve sur le frontmatter.*

## Vers 0.39.0

**À dire en tête, avant tout le reste** : un projet vendoré en ≤ 0.38.1 exécute encore l'ancien
hook `SessionStart`, sans contrôle de version (C4) — il ne se signalera pas de lui-même en retard.
La première `/maj-workflow` reste donc **manuelle** ; c'est elle, une fois passée, qui arme le
contrôle automatique pour les publications suivantes.

Une fois `/maj-workflow` déroulée sur un projet déjà vendoré :

1. Créer `.claude/n0.json` s'il n'existe pas (commandes reprises de `CLAUDE.md` § Commandes —
   jamais devinées, cf. `n0.mjs`) ; l'ajouter au commit.
2. Committer les `.revue.md` en attente : ils n'étaient jamais versionnés avant 0.39.0, le sont
   depuis (C3) — un `git status` après la synchronisation doit ne rien laisser hors du commit.
3. Pousser (`git pull --rebase` d'abord) : la règle « fin de tour = arbre propre et poussé » (C3)
   s'applique dès cette synchronisation.
4. Un plan déjà en cours (`plans/P<n>/index.md` non fini) reste sur la version de workflow qu'il a
   commencée — le finir tel quel, sauf correctif critique (`correctifCritiqueDepuis` du
   `plugin.json`) : ne pas rebasculer son outillage en cours de route.

## Le seul invariant à connaître hors skill

Un fichier listé dans `.claude/workflow/manifest.json` est **géré** : jamais modifié à la main dans
un projet. Une amélioration remonte au dépôt source (`Templates/plugin/`), est versionnée
(`plugin.json` + `CHANGELOG.md`), puis redescend par `/maj-workflow`.

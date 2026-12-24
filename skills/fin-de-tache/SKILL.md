---
name: fin-de-tache
description: Checklist de fin de tâche et de fin de session — statuts, fichiers de contexte, rapport, commit, push. À dérouler quand une tâche T<n> d'une session S<k> est terminée et validée (N0 OK).
---

# Fin de tâche

## Mode orchestré (ton prompt exige `VERDICT:`)

- Pas de bloc de relance, pas de rapport en prose, pas de `references/fin-de-plan.md` — la clôture
  revient à l'orchestrateur.
- Aucun `.revue.md` ni `.echec.md` supprimé.
- Tu coches `[x]`, jamais `[x]!` (seul qui lit `Bloquant : n`, à l'étape Relecture ci-dessous, pose
  `[x]!`).
- Échec : `.echec.md` commité **sur la branche courante**, jamais `wip/…` — l'orchestrateur partage
  ton arbre.
- Tombée sur un **choix** que tu n'as pas reçu (`EXECUTANT.md`) : committe ton travail en cours (repère
  `Plan: P<n>/S<k>/T<m>`), écris `plans/P<n>/S<k>.question.md` avec ton identifiant d'agent (gabarit :
  `${CLAUDE_PLUGIN_ROOT}/skills/reprendre-echec/references/gabarit-question.md`), committe-le, puis rends
  `VERDICT: QUESTION · MOTIF: <la question> · RAPPORT: plans/P<n>/S<k>.question.md`. Ce n'est pas un échec :
  aucun `.echec.md`. L'orchestrateur te transmet la réponse, tu reprends avec ton contexte.
- Ta **dernière ligne** est `VERDICT: …`, exactement comme ton prompt la dicte.

Hors mode orchestré, ce qui suit s'applique tel quel.

Qui committe/pousse, et quand : `WORKFLOW.md` §4b (domicile). Où vit le statut d'une tâche : §4a (domicile)
— jamais recopié dans un `S<k>.md` ni dans `TASKS.md`.

## Après chaque tâche

1. **N0** : `node .claude/workflow/bin/n0.mjs` (ce dépôt : `plugin/bin/n0.mjs`) — sinon la tâche
   n'est pas finie (index `Preuve N0 : non requise` → N0 sauté, bilan
   `N0 : — (non requise : <motif de sansCommande>)`). **Juste après, avant le N1** : toute skill projet `verif-<chose>`
   (`.claude/skills/`, jamais du workflow vendoré).
2. **N1** si la tâche touchait l'UI : `/verif-visuelle`. Avec navigateur in-app, un défaut N1 se
   corrige maintenant, il ne se reporte pas. Sans (mode checklist de `/verif-visuelle`), il se
   consigne `N1 S<k> : à faire — <écran>` au bilan et au verdict final, et ne bloque pas la tâche.
3. **Bilan** : un seul bloc `## Bilan de session` en fin de `S<k>.md`, créé à la première tâche,
   **réécrit** (pas empilé) aux suivantes — fichiers modifiés · résumé · N0 · N1 · N2 à faire ·
   prochaine action — **toujours**, même sans fichier durable. **Écarts au plan** seulement si le
   bandeau a déclaré une `Latitude`. **Correctif localisé** posé (`WORKFLOW.md` §9a) : en tête du
   bilan.
4. **Commit de la tâche** (§4b). Staging explicite (jamais `-A`, `-a`,
   `commit -a`), `S<k>.md` inclus, repère `Plan: P<n>/S<k>/T<m>` en dernière ligne. Une tâche sans
   fichier de code committe quand même son `S<k>.md`. **Chaque tâche a son repère**, sinon le moteur
   relance la session : une tâche réglée dans le commit d'une autre y ajoute sa propre ligne `Plan:`
   (une ligne par tâche) ; une tâche **sans objet** (condition fausse) se clôt par un commit à son
   repère — `S<k>.md` qui dit pourquoi, ou `--allow-empty` (ETP interactif, atelier-cao, décembre 2026).
   Un commit qui ne porte que `.echec.md` ou `.question.md` ne compte pas comme tâche faite.
5. **Rapport court** dans la conversation : le même contenu que le bilan, en trois lignes.
6. **Skill projet ?** Une procédure dictée ou déroulée ≥2 fois → proposer `.claude/skills/<nom>/`
   (jamais silencieusement). Un contrôle manuel revenu ≥2 fois → proposer `verif-<chose>` (point 1).
7. **Fichier géré modifié** (`.claude/workflow/manifest.json`) ? → réparer dans le dépôt source,
   publier, `/maj-workflow` ici — pas un commit local.
8. **Le workflow a cassé pendant la tâche** ? → `node .claude/workflow/bin/incident.mjs <slug> --plan P<n>/S<k>/T<m>
   --environnement "<…>" --etape "<…>" --nature <…>` (`plugin/bin/` dans ce dépôt) écrit l'en-tête de
   `docs/workflow/incidents/<date>-<slug>.md` ; ne remplir que les trois sections (règle : `WORKFLOW.md` §9b),
   puis le stager avec le commit de la tâche.

Tâche qui touche `plugin/**` dans ce dépôt source (pas vendoré) → ouvrir `references/fin-de-plan.md`
section « 8b », avant de committer.

## Fin de session

9. **Statut** : `index.md` du plan → `[x]`, avec la date, dans le commit du point 10 — cocher **sa
   propre ligne**, et elle seule. Coche `[x]`. **Sauf** si ton prompt dit que tu tournes dans une copie
   isolée (vague parallèle) : ne coche pas l'index, le moteur le fait à la collecte.
   Seul qui lit `Bloquant : n` (l'étape Relecture, point 13) pose `[x]!`.
10. **Contexte** : d'abord `node plugin/bin/prochaine-action.mjs --suivi-commun` (`.claude/workflow/bin/` si
    vendoré) ; `ecrire` → `STATUS.md` à jour, les autres fichiers **seulement si leur contenu change** ;
    `reporter` (copie de plan, ou une copie existe) → ne pas les écrire, le dire au bilan : la clôture le
    fait. **Sauf** en copie isolée (vague parallèle) : ni `STATUS.md` ni `TASKS.md`, conflit à la fusion.
11. **N2** : `VALIDATION.md` (même consigne `--suivi-commun`), uniquement le jugement humain encore EN
    ATTENTE — supprimer ce qui est déjà tranché.
12. **Plafonds** dépassés (hook) → `/purge-contexte` maintenant, pas plus tard.
13. **Relecture** (chaînage manuel seulement — en mode orchestré, l'orchestrateur s'en charge, cf.
    « Mode orchestré » en tête de ce fichier) :
    - session `low`, ou `Zone modifiée : aucune` dans l'`index.md` → sautée, une ligne au bilan
      (« Relecture : sautée (low/zone aucune) ») ;
    - sinon, lancer `relecteur-session`, **notification de fin attendue avant de poursuivre** (`WORKFLOW.md` §5), avec la session à relire. Agent
      introuvable : repli `workflow:relecteur-session`, puis `general-purpose` tenant le rôle décrit
      dans `relecteur-session.md` ;
    - committer le `.revue.md` qu'il a déposé (`revue(P<n>): S<k> relue, <n> bloquant`, repère
      `Plan: P<n>/S<k>`), et poser `[x]!` dans l'index (point 9) si `Bloquant ≥ 1`.
14. **Push** : `git pull --rebase` puis `git push` — arbre propre et poussé avant de rendre la
    main. Branche `wip/`, cas cloud : `WORKFLOW.md` §4b (domicile). **En mode orchestré, jamais
    `wip/`** — cf. « Mode orchestré » en tête. Exemptions : pas de remote, remote injoignable
    (signalé, non bloquant).

Session suivante du plan prête, ou vague/plan à collecter → **bloc de relance obligatoire**, sans
exception : ouvrir `references/bloc-de-relance.md`.

Toutes les sessions du plan exécutées et validées, **hors mode orchestré** (la clôture orchestrée
revient à l'orchestrateur, cf. « Mode orchestré » en tête) → ouvrir `references/fin-de-plan.md`.

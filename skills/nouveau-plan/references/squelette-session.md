# Squelette `plans/P<n>/S<k>.md`

Annexe de `/nouveau-plan` Étape 4 — à ouvrir **au moment d'écrire le fichier**, pas avant. Les
règles qui gouvernent ce qu'on y met sont restées dans le corps de la skill ; ici, la forme.

```md
# P<n> · S<k> — <titre>   (rédigé par Opus)

<!-- Bandeau = les ÉCARTS au défaut, rien d'autre, au plus 6 lignes `>` (`verifier-plan.mjs`
     avertit au-delà). Garde seulement les lignes dont l'écart existe, supprime les autres ; sans
     aucun écart, pas de bandeau. Modèle, effort et vague viennent de l'`index.md` : ne pas les
     recopier. Défauts : environnement indifférent, régime fixé (`main`, livrable = commits sous gate
     N0), latitude libre, correctif localisé autorisé. Les règles d'exécutant (UNIQUEMENT les tâches
     de la fiche, design fixé, arrêt sur un choix) sont dans `EXECUTANT.md`, lu par la première ligne
     « Lire » : ne pas les recopier non plus. -->

> **Environnement : Desktop (navigateur requis)** — N1 au navigateur in-app (`WORKFLOW.md` §6)
> **Régime : ouvert** (exploration) — branche jetable nommée ET poussée (jamais `main`), budget
> écrit, réponse positive ET négative décrites ; livrable = mesure + réfutations + code candidat
> **Latitude : <restriction>** — <la raison, en une ligne : sans raison écrite, c'est un écart>
> **Correctif localisé : interdit** — <raison : zone sensible, état coûteux à annuler>

- Date : YYYY-MM-DD · Branche : <ou — ; obligatoire (nommée, poussée) si Régime : ouvert>

## Lire (commun à la session — point de départ, pas une clôture)
- Lire : `${CLAUDE_PLUGIN_ROOT}/EXECUTANT.md`
<ajouter les lectures communes au même format, une ligne par chemin>
<fichiers + portée précise (section / fonction / lignes) — point de départ de la lecture ; elle
 reste ouverte au-delà (`WORKFLOW.md` §1) — seule l'écriture reste bornée à « Modifier » / la
 zone du plan>

## Hors périmètre
<ce qu'il ne faut PAS toucher / faire — vaut pour toute la session. **Jamais l'instrument qui note
 la session** : si une gate s'appuie sur un oracle, un validateur ou un script de score du dépôt, il
 reste inspectable et contestable. Geler la cible est juste ; geler le thermomètre a produit cinq
 plans d'optimisation contre un juge qui sous-comptait (décision du 2026-09-14). Un interdit
 d'écriture ici ne couvre pas le correctif localisé (`WORKFLOW.md` §9a) : une session de mesure qui
 trouve un défaut mesuré et petit le corrige plutôt que d'échouer.>

---

## T<n> — <titre>

### Objectif
<1-2 lignes : le quoi>

### Pourquoi
<1-2 lignes : ce que cette tâche débloque dans le plan, ou ce qu'elle change pour qui se sert du
 produit. C'est l'intention — ce qui permet à l'exécutant de trancher si une consigne s'avère
 ambiguë en cours de route, et à un humain de comprendre la tâche sans lire le code.>

### Décision clé
<ce qu'il faut savoir sans relire le repo ; pointer une décision précise, ex. « docs/decisions/2026-07-12-auth.md »>

### Référence
<optionnel : chemin d'un code à imiter, un script qui fait déjà la chose, une maquette — et ce
 qu'il faut y regarder. « Fais comme là » remplace six lignes d'étapes (mesure B4).>

### Lire / Modifier
- Lire : `chemin-existant`
- Modifier : `chemin-existant`
- Modifier : `nouveau-chemin` (créer)
<!-- Une ligne par chemin ; pas de glob ni d’accolades. Le script verifier-plan.mjs les contrôle. -->
<en plus du commun : lectures spécifiques ; fichiers à modifier/créer — liste exhaustive, **ceinture
 comprise**. La ceinture, c'est ce qui fige les sorties des fichiers modifiés : fixtures golden,
 compteurs codés en dur, métadonnées validées au build. Toucher un générateur les casse
 mécaniquement — ce n'est pas une régression. Les chercher avant de clore (grep des chemins de
 sortie dans `tests/` et les fixtures) et les inclure avec leur règle de refix. Hors périmètre,
 elles rendent la gate N0 inatteignable par construction. Ceinture non identifiée → l'écrire tel
 quel : « l'exécutant l'ajoute au périmètre et le signale, sans s'arrêter » — un élargissement
 signalé coûte moins qu'un arrêt (2026-09-13 : trois arrêts, trois arbitrages, deux tours perdus).>

### Étapes
1. …

### Validation
- **N0 auto (bloque le commit)** : `node ${CLAUDE_PLUGIN_ROOT}/bin/n0.mjs --session P<n>/S<k>`
  (projet vendoré : `node .claude/workflow/bin/n0.mjs`) → <résultat attendu> — **jamais un
  sous-agent** : la commande s'exécute au premier plan, comme toute commande. Index
  `Preuve N0 : non requise` : écrire `— (non requise : <motif de sansCommande>)` à la place de la
  commande (`verifier-plan.mjs` l'accepte alors)
- **Tests** : <créés/mis à jour : fichiers, cas couverts> — ou « — » justifié en 1 ligne
- **N1 visuel auto** : <écran/parcours à vérifier au navigateur in-app, ou `—`> → `/verif-visuelle`
- **N2 humain (jugement esthétique/UX)** : <checklist ou `—`> → à consigner dans `VALIDATION.md` ; n'arrête pas la session
- **Anti-raccourci** : <ce qui ressemblerait à un PASS sans en être un, ou `—`>

### Si bloqué
Trois critères d'arrêt, liste fermée (`WORKFLOW.md` §1) — le reste se corrige et se rapporte après,
ce n'est pas un STOP :
1. un geste **irréversible** ;
2. un **contrat public / schéma / dépendance** à changer ;
3. l'**objectif** du plan qui bouge.

Un choix d'aspect rencontré en route n'en est pas un : suivre `DESIGN_SPEC.md` et la maquette, sinon
l'option la plus sobre, consignée dans `VALIDATION.md` (« choix pris sans toi : … »), et continuer.
<préciser ici le choix propre à cette tâche s'il en existe un parmi ces trois — jamais « ce qui
 pourrait casser ». Jamais « ne corrige pas ici » : un défaut mesuré et petit relève du correctif
 localisé (`WORKFLOW.md` §9a). Un geste humain préalable (quitter une application, installer un outil)
 se vérifie en premier geste — absent → `FAIL` environnement ; aucun arrêt de l'orchestrateur.>

### Message de commit (appliqué par la session elle-même)
<!-- Seul endroit où vit ce message : la colonne « Message de commit » n'existe plus dans l'index. -->
`<type(scope): message>`
Dernière ligne du commit, obligatoire : `Plan: P<n>/S<k>/T<m>` — c'est le repère qui rend la tâche
retrouvable ensuite (`git log --grep`), et par lequel l'orchestrateur lit le verdict d'une session
(§5b).

---

<répéter le bloc T<n> pour chaque tâche de la session>

## Bilan de session
<un seul bloc, créé à la première tâche, réécrit — pas empilé — aux tâches suivantes : fichiers
 modifiés · résumé · N0 · N1 · N2 à faire · prochaine action (`/fin-de-tache` point 3)>

## Fin de session
Dérouler `/fin-de-tache`.
```

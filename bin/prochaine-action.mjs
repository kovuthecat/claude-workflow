#!/usr/bin/env node
// Moteur d'actions d'un plan — contrat C2 complet
// (docs/decisions/2026-09-17-autonomie-par-defaut-etat-scripte-push-par-session.md). S2 a écrit la
// moitié « lecture » (l'état) ; S10 ajoute la moitié « décision » (quoi faire ensuite), sur les
// tables de `plugin/skills/orchestrer-plan/references/remediation.md` reprises telles quelles.
//
// POURQUOI CE FICHIER EXISTE
// Budget, table nature → modèle, dépendances et recoupement par les commits sont déterministes ;
// les faire suivre en prose par un modèle est la première source d'erreurs d'aiguillage, payées en
// sessions Opus (P6/S10). Un moteur écrit sur un parseur non éprouvé se débogue deux fois : le
// parseur d'index (ci-dessous, inchangé depuis S2) reste couvert par des fixtures copiées d'index
// réels (tests/fixtures/plans/).
//
// USAGE
//   node plugin/bin/prochaine-action.mjs P<n> [--json]        → une action (ce que fait l'orchestrateur)
//   node plugin/bin/prochaine-action.mjs P<n> --etat [--json] → seulement l'état dérivé (diagnostic)
//   node .claude/workflow/bin/prochaine-action.mjs P<n> [--json]   (projet vendoré)
//   node plugin/bin/prochaine-action.mjs P<n> --appliquer [--json] → les gestes MÉCANIQUES, puis l'action
//        qui demande un agent ou un humain (P20/S7/T11, ci-dessous « --appliquer »)
//   node plugin/bin/prochaine-action.mjs --retirer-copies → geste autonome, SANS numéro de plan (P22/S1/T2) :
//        balaie les restes de copies de session sous `.claude/worktrees/` — dossiers orphelins (absents de
//        `git worktree list`, sans `.git`), copies enregistrées déjà fusionnées, branches `worktree-agent-*`
//        sans copie et fusionnées (`git branch -d`, jamais `-D`) — liste ce qui est retiré et ce qui reste,
//        n'écrit aucun commit ; sortie 0 si aucun dossier ne reste, 1 sinon. Ne touche jamais une copie
//        enregistrée qui n'est pas celle d'une session déjà fusionnée (une session en vol y travaille).
//        Depuis le dossier principal, retire aussi les copies des plans clos sur `origin/main` (P22/S5/T9, ci-dessous).
//        Le même balayage tourne à chaque `--collecter`, à l'action `cloturer` et à `--cloture-faite` ; tant
//        qu'un dossier reste, `--cloture-faite` rend la question `copies-restantes` au lieu de `fini`.
//   node plugin/bin/prochaine-action.mjs --suivi-commun [--json] → geste autonome, lecture seule (P22/S3/T5) :
//        `ecrire` ou `reporter` (+ motif). `reporter` sur une branche `plan/P<n>`, et dans tout dossier du dépôt tant
//        qu'une copie de plan existe (`git worktree list`) : `TASKS.md`, `STATUS.md`, `VALIDATION.md`,
//        `ROADMAP.md`, `PROJECT_BRIEF.md`, version et `CHANGELOG.md` s'écrivent à la clôture de chaque plan. La consigne part aussi
//        dans l'annonce de `lancer` (champ `suiviCommun`) et dans le prompt d'une session de vague parallèle.
//
// PLANS EN PARALLÈLE (P22/S3) — une copie par plan, dossier frère `<parent>/<nom du dossier>-P<n>`, branche `plan/P<n>` :
//   - registre `.claude/plan-en-cours.json` (non suivi, exclu par `.git/info/exclude`) : liste `{ plan, depuis }`
//     des plans commencés dans CE dossier, écrite au premier `lancer` sous `--appliquer`, entrée retirée à `Clos :` ;
//   - avant toute décision : dossier copie d'un AUTRE plan → question `mauvaise-copie` ; plan qui a une copie ou une
//     branche `plan/P<n>` (locale ou `origin/`) → action `ouvrir-copie` (sous `--appliquer`, la création est d'abord
//     reprise là où elle s'est arrêtée) — jamais d'exécution ici d'un plan qui a sa copie ;
//   - premier `lancer` d'un plan alors qu'un autre est commencé ici (registre, ou commits `Plan: P<a>/` d'un plan non
//     clos aux sessions non cochées) → question `second-plan` (`copie`, puis `ici`), une fois par plan :
//     `--appliquer --reponse-second-plan ici` garde la réponse dans le registre ; `… copie` crée la copie, chaque
//     étape seulement si son effet manque (fetch, branche depuis `origin/main`, worktree, `push -u`, fichiers locaux :
//     `.claude/settings.local.json` et la liste `copier` de `.claude/copie-plan.json`), puis rend `ouvrir-copie`.
//     `.git` du dossier principal en fichier (ou dépôt source sans `settings.local.json`) : seule l'option `ici` ;
//   - dans la copie : le plan se déroule comme dans le dossier principal, poussé vers `origin/plan/P<n>` (jamais vers
//     `main` avant la clôture) ; vagues `Parallèle : oui` en série (motif « copie de plan »), sans `--lancee`.
//   - clôture dans la copie (P22/S5/T8), à chaque passage de l'action `cloturer` sous `--appliquer` : `git fetch`, puis
//     `merge --no-ff origin/main` dans `plan/P<n>` si elle n'y est pas (message `Fusion main dans plan/P<n>`, sans ligne
//     `Plan: P<n>/S<k>/` : les preuves N0 des sessions restent valides, sonde P22/S2 M4) — conflit → `merge --abort`,
//     question `fusion-cloture` ; N0 complet (sans `--session`) sur le résultat dès qu'une fusion n'est pas couverte par
//     un N0 vert (marque dans le dossier Git de la copie) — rouge → question `n0-apres-fusion`, rien vers `main`. Le
//     suivi commun s'écrit là, et là seulement (texte de `cloturer`). `--cloture-faite` pose `Clos :` puis pousse le
//     même commit vers `main` et `plan/P<n>` (`push --atomic`) ; refusé parce que `main` a bougé → fusion, N0 et push
//     repris, trois fois au plus, puis question `main-en-mouvement`. `fini` dit de fermer la conversation : la copie
//     est retirée depuis le dossier principal ;
//   - retrait (P22/S5/T9), depuis le dossier principal SEULEMENT (une copie ne se retire pas depuis elle-même, M7b) :
//     au prélude de tout appel `--appliquer`, à chaque balayage et par `--retirer-copies`, après `git fetch --prune` —
//     plan clos sur `origin/main` et branche contenue dans `origin/main` → copie retirée (même règle de sûreté que les
//     copies de session), branche locale et distante supprimées, entrée retirée du registre. Plan non clos : jamais
//     touché. Hors ligne : rien n'est retiré, une ligne le dit ;
//   - dossier principal : des commits entrants qui portent une fusion (clôture d'une copie) se récupèrent par
//     `pull --no-rebase` — un rebase périmerait les preuves N0 locales non poussées (sonde M5) ; conflit →
//     `merge --abort`, question `fusion-entrante`.
//
// LECTURE SEULE (sauf `--appliquer`). L'état se dérive de deux sources, et d'elles seules :
//   - l'ARBRE DE TRAVAIL (commité ou non — le code lit le disque, pour de bonnes raisons : rapport
//     d'échec pas encore commité) : la table, l'ordonnancement et les statuts `[x]` de
//     `plans/P<n>/index.md`, les lignes mécaniques de `plans/P<n>/S<k>.echec.md`, les lignes
//     `Bloquant :` / `Couverture :` / `Reprises :` de `plans/P<n>/S<k>.revue.md` ;
//   - GIT : les commits de tâche (repères `Plan: P<n>/S<k>/T<m>`), les versions commitées des
//     `.echec.md` (compteurs, ligne `Premisse :`, y compris supprimés au PASS), une revue ajoutée puis
//     supprimée, l'avance/retard sur l'amont, l'historique partiel (clone `--depth`).
// Jamais un état deviné : un index illisible rend une erreur nommée ; un historique partiel qu'on ne
// peut pas compléter rend une `question` (source `historique-partiel`) sans rien conclure.
//
// SORTIE : chaque action porte un champ `texte` (P20/S5/T8) : le texte FINAL à relayer tel quel —
// annonce de vague (`lancer`), question avec ses options et « reste lançable » calculé (`question`),
// rapport tiré du disque (`fini`), une phrase pour les autres. Sa première ligne est celle d'avant
// (`<action> — …` ; `pousser`, `fini`, `cloturer` nus) : c'est ce que lisent `noter.mjs` et les mods.
// Action `ouvrir-copie` (P22/S3/T4) : `{ plan, dossier, branche, manquants | aRecreer, depotSource? }` — le plan
// s'exécute dans `dossier` ; le texte dit d'y ouvrir la conversation et d'y lancer `/orchestrer-plan P<n>`, et ce qui
// reste à la charge de l'utilisateur (dépendances, fichiers hors git absents de la copie). Le moteur n'ouvre jamais
// de conversation lui-même (WORKFLOW.md §9c).
// Avec --json, l'objet (champ `texte` compris) ; sans --json, le `texte`, puis — pour la skill qui
// lit encore les champs — une ligne `— données de l'action …` et les champs de l'action. Code 0
// si l'index a pu être lu (quel que soit l'état des sessions qu'il décrit), 2 si l'index est
// illisible ou si le plan est absent.
//
// Actions `lancer`, `reprendre`, `enqueter` : chaque session/appel porte `agent: { subagent_type:
// "general-purpose", model: "<sonnet|opus|haiku>", effort: "<low|medium|high|xhigh>" }`, prêt à
// recopier dans un appel `Agent(...)` (l'effort se passe à l'outil, il prime sur l'agent) —
// jamais une valeur que le modèle transforme lui-même (D2,
// docs/decisions/2026-09-22-flous-du-workflow.md). Modèle hors Sonnet|Opus|Haiku : pas de champ
// `agent`, un `avertissement` nommant la valeur.
//
// État `en-attente` (P20/S6/T9, arrêt relayé) : une session qui tombe sur un choix écrit
// `plans/P<n>/S<k>.question.md` (gabarit : `reprendre-echec/references/gabarit-question.md`), le commite,
// et rend `VERDICT: QUESTION`. Le fichier porte la question, ses options, l'identifiant d'agent et la
// réponse. Sans `Réponse :` remplie → `question` (source `attente-reponse`) ; avec réponse → `transmettre`
// (`SendMessage` à `agent`, `message` = la réponse) ; avec réponse et `Agent : introuvable` (ou `—`) →
// `reprendre` à froid, dont le `prompt` fait lire le fichier. Hors budget dans les trois cas : l'état
// passe avant `echec`, le moteur ne lit ni ne compte `Tentatives :`.
//
// Plan `Parallèle : oui` (P21/S7) : `lancer` porte `parallele: true`, toutes les sessions lançables de la vague,
// chaque `agent` avec `isolation: "worktree"` et un `prompt` (copie isolée : ni coche, ni `STATUS.md`, ni
// `TASKS.md`, ni push) ; ou `parallele: false` + `motifSerie` et une seule session (zones qui se recoupent, `.git`
// en fichier, racine introuvable, relance en série). Une vague dont une copie tourne rend `attendre`. Un plan
// sans la ligne (ou `non`) : aucun de ces champs, sorties identiques à 0.68.0.
//
// Avant un `lancer` : l'arbre non commité est croisé avec la zone de chaque session de la vague (D1,
// même décision). Recoupement, zone illisible ou `git status` en échec → `question` source
// `arbre-sale`, motifs : fichiers touchés dans une zone, « zone illisible : <segment> », « arbre
// invérifiable ».
//
// `--appliquer` (P20/S7/T11, point 10b de la revue externe du 2026-10-13) : le moteur FAIT les gestes
// mécaniques que l'orchestrateur faisait à la main — et en oubliait (mesure de référence, constat C) —
// puis rend l'action qui demande un agent ou un humain. Sans `--appliquer`, rien n'est écrit : les mods
// et `noter.mjs` lisent le moteur sans le modifier.
//   Gestes : cocher `[x]` une session dont les tâches sont commitées et la preuve N0 valide ; `[x]` →
//   `[x]!` quand sa `.revue.md` porte `Bloquant : n > 0` ; committer une `.revue.md` déposée ;
//   `valider-n0` (N0 `--session`, preuve committée si vert, jamais fabriquée) ; `pousser` (conflit →
//   `rebase --abort`, question `rebase`) ; supprimer, par un commit, le `.echec.md` ou le `.question.md`
//   d'une session qui a repris et commité une tâche depuis (ou le `.echec.md` resté chez une session cochée) ;
//   incrémenter ou créer `Remédiation Opus :` à
//   la première passe Opus rendue ; clôture, points 1-3 et 5 de `fin-de-plan.md`.
//   Options : `--premisse <verdict> <preuve>` (écrit la ligne `Premisse :` du rapport en attente de
//   vérification) · `--interruption S<k> --agent <id>` (`.echec.md` de coupure par quota) ·
//   `--valider-vague <w>` (`· validée`, après le « oui » de l'utilisateur) ·
//   `--lever-bloquant S<k> <docs/decisions/…>` (P21/S2/T5 : une décision écrite justifie le bloquant de
//   revue d'une session faite — `Dépendances : libres` et `Bloquant levé :` écrits dans sa `.revue.md`,
//   un commit ; refus, code 2, sans décision existante sous `docs/decisions/` ou sans bloquant) ·
//   `--lancee S<k> --agent <id>` (P21/S7/T16 : plan `Parallèle : oui`, la session vient d'être lancée dans sa
//   copie — inscrite dans `.claude/vague-en-cours.json`, non suivi, elle est `en-cours` et jamais relancée) ·
//   `--collecter S<k> [--agent <id>]` (à chaque verdict, quel qu'il soit : `merge --no-ff` de sa branche, message
//   `Fusion P<n>/S<k>` sans `Plan: P<n>/S<k>/` ; copie et branche retirées, désinscription ; conflit →
//   `merge --abort`, copie conservée, question `fusion-conflit`) · `--relancer-en-serie S<k>` (après un conflit :
//   désinscrite, relancée seule dans l'arbre courant) · une `--interruption` sur une session inscrite fusionne
//   d'abord les commits partiels de sa branche ·
//   `--cloture-faite` (les
//   points 4 et 6 de `fin-de-plan.md`, jugement, sont faits : le moteur pose `Clos :`, pousse, rend `fini`) ·
//   `--tours-max <n>` (diagnostic : borne de l'enchaînement, par défaut sessions × 4).
//   D'ABORD, à chaque appel : les écritures laissées non commitées par un appel interrompu (`index.md`,
//   `.echec.md`, `.question.md`, `*.n0.json` du plan ; une `.revue.md` avec son message de revue) sont
//   committées — un arrêt entre écriture et commit ne laisse jamais un arbre sale à une question humaine.
//   Chaque geste est UN commit (staging explicite des seuls fichiers touchés, jamais `--no-verify`),
//   dernière ligne `Plan: P<n>[/S<k>]`. Le moteur se rappelle lui-même après chaque geste : un plan qui
//   finit rend `fini` dans le même appel. Sortie : une ligne `appliqué — <geste>` par geste (aucune
//   autre ligne n'en commence), puis l'action finale et son `texte` ; avec `--json`, l'action et
//   `appliques: [...]`. Une écriture ou un push qui échoue → `question` source `ecriture-echec` ; plus de
//   gestes que la borne → `question` source `boucle-appliquer` (jamais une boucle infinie).

import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync, statSync, lstatSync, mkdirSync, realpathSync, cpSync, appendFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, relative, isAbsolute, resolve, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifierPreuve } from './preuve-n0.mjs';
import { lireIndexTexte, normaliserSimple, parseTaches, MOTIF_TACHE, cheminsDeZone, recoupementsDeZones } from './lire-index.mjs';
import { racineDepot as racineDepotDuHook } from '../hooks/lib.mjs';

const RACINE = process.cwd();

const args = process.argv.slice(2);
const plan = args.find((a) => /^P\d+$/.test(a)) ?? ''; // '' : geste hors plan (`--retirer-copies`)
const etat = args.includes('--etat');
const json = args.includes('--json');
const appliquer = args.includes('--appliquer') && !etat;
// Geste autonome (P22/S1/T2) : balaie les restes de copies de session, sans numéro de plan, sans commit.
const optRetirerCopies = args.includes('--retirer-copies');
// Geste autonome (P22/S3/T5) : le suivi commun s'écrit-il maintenant (`ecrire`) ou à la clôture (`reporter`) ?
const optSuiviCommun = args.includes('--suivi-commun');

if (optRetirerCopies && args.length > 1) {
  console.error('prochaine-action: --retirer-copies s\'utilise seul, sans numéro de plan ni autre option');
  process.exit(2);
}
if (optSuiviCommun && args.some((a) => a !== '--suivi-commun' && a !== '--json')) {
  console.error('prochaine-action: --suivi-commun s\'utilise seul (ou avec --json), sans numéro de plan ni autre option');
  process.exit(2);
}
if (!plan && !optRetirerCopies && !optSuiviCommun) {
  console.error('prochaine-action: indiquer un plan (ex. P6)');
  process.exit(2);
}

// Options de `--appliquer` : une option sans `--appliquer` est une erreur d'usage, jamais ignorée en silence.
const VERDICTS_PREMISSE = ['refutee', 'confirmee', 'indecidable'];
function erreurUsage(motif) {
  console.error(`prochaine-action: ${motif}`);
  process.exit(2);
}
function valeursOption(nom, n) {
  const i = args.indexOf(nom);
  if (i < 0) return null;
  const valeurs = args.slice(i + 1, i + 1 + n);
  if (valeurs.length < n || valeurs.some((v) => v.startsWith('--'))) erreurUsage(`${nom} attend ${n} valeur(s)`);
  return valeurs;
}
const optPremisse = valeursOption('--premisse', 2);
const optInterruption = valeursOption('--interruption', 1)?.[0] ?? null;
const optAgent = valeursOption('--agent', 1)?.[0] ?? null;
const optValiderVague = valeursOption('--valider-vague', 1)?.[0] ?? null;
const optToursMax = valeursOption('--tours-max', 1)?.[0] ?? null;
const optLeverBloquant = valeursOption('--lever-bloquant', 2);
const optClotureFaite = args.includes('--cloture-faite');
// Vague parallèle (P21/S7/T16) : inscription d'une session lancée dans sa copie, collecte de son verdict,
// relance en série après un conflit de fusion.
const optLancee = valeursOption('--lancee', 1)?.[0] ?? null;
const optCollecter = valeursOption('--collecter', 1)?.[0] ?? null;
const optRelancerEnSerie = valeursOption('--relancer-en-serie', 1)?.[0] ?? null;
// Second plan (P22/S3/T4) : la réponse à la question `second-plan` — `copie` crée la copie du plan, `ici` est gardée.
const optReponseSecondPlan = valeursOption('--reponse-second-plan', 1)?.[0] ?? null;
if (!appliquer && (optPremisse || optInterruption || optAgent || optValiderVague || optToursMax || optLeverBloquant || optClotureFaite || optLancee || optCollecter || optRelancerEnSerie || optReponseSecondPlan)) {
  erreurUsage('--premisse, --interruption, --agent, --valider-vague, --lever-bloquant, --lancee, --collecter, --relancer-en-serie, --reponse-second-plan, --tours-max et --cloture-faite demandent --appliquer');
}
if (optReponseSecondPlan !== null && !['ici', 'copie'].includes(optReponseSecondPlan)) erreurUsage(`--reponse-second-plan attend ici ou copie, reçu "${optReponseSecondPlan}"`);
if (optLeverBloquant && !/^S\d+$/.test(optLeverBloquant[0])) erreurUsage(`--lever-bloquant attend S<k> puis le chemin d'une décision, reçu "${optLeverBloquant[0]}"`);
if (optPremisse && !VERDICTS_PREMISSE.some((v) => normaliserSimple(optPremisse[0]).startsWith(v))) {
  erreurUsage(`--premisse : verdict "${optPremisse[0]}" inconnu (refutee, confirmee ou indecidable attendus)`);
}
if ([optInterruption, optLancee, optCollecter, optRelancerEnSerie].filter(Boolean).length > 1) {
  erreurUsage('--interruption, --lancee, --collecter et --relancer-en-serie s\'excluent : une session, un geste par appel');
}
if (optInterruption && !optAgent) erreurUsage('--interruption S<k> et --agent <identifiant> vont ensemble');
if (optLancee && !optAgent) erreurUsage('--lancee S<k> et --agent <identifiant> vont ensemble');
if (optAgent && !optInterruption && !optLancee && !optCollecter) erreurUsage('--interruption S<k> et --agent <identifiant> vont ensemble (ou --lancee S<k>, ou --collecter S<k>)');
if (optAgent && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(optAgent)) erreurUsage(`--agent attend l'identifiant de l'agent (lettres, chiffres, - _ .), reçu "${optAgent}"`);
for (const [nom, valeur] of [['--interruption', optInterruption], ['--lancee', optLancee], ['--collecter', optCollecter], ['--relancer-en-serie', optRelancerEnSerie]]) {
  if (valeur && !/^S\d+$/.test(valeur)) erreurUsage(`${nom} attend S<k>, reçu "${valeur}"`);
}
if (optValiderVague !== null && !/^\d+$/.test(optValiderVague)) erreurUsage(`--valider-vague attend un numéro de vague, reçu "${optValiderVague}"`);
if (optToursMax !== null && !/^[1-9]\d*$/.test(optToursMax)) erreurUsage(`--tours-max attend un entier ≥ 1, reçu "${optToursMax}"`);

// ── git, best-effort, jamais bloquant (style maison : plugin/bin/collecter-incidents.mjs) ────────
/** Sortie brute de git, espaces de tête compris — `git status --porcelain` commence par un espace pour un
 * fichier suivi modifié (` M chemin`) : la rogner décalait le premier chemin (P20/S6, défaut mesuré). */
function gitBrut(...a) {
  try {
    return execFileSync('git', a, {
      cwd: RACINE,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 8000,
      // Sans `maxBuffer`, Node coupe à 1 Mo : le journal complet d'un projet qui a quelques dizaines de plans le
      // dépasse (constat 2026-12-20, EBM-MSPv2 : `ENOBUFS` avalé, repères `Plan:` perdus, session faite relancée).
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (e) {
    // Jamais bloquant, mais jamais muet sur ce cas : un `null` ici fait relancer une session déjà faite.
    if (e?.code === 'ENOBUFS') process.stderr.write(`prochaine-action : git ${a[0]} a dépassé le tampon de lecture — état possiblement faux\n`);
    return null;
  }
}

function git(...a) {
  return gitBrut(...a)?.trim() ?? null;
}

// ── Branche de plan (P22/S3) : `plan/P<n>`, celle d'une copie de plan ─────────────────────────────────
function brancheDuPlan(p) { return `plan/${p}`; }
/** `P<n>` si `b` est une branche de plan, sinon `null`. */
function planDeLaBranche(b) { return /^plan\/(P\d+)$/.exec(b ?? '')?.[1] ?? null; }
/** Branche extraite dans le dossier courant (`null` : tête détachée ou git en échec). */
function brancheCourante() { return git('symbolic-ref', '--quiet', '--short', 'HEAD'); }
function refExiste(ref) { return git('rev-parse', '--verify', '--quiet', ref) !== null; }
function distantOrigin() { return git('remote', 'get-url', 'origin') !== null; }
/** `a` est-il contenu dans `b` (ancêtre ou égal) ? `false` si l'un des deux manque. */
function estContenu(a, b) { return gitBrut('merge-base', '--is-ancestor', a, b) !== null; }
// La branche d'intégration telle que le distant la porte (P22/S5) : c'est elle, après `fetch`, qui juge qu'une copie
// de plan est fusionnée — jamais le `main` local, qui peut ne pas avoir récupéré la clôture.
const REF_MAIN_DISTANTE = 'refs/remotes/origin/main';
/** Le dossier courant est-il la copie de CE plan (branche `plan/P<n>`) ? */
const estCopieDuPlan = () => planDeLaBranche(brancheCourante()) === plan;
/** Le `.git` de `dossier` est-il un dossier ? Un fichier : copie liée (worktree) ou dossier Git déplacé. */
function estDossierGit(dossier) {
  try { return lstatSync(join(dossier, '.git')).isDirectory(); } catch { return false; }
}

// `racineDepot` : celle de `plugin/hooks/lib.mjs` (bin/ et hooks/ sont vendorés côte à côte,
// `sync-workflow.mjs`) — plus de copie à tenir synchronisée à la main (P20/S4/T6). `null` si la racine ne
// peut pas être établie avec certitude (worktree lié d'un dépôt à `.git` déplacé, sonde du 2026-09-24,
// plans/P10/S1.md) — jamais une racine devinée.
const racineDepot = () => racineDepotDuHook(RACINE);

/** Rebase en cours (fusion ou apply) : jamais résolu depuis un script, toujours une `question`
 * (T5, P10/S2). `--path-format=absolute` : même convention que `racineDepot`, insensible au cwd. */
function rebaseEnCours() {
  for (const nom of ['rebase-merge', 'rebase-apply']) {
    const chemin = git('rev-parse', '--path-format=absolute', '--git-path', nom);
    if (chemin && existsSync(chemin)) return true;
  }
  return false;
}

const JOURNAL_MODELES = '.claude/journal-modeles.jsonl';

/** Fichiers **suivis** modifiés, jamais les non suivis (`--untracked-files=no`) : un arbre sale au
 * sens de `pousser` (T5, P10/S2, incident ebm-msp) — distinct de `fichiersSales()` ci-dessous, qui
 * inclut les non-suivis pour le contrôle de zone avant `lancer` (D1). `null` (git en échec) compte
 * comme sale : jamais un arbre invérifiable traité comme propre. */
function arbreTrackedSale() {
  // `-z` : un chemin par entrée, jamais de guillemets ; les deux premiers caractères sont l'état, le troisième
  // une espace. Le journal des modèles (`.claude/journal-modeles.jsonl`, écrit par un hook du workflow entre
  // deux gestes — suivi ou non selon le projet) ne rend pas l'arbre sale : même exclusion que
  // `preuve-n0.mjs` (P21/S1/T4, incident laser-tools 2026-11-18 : le moteur refusait de pousser). Le geste
  // `pousser` met ce fichier de côté lui-même (`--autostash`).
  const sortie = gitBrut('status', '--porcelain', '-z', '--untracked-files=no');
  if (sortie === null) return true;
  const entrees = sortie.split('\0').filter((s) => s.length > 0);
  for (let i = 0; i < entrees.length; i++) {
    const e = entrees[i];
    if (e[0] === 'R' || e[0] === 'C') i++; // renommage/copie : le champ suivant est le chemin d'origine
    const chemin = e.slice(3);
    if (chemin === JOURNAL_MODELES) continue;
    // Un fichier dont la seule différence est la fin de ligne (CRLF réécrit par les tests de N0, snapshot vitest
    // sous Windows — ETP interactif P18, 2026-12-18 : quatre blocages du push) n'a rien à perdre : `--autostash`
    // le met de côté et le rend.
    if (e[0] !== 'D' && e[1] !== 'D' && gitBrut('diff', '--quiet', '--ignore-cr-at-eol', 'HEAD', '--', chemin) !== null) continue;
    return true;
  }
  return false;
}

function etatAmont() {
  // Copie de plan (P22/S3/T5) : la branche `plan/P<n>` se compare à `origin/plan/P<n>`, quel que soit l'amont
  // configuré — une copie recréée ou jamais poussée suivrait `origin/main` (sonde P22/S2 M3), et le moteur la
  // croirait en avance sur `main`. Pas encore poussée : ce qu'aucune branche distante ne contient est à pousser.
  const brancheDePlan = brancheCourante();
  if (planDeLaBranche(brancheDePlan)) {
    if (!distantOrigin()) return null;
    const distante = `origin/${brancheDePlan}`;
    if (!refExiste(`refs/remotes/${distante}`)) {
      const avance = Number(git('rev-list', '--count', 'HEAD', '--not', '--remotes') ?? 0);
      return Number.isFinite(avance) ? { amont: distante, retard: 0, avance } : null;
    }
    const c = git('rev-list', '--left-right', '--count', `${distante}...HEAD`);
    const [retard, avance] = (c ?? '').split(/\s+/).map(Number);
    return Number.isFinite(retard) && Number.isFinite(avance) ? { amont: distante, retard, avance } : null;
  }
  const amont = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  if (!amont) return null;
  const comptes = git('rev-list', '--left-right', '--count', `${amont}...HEAD`);
  if (!comptes) return null;
  const [retard, avance] = comptes.split(/\s+/).map(Number);
  if (!Number.isFinite(retard) || !Number.isFinite(avance)) return null;
  return { amont, retard, avance };
}

// ── Lecture de l'index : un seul lecteur, `./lire-index.mjs` (P20/S4/T6) ──────────────────────────
// Le moteur n'a plus son propre parseur : table, ordonnancement, en-têtes (`Workflow :`, `Preuve N0 :`,
// `Remédiation Opus :`, `Clos :`) viennent du module que lisent aussi le vérificateur et les hooks.
function erreur(motif) {
  return { erreur: `index illisible : ${motif}` };
}

function lireIndex(dossierPlan) {
  const chemin = join(dossierPlan, 'index.md');
  if (!existsSync(chemin)) return erreur(`${chemin} absent`);
  let texte;
  try {
    texte = readFileSync(chemin, 'utf8');
  } catch (e) {
    return erreur(`${chemin} : ${e.message}`);
  }
  const index = lireIndexTexte(texte, chemin);
  if (index.erreur) return index;
  return { ...index, preuveN0: index.preuveN0 === 'requise' };
}

// ── Tâches d'une session, commitées ou non ────────────────────────────────────────────────────────
// `parseTaches` et `MOTIF_TACHE` : `./lire-index.mjs` (même lecture pour le vérificateur, P21/S1/T2).

// ── Historique partiel (T3, P19/S3) ──────────────────────────────────────────────────────────────
// Une session cloud clone avec une profondeur limitée : les commits de tâche anciens deviennent
// invisibles. Le moteur tente `git fetch --unshallow` ; s'il échoue, il rend une `question` et ne
// conclut rien sur l'état du plan.
// Délai de l'appel dédié : le helper `git()` (8 s, erreur rendue `null`) tuerait un vrai fetch sur le
// réseau d'une session cloud — chaque appel rendrait alors la question. Au moins 120 s.
const DELAI_UNSHALLOW_MS = 180000;

function historiquePartiel() {
  return git('rev-parse', '--is-shallow-repository') === 'true';
}

/** `null` si le fetch a réussi, sinon le texte de l'erreur de git (stderr conservé pour le motif). */
function completerHistorique() {
  try {
    execFileSync('git', ['fetch', '--unshallow'], {
      cwd: RACINE,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: DELAI_UNSHALLOW_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return null;
  } catch (e) {
    const brut = e.killed ? `délai de ${DELAI_UNSHALLOW_MS / 1000} s dépassé` : String(e.stderr || e.message || '').trim();
    return brut.replace(/\s+/g, ' ').slice(0, 300) || 'erreur git inconnue';
  }
}

/** `null` si l'historique est complet (ou a pu être complété) ; sinon la `question` à rendre. */
function verifierHistoriqueComplet() {
  if (!historiquePartiel()) return null;
  const erreurFetch = completerHistorique();
  if (erreurFetch === null && !historiquePartiel()) return null;
  const detail = erreurFetch ?? 'le dépôt reste superficiel après le fetch';
  return {
    action: 'question',
    motif:
      `historique git partiel (clone superficiel) : \`git fetch --unshallow\` a échoué (${detail}). ` +
      "Le moteur n'a rien conclu sur l'état du plan — lancer `git fetch --unshallow` à la main, puis relancer.",
    options: { source: 'historique-partiel', erreur: detail },
  };
}

/** Messages des commits de `args` (plage git), sauf ceux qui ne touchent QUE des rapports de session
 * (`.echec.md`, `.question.md`, `.revue.md`) : un rapport d'échec commité avec le repère de sa tâche
 * n'est pas la tâche faite (S&C P5/S16, 2026-12-15 : session cochée sur le commit de son rapport ;
 * atelier-crochet P3/S6, 2026-12-14 : « reprise réussie » sans travail). Un commit sans fichier (fusion,
 * `--allow-empty` d'une tâche sans objet) compte toujours. */
const RAPPORT_SEUL = /^plans\/P\d+\/S\d+\.(echec|question|revue)\.md$/;
function messagesDeTravail(...args) {
  const brut = git('log', ...args, '--format=%x1e%B%x1f', '--name-only') || '';
  return brut.split('\x1e').filter(Boolean).map((r) => {
    const [corps, liste = ''] = r.split('\x1f');
    const fichiers = liste.split('\n').map((l) => l.trim()).filter(Boolean);
    return fichiers.length > 0 && fichiers.every((f) => RAPPORT_SEUL.test(f)) ? '' : corps;
  }).join('\n');
}

function refsCommitees() {
  const messages = messagesDeTravail();
  const refs = new Set();
  // Clé normalisée sur le numéro entier (`T-063` → `T63`), la même forme que celle de `assembler` (P21/S1/T2).
  for (const m of messages.matchAll(new RegExp(String.raw`Plan:\s*(P\d+)/(S\d+)/${MOTIF_TACHE}`, 'g'))) {
    refs.add(`${m[1]}/${m[2]}/T${Number(m[3])}`);
  }
  return refs;
}

/** Un fichier **ajouté** par un commit, même s'il a été supprimé depuis (T6, P10/S2) — évite qu'une
 * revue déposée puis rangée au tri de clôture ne relance `relire` (constat 2026-09-24, même technique
 * que `plugin/hooks/lib.mjs` `revuesManquantes` : `git log --diff-filter=A`). `chemin` relatif à la
 * racine du dépôt (git tourne avec `cwd: RACINE`). */
function ajouteParUnCommit(chemin) {
  const sortie = git('log', '--diff-filter=A', '--format=%H', '--', chemin);
  return Boolean(sortie);
}

// ── `.echec.md` : les lignes mécaniques, défauts du gabarit quand une ligne manque ───────────────────
// (plugin/skills/reprendre-echec/SKILL.md, section « Gabarit »). Cinq mots de nature reconnus (T4,
// P10/S2) : `environnement`, `exécution`, `prémisse`, `filtre`, `interruption` — les deux derniers
// n'ont pas encore de traitement particulier ici (T5), mais une valeur non reconnue est déjà
// signalée plutôt que silencieusement absorbée.
const NATURES_VALIDES = ['environnement', 'exécution', 'prémisse', 'filtre', 'interruption'];
const NATURES_PAR_FORME_SIMPLE = Object.fromEntries(NATURES_VALIDES.map((n) => [normaliserSimple(n), n]));
// « premisse » et « execution » (sans accent) sont les fautes de frappe attendues.
NATURES_PAR_FORME_SIMPLE.premisse = 'prémisse';
NATURES_PAR_FORME_SIMPLE.execution = 'exécution';

/** `{ nature, inconnue }` — `nature` retombe sur `exécution` (défaut documenté) que la valeur brute
 * soit absente ou non reconnue ; `inconnue` porte la valeur brute **seulement** quand elle était
 * présente et non reconnue (jamais sur une ligne absente) — c'est ce qui distingue un défaut
 * silencieux d'une valeur à questionner (T4, P10/S2). */
function normaliserNature(brut) {
  if (!brut) return { nature: 'exécution', inconnue: null };
  const simple = normaliserSimple(brut);
  const trouvee = NATURES_PAR_FORME_SIMPLE[simple];
  if (trouvee) return { nature: trouvee, inconnue: null };
  return { nature: 'exécution', inconnue: brut };
}

/** Valeur de la première ligne `<clé> : <valeur>` du texte, clé comparée sans casse ni accents
 * (même normalisation que les valeurs, `normaliserSimple`) — `Prémisse`, `PREMISSE` et `premisse`
 * sont la même clé (T4, P19/S3 : une graphie recopiée à la main ne doit pas faire boucler le moteur).
 * `null` si la ligne manque. */
function valeurDeCle(texte, nom) {
  const cible = normaliserSimple(nom);
  for (const ligne of texte.split('\n')) {
    const i = ligne.indexOf(':');
    if (i < 0) continue;
    if (normaliserSimple(ligne.slice(0, i)) === cible) return ligne.slice(i + 1).trim();
  }
  return null;
}

/** `{ reprise, enquete }` écrits dans la ligne `Tentatives :` d'une version du rapport. Reprises et
 * enquêtes lues séparément : un séparateur inhabituel entre les deux (« · » au lieu d'un espace,
 * constat 2026-09-24 : « reprise=1 · enquete=0 » lu 0/0) ne doit plus faire perdre l'un ou l'autre. */
function lireTentatives(texte) {
  const brut = valeurDeCle(texte, 'Tentatives');
  const repriseM = brut && /reprise\s*=\s*(\d+)/i.exec(brut);
  const enqueteM = brut && /enqu[eê]te\s*=\s*(\d+)/i.exec(brut);
  return { reprise: repriseM ? Number(repriseM[1]) : 0, enquete: enqueteM ? Number(enqueteM[1]) : 0 };
}

/** Toutes les versions **commitées** d'un fichier (y compris avant sa suppression au PASS), texte
 * normalisé en `\n`. `chemin` relatif à la racine du dépôt. Une version absente au commit
 * (suppression) est ignorée. Opérations locales : le délai de `git()` suffit (T4, P19/S3). */
function versionsCommitees(chemin) {
  const hashes = (git('log', '--format=%H', '--', chemin) || '').split('\n').filter(Boolean);
  const textes = [];
  for (const h of hashes) {
    const texte = git('show', `${h}:${chemin}`);
    if (texte !== null) textes.push(texte.replace(/\r\n/g, '\n'));
  }
  return textes;
}

function maxTentatives(textes) {
  return textes.map(lireTentatives).reduce(
    (max, v) => ({ reprise: Math.max(max.reprise, v.reprise), enquete: Math.max(max.enquete, v.enquete) }),
    { reprise: 0, enquete: 0 },
  );
}

/** Un échec d'environnement qui se répète à l'identique (P20/S3/T5, constat B de la mesure) : la ligne
 * `Blocage :` de la version courante est celle de la version **commitée précédente**, et celle-ci
 * était déjà de nature `environnement`. « Précédente » = la plus récente version commitée dont le texte
 * diffère de l'arbre de travail (celle qui lui est identique EST l'état courant, pas une tentative
 * antérieure). Lit le même historique que les compteurs (`versionsCommitees`, du plus récent au plus
 * ancien) : une reprise qui oublie d'incrémenter `Tentatives :` ne fait pas boucler le moteur. */
function blocageRepeteDepuisEnvironnement(texte, blocage, anterieures) {
  if (!blocage) return false;
  const precedente = anterieures.find((v) => v.trim() !== texte.trim());
  if (!precedente) return false;
  if (normaliserNature(valeurDeCle(precedente, 'Nature')).nature !== 'environnement') return false;
  const forme = (b) => String(b ?? '').replace(/[\s`*]+/g, ' ').trim().toLowerCase();
  const blocagePrecedent = valeurDeCle(precedente, 'Blocage');
  return blocagePrecedent !== null && forme(blocagePrecedent) === forme(blocage);
}

function lireEchec(chemin, relatif) {
  const texte = readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n');
  const valeur = (nom) => valeurDeCle(texte, nom);
  const anterieures = relatif ? versionsCommitees(relatif) : [];

  const { nature, inconnue: natureInconnue } = normaliserNature(valeur('Nature'));

  // Compteurs = le MAXIMUM sur l'arbre de travail et sur toutes les versions commitées du rapport
  // (T4, P19/S3) : une reprise qui remet `reprise=0`, ou qui supprime puis recrée le fichier, ne
  // remet plus le budget à zéro. Revers assumé : une reprise qui OUBLIE d'incrémenter reste non
  // comptée — le correctif complet (le moteur écrit lui-même le compteur) est le point 10b du plan 2.
  const tentatives = maxTentatives([texte, ...anterieures]);

  const blocage = valeur('Blocage'); // absente ⇒ démarrage à froid (pas de canal court)
  const blocageRepete = blocageRepeteDepuisEnvironnement(texte, blocage, anterieures);
  const mesure = valeur('Mesure'); // optionnelle : seulement une prémisse mesurée et commitée

  // Auto : oui, suivi d'un séparateur quelconque (·, -, ,, espace) puis `option <m>`. Un « oui » sans
  // numéro d'option vaut « non », avec un avertissement (T4, P10/S2) — jamais un `reprendre` sur une
  // option qui n'existe pas.
  const autoBrut = valeur('Auto');
  let auto = 'non';
  let avertissementAuto = null;
  if (autoBrut) {
    const simple = autoBrut.replace(/[`*]/g, '').trim();
    if (/^oui/i.test(simple)) {
      const m = /^oui[\s·\-,]*option\s*(\d+)/i.exec(simple);
      if (m) {
        auto = `oui · option ${m[1]}`;
      } else {
        avertissementAuto = 'Auto : oui sans option — ignoré';
      }
    }
  }

  // Une prémisse réfutée par `verificateur-premisse` (§9c) : l'orchestrateur ajoute cette ligne au
  // rapport avant de rappeler le script (T5, P10/S2) — casse et accents libres.
  const premisseBrut = valeur('Premisse');
  const premisseSimple = premisseBrut === null ? null : normaliserSimple(premisseBrut);
  const premisseStatut = premisseSimple === null
    ? null
    : (['refutee', 'confirmee', 'indecidable'].find((v) => premisseSimple.startsWith(v)) ?? 'illisible');
  const premisseRefutee = premisseStatut === 'refutee';
  // Une ligne `Premisse :` présente dans une version commitée antérieure : la vérification a déjà eu
  // lieu, même si la ligne a été retirée depuis — jamais revérifiée (T4, P19/S3).
  const premisseDejaVerifiee = anterieures.some((v) => valeurDeCle(v, 'Premisse') !== null);

  return {
    nature,
    natureInconnue,
    tentatives,
    blocage,
    blocageRepete,
    mesure,
    auto,
    avertissementAuto,
    premisseRefutee,
    premisseStatut,
    premisseBrut,
    premisseDejaVerifiee,
    demarrageAFroid: !blocage,
  };
}

function lireRevue(chemin, texte = readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n')) {
  const m = /^Bloquant\s*:\s*(\d+)/m.exec(texte);
  const couverture = /^Couverture\s*:\s*(.+)$/m.exec(texte)?.[1].trim();
  const reprises = Number(/^Reprises\s*:\s*(\d+)$/m.exec(texte)?.[1] ?? 0);
  const dependances = /^Dépendances\s*:\s*(.+)$/m.exec(texte)?.[1].trim();
  return { bloquant: m ? Number(m[1]) : null,
    // Sans `Couverture :` la revue est à refaire, même avec `Bloquant :` (T5, P19/S3) : une
    // relecture écrite sur une ligne, au format de la réponse du relecteur, ne passe plus pour complète.
    couverture: m && couverture ? couverture : 'invalide',
    reprises, dependances: dependances === 'libres' ? 'libres' : 'bloquées' };
}

// ── `.question.md` : une session arrêtée sur un choix (P20/S6/T9) ───────────────────────────────────
/** Une réponse « remplie » : autre chose qu'un tiret, des points ou un gabarit `<…>` non rempli. */
const estVide = (v) => v === null || /^[\s—–\-_.…*`]*$/.test(v) || /^<[^>]*>$/.test(v.trim());

/** Lignes d'une section `## <titre>` d'un fichier (jusqu'au titre suivant), sans lignes vides. */
function sectionDe(texte, titre) {
  const lignes = [];
  let dans = false;
  for (const brute of texte.split('\n')) {
    if (/^##\s/.test(brute)) {
      dans = brute.trim().replace(/^##\s+/, '').toLowerCase() === titre.toLowerCase();
      continue;
    }
    if (dans && brute.trim() !== '') lignes.push(brute.replace(/\s+$/, ''));
  }
  return lignes;
}

/** `{ chemin, question, fichier, agent, agentIntrouvable, reponse, options, contexte }` — les lignes
 * mécaniques (`Question :`, `Fichier à relire :`, `Agent :`, `Réponse :`, clés comparées sans casse ni
 * accents comme celles d'un `.echec.md`) et les sections `## Options` / `## Contexte`. `reponse` est
 * `null` tant que la ligne est vide, en tiret ou en gabarit ; une réponse écrite sur plusieurs lignes
 * se lit jusqu'à la première ligne vide, ligne mécanique ou titre. `agent` est `null` pour `—`/absent,
 * `agentIntrouvable` vrai pour `introuvable` (posé par l'orchestrateur quand `SendMessage` échoue). */
function lireQuestion(chemin, relatif) {
  const texte = readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n');
  const valeur = (nom) => valeurDeCle(texte, nom);
  const brutQuestion = valeur('Question');
  const brutFichier = valeur('Fichier à relire');
  const brutAgent = valeur('Agent');
  const sansEmphase = (v) => v.replace(/^[`*]+|[`*]+$/g, '').trim();

  let reponse = valeur('Réponse');
  if (estVide(reponse)) {
    reponse = null;
  } else {
    const lignes = texte.split('\n');
    const i = lignes.findIndex((l) => l.includes(':') && normaliserSimple(l.slice(0, l.indexOf(':'))) === 'reponse');
    const suite = [];
    for (const l of lignes.slice(i + 1)) {
      const cle = /^([A-Za-zÀ-ÿ ]+?)\s*:/.exec(l.trim());
      if (l.trim() === '' || /^##\s/.test(l) || (cle && ['question', 'fichier a relire', 'agent'].includes(normaliserSimple(cle[1])))) break;
      suite.push(l.trim());
    }
    reponse = [sansEmphase(reponse), ...suite].join('\n');
  }

  const agentIntrouvable = brutAgent !== null && normaliserSimple(brutAgent).startsWith('introuvable');
  return {
    chemin: relatif,
    question: estVide(brutQuestion) ? null : une(brutQuestion),
    fichier: estVide(brutFichier) ? null : une(sansEmphase(brutFichier)),
    agent: agentIntrouvable || estVide(brutAgent) ? null : une(sansEmphase(brutAgent)),
    agentIntrouvable,
    reponse,
    options: sectionDe(texte, 'Options'),
    contexte: sectionDe(texte, 'Contexte'),
  };
}

/** Le rapport d'échec de `id`, commité APRÈS la coche de sa ligne d'index : N0 rouge rejoué par le moteur après la
 * collecte (`valider-n0`, rapport écrit selon la table d'`/orchestrer-plan`). Il n'est pas obsolète : la session
 * repasse en échec et se reprend (nova-os P6/S3 2026-11-26, atelier-crochet P3/S1 et S&C P5/S1 2026-12-14 : le
 * moteur supprimait le rapport qu'il venait de réclamer, puis rendait le même `valider-n0`). Coche introuvable
 * dans l'historique → `false` (règle d'avant : la coche l'emporte). */
function echecApresCoche(relEchec, id) {
  const echec = git('log', '-1', '--format=%H', '--', relEchec);
  const coche = git('log', '-1', '--format=%H', `-G\\[${id}\\][(]${id}\\.md[)].*\\[x\\]`, '--', `plans/${plan}/index.md`);
  return Boolean(echec && coche && echec !== coche && estContenu(coche, echec));
}

/** Une question dont la session a repris le travail : la réponse est écrite et committée, puis un commit de TÂCHE
 * (`Plan: P<n>/S<k>/T<m>`) suit le dernier commit qui a touché le fichier. La session n'attend plus — même si
 * le fichier est resté en place (aucun outil de suppression sous les autorisations d'un projet : pas de
 * `git rm` dans `permissions.allow`, mesure du scénario `arret-relaye`). Sans cette règle, le moteur rendrait
 * `transmettre` en boucle après le PASS. Fichier modifié non committé, ou jamais committé : l'attente continue. */
function questionConsommee(relatif, id) {
  if (git('status', '--porcelain', '--', relatif)) return false;
  const dernier = git('log', '-1', '--format=%H', '--', relatif);
  if (!dernier) return false;
  const depuis = messagesDeTravail(`${dernier}..HEAD`);
  return new RegExp(String.raw`Plan:\s*${plan}/${id}/${MOTIF_TACHE}`).test(depuis);
}

// ── Moteur (S10) — table « la nature décide » de remediation.md, reprise telle quelle ────────────────
// Budget (WORKFLOW.md §9c) : 2 reprises + 1 enquête par session, 2 enquêtes par plan. Vit dans les
// lignes mécaniques d'un .echec.md (survit à une orchestration interrompue). Un .echec.md disparaît
// au PASS (reprendre-echec Étape 5) : les compteurs se lisent donc sur TOUT l'historique git du
// rapport (maximum des valeurs écrites, `lireEchec`), et le total « par plan » somme les maxima de
// tous les `S*.echec.md` ayant existé (`enquetesDuPlan`). Revers assumé : une reprise qui oublie
// d'incrémenter `Tentatives :` reste non comptée — le moteur n'écrit pas encore le compteur (10b, plan 2).

const UN_CRAN_AU_DESSUS = { Haiku: 'Sonnet', Sonnet: 'Opus' };

// Effort lançable depuis un index — `max` en est exclu à dessein : WORKFLOW.md §3 le réserve à
// `/effort max` en session, jamais à une colonne d'index (décision 2026-09-18).
const EFFORTS_LANCABLES = ['low', 'medium', 'high', 'xhigh'];

// ── D2 : appel d'agent prêt à recopier — le script rend `subagent_type`, `model` (minuscules) et
// `effort`, jamais une valeur que l'orchestrateur transforme à la main (docs/decisions/2026-09-22-…). ──
const MODELES_VALIDES = ['Sonnet', 'Opus', 'Haiku'];
const EFFORT_DU_MODELE = { Opus: 'high', Sonnet: 'medium', Haiku: 'medium' };

/** `{ subagent_type, model, effort }` prêt à recopier dans un appel `Agent(...)`, ou `null` si le
 * modèle est hors Sonnet|Opus|Haiku — jamais un `model` inventé. L'effort est passé à l'outil : il
 * prime sur le frontmatter, donc un agent générique suffit. */
function appelAgent(modele, effort) {
  if (!MODELES_VALIDES.includes(modele)) return null;
  return { subagent_type: 'general-purpose', model: modele.toLowerCase(), effort };
}

/** Effort d'une reprise ou d'une relance : celui de la ligne de l'index (il ne change pas quand le
 * modèle monte) ; repli sur la table par modèle si la ligne porte un effort non lançable. */
function effortDeReprise(session, modele) {
  return EFFORTS_LANCABLES.includes(session.effort) ? session.effort : EFFORT_DU_MODELE[modele];
}

/** `{ agent }` à étaler sur une session/action, ou `{ avertissement }` nommant la valeur si le
 * modèle est inconnu — jamais les deux, jamais un `agent` deviné. */
function champAgent(modele, effort) {
  const agent = appelAgent(modele, effort);
  if (agent) return { agent };
  return {
    avertissement: `modèle inconnu ("${modele}") : pas d'appel d'agent composé (Sonnet, Opus ou Haiku attendus)`,
  };
}

// ── D1 : arrêt sur arbre sale dans la zone d'une vague — croisement mécanique fait par le script,
// jamais délégué (docs/decisions/2026-09-22-…). ──────────────────────────────────────────────────
// `cheminsDeZone` (segments entre backticks de la cellule « Zone modifiée ») : `./lire-index.mjs`, partagé
// avec le vérificateur depuis P21/S7 (recoupement de zones d'une vague parallèle).

/** Chemins bruts depuis `git status --porcelain -z --untracked-files=all` : pas de guillemets, pas de
 * repli `?? dossier/` (chaque fichier d'un dossier non suivi compte individuellement, D1). `null` si
 * `git` échoue — jamais un arbre deviné. Renommage/copie (code X ou Y = R/C) : le chemin d'origine
 * (champ `-z` suivant) compte aussi. */
function fichiersSales(pathspec = []) {
  return cheminsDePorcelain(gitBrut('status', '--porcelain', '-z', '--untracked-files=all', ...(pathspec.length > 0 ? ['--', ...pathspec] : [])));
}

/** Les chemins d'une sortie `git status --porcelain -z` (voir `fichiersSales`) ; `null` si git a échoué. */
function cheminsDePorcelain(sortie) {
  if (sortie === null) return null;
  const bruts = sortie.split('\0').filter((s) => s.length > 0);
  const fichiers = [];
  for (let i = 0; i < bruts.length; i++) {
    const entree = bruts[i];
    fichiers.push(entree.slice(3));
    if (entree[0] === 'R' || entree[0] === 'C') {
      i++;
      if (i < bruts.length) fichiers.push(bruts[i]);
    }
  }
  return fichiers;
}

/** Segment terminé par `/` = dossier → préfixe ; sinon égalité de chemin (D1). */
function cheminToucheZone(chemin, zoneChemin) {
  return zoneChemin.endsWith('/') ? chemin.startsWith(zoneChemin) : chemin === zoneChemin;
}

// ── Relecture selon le risque (P20/S8/T12, revue externe point 8) ────────────────────────────────────
/** Chemins sensibles : un diff qui en touche un est relu même pour une session `low` ou un diff de pur
 * Markdown — le comportement du système y vit. Une constante, pas un texte (décision 2026-10-14, point 8).
 * `dossiers` : préfixes ; `noms` : nom de fichier, où qu'il soit ; `source` : seulement dans le dépôt
 * source (celui qui porte `plugin/`). Les réglages (`settings*.json`) sont déjà sous `.claude/` ; les
 * « fixtures qui définissent les résultats attendus » de la revue ne sont pas ajoutées (non délimitables). */
const CHEMINS_SENSIBLES = {
  dossiers: ['.claude/', '.github/workflows/'],
  noms: [/^CLAUDE\.md$/, /^package\.json$/, /^package-lock\.json$/, /^pnpm-lock\.yaml$/, /^requirements[^/]*\.txt$/, /^pyproject\.toml$/, /^Cargo\.toml$/, /^go\.mod$/],
  source: ['plugin/bin/', 'plugin/hooks/', 'plugin/agents/', 'plugin/skills/', 'plugin/templates/'],
  sourceRacineMd: /^plugin\/[^/]+\.md$/,
};
const FICHIER_N0 = '.claude/n0.json';
const MOTIF_BLOQUANT_MOTEUR = 'Bloquant moteur : n0.json modifié hors zone';

const estDepotSource = () => existsSync(join(RACINE, 'plugin', '.claude-plugin', 'plugin.json'));

function estSensible(chemin, source) {
  const c = chemin.replace(/\\/g, '/');
  if (CHEMINS_SENSIBLES.dossiers.some((d) => c.startsWith(d))) return true;
  if (CHEMINS_SENSIBLES.noms.some((re) => re.test(c.slice(c.lastIndexOf('/') + 1)))) return true;
  if (!source) return false;
  return CHEMINS_SENSIBLES.source.some((d) => c.startsWith(d)) || CHEMINS_SENSIBLES.sourceRacineMd.test(c);
}

/** Les fichiers de `fichiers` qui sont sensibles (ordre conservé, sans doublon). */
function toucheSensible(fichiers, source = estDepotSource()) {
  return [...new Set(fichiers)].filter((f) => estSensible(f, source));
}

/** Fichiers touchés par TOUS les commits `Plan: P<n>/S<k>/` d'une session (pas seulement le dernier). */
function fichiersDeSession(id) {
  const sortie = gitBrut('log', '--format=', '--name-only', '-E', `--grep=^Plan:[[:space:]]*${plan}/${id}/`);
  return sortie === null ? [] : [...new Set(sortie.split('\n').map((l) => l.trim()).filter(Boolean))];
}

/** `n0.json` modifié par un commit de la session alors que sa zone ne le contient pas. Zone `aucune` : hors
 * zone (aucun fichier n'est annoncé). Zone illisible : pas de conclusion (l'arbre sale pose déjà la question). */
function n0HorsZone(zone, fichiers) {
  if (!fichiers.includes(FICHIER_N0)) return false;
  const { chemins, illisible } = cheminsDeZone(zone);
  if (illisible) return false;
  return !chemins.some((c) => cheminToucheZone(FICHIER_N0, c));
}

/** Avant un `lancer` : croise l'arbre non commité avec la zone de chaque session à lancer. `null` si
 * rien à signaler (l'appelant rend `lancer`) ; sinon la `question` à rendre à sa place. */
function arreteSurArbreSale(aLancer, plan) {
  // Le registre des plans commencés (P22/S3/T4) est écrit par le moteur, jamais du travail en cours.
  const sales = fichiersSales()?.filter((f) => f !== FICHIER_PLANS_REL) ?? null;
  if (sales === null) {
    return {
      action: 'question',
      motif: 'arbre invérifiable : `git status` a échoué',
      options: { source: 'arbre-sale', motif: 'arbre-inverifiable' },
    };
  }
  const prefixePlan = `plans/${plan}/`;
  for (const s of aLancer) {
    const { chemins, illisible } = cheminsDeZone(s.zone);
    if (illisible) {
      return {
        action: 'question',
        motif: `zone illisible : ${illisible} (${s.session})`,
        options: { source: 'arbre-sale', session: s.session, segment: illisible },
      };
    }
    if (chemins.length === 0) continue; // zone `aucune` (ou vide) : aucun contrôle pour elle
    // Fichiers du plan en cours ignorés, sauf s'ils sont nommés par cette zone (D1).
    const candidats = sales.filter((f) => !f.startsWith(prefixePlan) || chemins.includes(f));
    const touches = candidats.filter((f) => chemins.some((c) => cheminToucheZone(f, c)));
    if (touches.length > 0) {
      return {
        action: 'question',
        motif: `arbre sale dans la zone de ${s.session} : ${touches.join(', ')}`,
        options: { source: 'arbre-sale', session: s.session, fichiers: touches },
      };
    }
  }
  return null;
}

function questionBudget(session, nature = 'reprise') {
  const mot = nature === 'enquete' ? "d'enquête" : 'de reprises';
  return {
    action: 'question',
    motif: `budget ${mot} épuisé sur ${session.session}`,
    options: { source: 'budget-epuise', session: session.session },
  };
}

/** Panne d'environnement : une seule reprise (P20/S3/T5), puis une question — jamais sans options.
 * `liste` est rendue ici, dans le JSON de l'action : le rapport de passation d'un échec d'environnement
 * n'a pas obligatoirement de `## Issues` (gabarit-echec.md), l'orchestrateur n'invente rien. Source
 * `budget-epuise` conservée : c'est celle que l'orchestrateur sait déjà relayer. */
function questionEnvironnement(session, e) {
  const id = session.session;
  const geste = e.blocage ? e.blocage.replace(/\s+/g, ' ').trim() : `voir plans/${plan}/${id}.echec.md`;
  return {
    action: 'question',
    motif: e.blocageRepete
      ? `panne d'environnement identique à la tentative précédente sur ${id} : une seule reprise est permise`
      : `budget de reprises épuisé sur ${id} : une panne d'environnement n'a droit qu'à une reprise`,
    options: {
      source: 'budget-epuise',
      session: id,
      nature: 'environnement',
      blocage: e.blocage ?? null,
      liste: [
        `Régler l'environnement (${geste}), puis relancer — débloque ${id}`,
        `Reprendre la session à la main — débloque ${id}`,
        'Sortir la session du plan — débloque les autres sessions',
      ],
    },
  };
}

/** Une session à lancer porte un effort non lançable — refuser en nommant §3 plutôt que propager
 * un effort que l'outil `Agent` n'accepte pas. */
function questionEffortInvalide(session) {
  if (session.effort === 'max') {
    return {
      action: 'question',
      motif:
        `${session.session} porte l'effort "max" : non réglable depuis un index ` +
        `(WORKFLOW.md §3, \`/effort max\` en session seulement)`,
      options: { source: 'effort-invalide', session: session.session, effort: session.effort },
    };
  }
  return {
    action: 'question',
    motif: `${session.session} porte un effort inconnu ("${session.effort}") — valeurs acceptées : ${EFFORTS_LANCABLES.join(', ')}`,
    options: { source: 'effort-invalide', session: session.session, effort: session.effort },
  };
}

function questionNatureInconnue(session, valeur) {
  return {
    action: 'question',
    motif: `${session.session} : \`Nature :\` non reconnue ("${valeur}") — environnement, exécution, prémisse, filtre ou interruption attendus`,
    options: { source: 'nature-inconnue', session: session.session, valeur },
  };
}

function questionBudgetOpus(session) {
  return {
    action: 'question',
    motif: `remédiation Opus déjà consommée sur ce plan : budget épuisé pour ${session.session}`,
    options: { source: 'budget-opus', session: session.session },
  };
}

/** Décision pour UNE session en échec (table « la nature décide », remediation.md).
 * `remediationOpusDeja` : la ligne `Remédiation Opus :` de l'index (T6, P10/S2) — au plus une passe
 * Opus (reprise ou enquête, session Opus comprise) par plan. */
function remedier(session, enqueteTotalPlan, remediationOpusDeja) {
  const e = session.echec;
  const modeleIndex = session.modele;

  // Valeur de `Nature :` présente mais non reconnue → question avant tout diagnostic (T4, P10/S2).
  if (e.natureInconnue) return questionNatureInconnue(session, e.natureInconnue);

  // Filtre de contenu : nature à part, jamais reprise à l'identique (§9a) — toujours une question,
  // même devant un `Auto : oui · option <m>` déjà posé (T5, P10/S2).
  if (e.nature === 'filtre') {
    return {
      action: 'question',
      motif: `filtre de contenu sur ${session.session} : jamais repris à l'identique`,
      options: { source: 'filtre', session: session.session },
    };
  }

  // `Auto : oui · option <m>` — remède déjà connu, prioritaire sur la nature (C5, WORKFLOW.md §9c).
  const auto = e.auto && /^oui\s*·\s*option\s*(\d+)/i.exec(e.auto);
  if (auto) {
    if (e.tentatives.reprise >= 2) return questionBudget(session);
    return { action: 'reprendre', session: session.session, modele: modeleIndex, option: Number(auto[1]) };
  }

  // Une prémisse réfutée par `verificateur-premisse` (l'orchestrateur a ajouté `Premisse : refutee`
  // au rapport avant de rappeler le script, T5/P10/S2) suit désormais la branche `exécution` : la
  // vraie cause est ailleurs que là où la session l'a cherchée.
  const nature = e.nature === 'prémisse' && e.premisseRefutee ? 'exécution' : e.nature;

  if (nature === 'prémisse') {
    if (e.mesure) {
      const commit = /^(\S+)/.exec(e.mesure)?.[1];
      const existe = commit ? git('cat-file', '-e', commit) !== null : false;
      if (existe) {
        return {
          action: 'question',
          motif: `prémisse prouvée par une mesure commitée sur ${session.session} (${commit})`,
          options: { source: 'etape6', cas: 'premisse-confirmee', session: session.session },
        };
      }
      // Commit cité introuvable : la mesure ne prouve plus rien, retomber sur « sans Mesure ».
    }
    // `verifier-premisse` une fois par session (T4, P19/S3) : le résultat de la vérification est écrit
    // dans le rapport (`Premisse : confirmee|indecidable|refutee · <preuve>`) et jamais revérifié.
    // `refutee` est déjà aiguillée vers `exécution` plus haut.
    const q = (cas, motif) => ({
      action: 'question',
      motif: `${motif} sur ${session.session}`,
      options: { source: 'etape6', cas, session: session.session },
    });
    if (e.premisseStatut === 'confirmee') return q('premisse-confirmee', `prémisse confirmée par verificateur-premisse (${e.premisseBrut})`);
    if (e.premisseStatut === 'indecidable') return q('premisse-indecidable', `prémisse invérifiable par lecture (${e.premisseBrut})`);
    if (e.premisseStatut === 'illisible') return q('premisse-illisible', `ligne \`Premisse :\` non reconnue ("${e.premisseBrut}") — refutee, confirmee ou indecidable attendus`);
    if (e.premisseDejaVerifiee) return q('premisse-deja-verifiee', 'prémisse déjà vérifiée (ligne `Premisse :` présente dans une version commitée du rapport, retirée depuis)');
    // Chemin complété par l'appelant (prochaineAction), qui seul connaît le plan.
    return { action: 'verifier-premisse', session: session.session };
  }

  // Une panne d'environnement n'a droit qu'à UNE reprise (la 2e brûlait le budget sur la même permission,
  // mesure du 2026-10-15) ; un `Blocage :` identique à celui de la tentative précédente vaut une reprise
  // consommée même si le compteur n'a pas été incrémenté.
  if (nature === 'environnement') {
    if (e.tentatives.reprise >= 1 || e.blocageRepete) return questionEnvironnement(session, e);
    return { action: 'reprendre', session: session.session, modele: modeleIndex };
  }

  // `exécution`, prémisse réfutée, ou nature absente (défaut du parseur d'échec — reprendre-echec/
  // SKILL.md « Gabarit »). Décision du 2026-09-24, points 4 et 6 : la 1re reprise tourne sur le
  // modèle de l'index, la 2e un cran au-dessus ; au plus une passe Opus de remédiation par plan
  // (T6, P10/S2).
  let modeleCible;
  let typeAction;
  if (modeleIndex === 'Opus') {
    if (e.blocage) {
      if (e.tentatives.reprise >= 2) return questionBudget(session);
      modeleCible = 'Opus';
      typeAction = 'reprendre';
    } else {
      if (e.tentatives.enquete >= 1 || enqueteTotalPlan >= 2) return questionBudget(session, 'enquete');
      modeleCible = 'Opus';
      typeAction = 'enqueter';
    }
  } else {
    if (e.tentatives.reprise >= 2) return questionBudget(session);
    modeleCible = e.tentatives.reprise >= 1 ? (UN_CRAN_AU_DESSUS[modeleIndex] ?? 'Sonnet') : modeleIndex;
    typeAction = 'reprendre';
  }

  if (modeleCible === 'Opus' && remediationOpusDeja >= 1) return questionBudgetOpus(session);
  return { action: typeAction, session: session.session, modele: modeleCible };
}

/** Chemin d'`EXECUTANT.md` à donner à une session lancée à froid : celui du plugin voisin de ce
 * script (relatif à la racine du dépôt s'il y vit : `plugin/` en source, `.claude/workflow/` vendoré),
 * sinon la variable du plugin. */
function cheminExecutant() {
  const chemin = join(dirname(fileURLToPath(import.meta.url)), '..', 'EXECUTANT.md');
  if (!existsSync(chemin)) return '${CLAUDE_PLUGIN_ROOT}/EXECUTANT.md';
  const rel = relative(RACINE, chemin).replaceAll('\\', '/');
  return rel.startsWith('..') || isAbsolute(rel) ? chemin.replaceAll('\\', '/') : rel;
}

/** Consigne commune aux prompts rendus par le moteur (P21/S6/T13) : l'outil `Agent` n'a plus de paramètre
 * d'arrière-plan, tout agent lancé notifie à sa fin — la règle est un geste, pas un paramètre. */
const CONSIGNE_AGENTS =
  "Tout agent que tu lances part en arrière-plan et te notifie à sa fin : attends cette notification avant tout geste qui en dépend, et ne finis pas ton tour tant qu'un agent attendu tourne. N0 (n0.mjs) s'exécute au premier plan, comme toute commande — aucune commande n'est détachée.";

/** Consigne commune aux prompts rendus par le moteur (P21/S6/T14) : une session d'arrière-plan bloquée sur une
 * demande d'autorisation reste figée, personne ne pouvant y répondre (incident torrent-uploader, 2026-10-20). */
const CONSIGNE_SANS_AUTORISATION =
  "Aucune commande qui déclenche une demande d'autorisation (en arrière-plan, personne n'y répond et la session reste figée) : pas de `rm`, pas de `cd … &&` (chemins relatifs à la racine du dépôt), fichiers temporaires dans le dossier scratchpad ou écrasés en place.";

/** Le prompt d'une reprise à froid après une question (`Agent : introuvable`) : il fait lire le fichier
 * et sa réponse. Même forme que les prompts de session de l'orchestrateur. */
function promptRepriseApresQuestion(id, cheminQuestion) {
  return [
    `Lis ${cheminExecutant()} en entier avant ton premier geste : il porte les invariants de lancement.`,
    `Ouvre plans/${plan}/${id}.md et reprends-le : la session s'était arrêtée sur une question, écrite dans ${cheminQuestion}.`,
    "Lis ce fichier : la ligne `Réponse :` est la réponse de l'utilisateur. Le travail déjà fait est dans les commits",
    `\`Plan: ${plan}/${id}/T<m>\` : reprends à partir d'eux, avec cette réponse. Reste dans l'arbre de travail courant : n'ouvre AUCUN worktree.`,
    'Mode orchestré : `/fin-de-tache`, section Mode orchestré — ta dernière ligne est `VERDICT:`.',
    CONSIGNE_AGENTS,
    CONSIGNE_SANS_AUTORISATION,
    'Ta réponse finale CLÔT ton tour : ce qui finit après elle n\'est lu par personne.',
    `Au PASS, supprime ${cheminQuestion} par un commit si ton outillage le permet (sinon laisse-le : ton commit de tâche suffit). Si tu t'arrêtes de nouveau sur un choix, réécris ce fichier (nouvelle question, \`Réponse : —\`), committe-le, puis rends \`VERDICT: QUESTION\`.`,
    'Réponse finale en UNE ligne, exactement : VERDICT: PASS|FAIL|QUESTION · MOTIF: <une phrase> · RAPPORT: <chemin, ou ->',
  ].join('\n');
}

// ── Vague parallèle (P21/S7) ─────────────────────────────────────────────────────────────────────────
// Un plan `Parallèle : oui` lance toutes les sessions lançables d'une vague à la fois, chacune dans sa copie
// isolée (`isolation: "worktree"` de l'outil `Agent` : dossier `.claude/worktrees/agent-<id>`, branche
// `worktree-agent-<id>`, partie du HEAD local). L'orchestrateur inscrit chaque lancement (`--lancee S<k> --agent
// <id>`) dans `.claude/vague-en-cours.json` (non suivi) ; une session inscrite est `en-cours` : jamais relancée.
// À chaque verdict, `--collecter S<k>` fusionne sa branche dans `main` (`merge --no-ff`, message sans
// `Plan: P<n>/S<k>/` : la preuve N0 reste celle du commit de la session, sonde P21/S5 M1), retire la copie et la
// branche, désinscrit. Repli en série (une session, motif dans l'annonce) : zones qui se recoupent, `.git` en
// fichier (copie refusée par l'outil), racine introuvable, session relancée en série après un conflit.

const FICHIER_VAGUE_REL = '.claude/vague-en-cours.json';
const FICHIER_VAGUE = join(RACINE, '.claude', 'vague-en-cours.json');
// Registre des plans commencés dans CE dossier (P22/S3/T4) : non suivi, exclu par `.git/info/exclude`.
const FICHIER_PLANS_REL = '.claude/plan-en-cours.json';
const FICHIER_PLANS = join(RACINE, '.claude', 'plan-en-cours.json');

/** Le fichier de la vague en vol : `null` s'il n'existe pas ; un fichier illisible n'est jamais deviné vide
 * (il ferait relancer des sessions qui tournent) — l'appelant rend une erreur nommée. */
function lireVagueEnCours() {
  if (!existsSync(FICHIER_VAGUE)) return null;
  try {
    const v = JSON.parse(readFileSync(FICHIER_VAGUE, 'utf8'));
    if (!v || typeof v !== 'object' || typeof v.sessions !== 'object' || v.sessions === null) throw new Error('champ `sessions` absent');
    return { plan: v.plan ?? null, vague: v.vague ?? null, sessions: v.sessions, serie: Array.isArray(v.serie) ? v.serie : [] };
  } catch (e) {
    return { erreur: `${FICHIER_VAGUE_REL} illisible (${e.message}) : le corriger ou le supprimer — les copies en cours se retrouvent par \`git worktree list\`` };
  }
}

/** Écrit le fichier de la vague, ou le supprime quand plus aucune session n'y est inscrite ni marquée série. */
function ecrireVagueEnCours(v) {
  if (Object.keys(v.sessions).length === 0 && v.serie.length === 0) {
    rmSync(FICHIER_VAGUE, { force: true });
    return;
  }
  mkdirSync(dirname(FICHIER_VAGUE), { recursive: true });
  writeFileSync(FICHIER_VAGUE, JSON.stringify(v, null, 2) + '\n');
  // Non suivi et non ignoré, il rendait l'arbre sale et périmait les preuves N0 pendant toute la vague (nova-os
  // P10/S3 2026-11-27, atelier-cao P5/S2 2026-12-18) : exclu comme le registre des plans, ainsi que les copies.
  exclureRegistre(FICHIER_VAGUE_REL);
  exclureRegistre('.claude/worktrees/');
}

/** La vague en vol de CE plan (un fichier écrit pour un autre plan ne le concerne pas). */
const vagueDuPlan = (v) => (v && !v.erreur && v.plan === plan ? v : null);

/** Nom de branche de la copie d'un agent (sonde du cadrage de P21 : `worktree-agent-<id>`). */
const brancheDeLAgent = (agent) => (/^worktree-/.test(agent) ? agent : `worktree-agent-${agent.replace(/^agent-/, '')}`);

/** Le `.git` à la racine du dépôt — ET dans le dossier courant (P22/S3/T5) — est-il un dossier ? Un fichier
 * (`gitdir: …`, dépôt à `.git` déplacé, ou copie liée) : l'outil `Agent` refuse la copie isolée (constat du
 * cadrage de P21), nos hooks y refuseraient tout commit. Depuis une copie de plan, `racineDepot()` rend le
 * dossier principal (sonde P22/S2 M1) : tester lui seul ferait croire possible une vague parallèle. */
function gitEnDossier() {
  const racine = racineDepot();
  if (!racine) return false;
  return estDossierGit(racine) && estDossierGit(RACINE);
}

/** Le dossier courant est-il une copie liée (worktree) d'un dépôt dont le dossier principal est ailleurs ? */
function dansUneCopieLiee() {
  const racine = racineDepot();
  return Boolean(racine) && !estDossierGit(RACINE) && cheminComparable(racine) !== cheminComparable(RACINE);
}

/** Le motif qui fait repasser une vague d'un plan `Parallèle : oui` en série, ou `null` (lancer en parallèle).
 * `aLancer` : les sessions lançables de la vague. */
function motifSerie(sortie, aLancer) {
  // (c) Défensif : `prochaineAction` rend déjà la question `racine-introuvable` avant tout `lancer`.
  if (sortie.depot.racineIntrouvable) return 'racine du dépôt introuvable : aucune copie isolée ne peut être vérifiée';
  // Copie de plan (P22/S3/T5) : l'outil Agent n'ouvre pas de copie isolée depuis une copie (`.git` en fichier) —
  // la vague y tourne en série, et le conseil `rapatrier-git` (dossier Git déplacé) n'a pas lieu d'être.
  if (dansUneCopieLiee()) {
    return planDeLaBranche(brancheCourante())
      ? "copie de plan : les sessions d'une vague y tournent une à la fois"
      : "copie liée du dépôt (worktree) : les sessions d'une vague y tournent une à la fois";
  }
  if (!gitEnDossier()) {
    const racine = (racineDepot() ?? RACINE).replaceAll('\\', '/');
    return `le \`.git\` de ce dépôt est un fichier (dossier Git déplacé) : l'outil Agent refuse d'y ouvrir une copie isolée — lance \`node ${dirname(cheminScript())}/rapatrier-git.mjs --appliquer ${racine}\`, puis relance le moteur`;
  }
  // Une fiche qui exige un environnement (bandeau `Environnement :` autre que `indifférent`, ou colonne `Env.` de
  // l'index renseignée) ne part pas dans une copie isolée : la copie n'a ni ce qui vit hors git (`*.local.conf`,
  // `.env.local`), ni un `preview_start` qui serve SON code, ni toujours l'outil Artifact (nova-os P27/S6, P28/S6,
  // P31/S6, P23/S1 ; robots-compagnons P3/S2 ; MYO P41/S1 — 2026-11-26 → 12-09).
  const exigeantes = aLancer.map((s) => ({ id: s.session, env: environnementExige(s) })).filter((x) => x.env);
  if (exigeantes.length > 0) {
    return `${exigeantes.map((x) => `${x.id} (« ${x.env} »)`).join(', ')} : environnement exigé par la fiche — une copie isolée n'a ni les fichiers hors git, ni un aperçu de son propre code, ni toujours l'outil Artifact`;
  }
  const serie = aLancer.filter((s) => sortie.vagueEnCours?.serie.includes(s.session)).map((s) => s.session);
  if (serie.length > 0) return `${serie.join(', ')} relancée${serie.length > 1 ? 's' : ''} en série après un conflit de fusion`;
  const recoupes = recoupementsDeZones(aLancer);
  if (recoupes.length > 0) {
    return `zones qui se recoupent — ${recoupes.map((r) => `${r.a} (\`${r.cheminA}\`) et ${r.b} (\`${r.cheminB}\`)`).join(' ; ')} : deux copies qui modifient les mêmes fichiers se fusionneraient mal`;
  }
  return null;
}

/** L'environnement qu'exige une session, ou `null` : colonne `Env.` de l'index autre que `—`, ou ligne
 * `Environnement :` du bandeau de `S<k>.md` autre que `indifférent` / `—` / `aucun`. Fiche illisible → `null`. */
function environnementExige(s) {
  const vide = (v) => {
    const t = (v ?? '').replace(/[*`_]/g, '').trim();
    return t === '' || /^[—–-](\s|$)/.test(t) || /^(indiff[ée]rent|aucun|n\/a)/i.test(t);
  };
  if (!vide(s.env)) return s.env.trim();
  let texte = '';
  try { texte = readFileSync(join(dossierPlan, `${s.session}.md`), 'utf8'); } catch { return null; }
  const m = /^\W*Environnement\W*:\s*(.+)$/im.exec(texte.split(/\r?\n/).slice(0, 15).join('\n'));
  const v = m?.[1]?.replace(/[*`_]/g, '').trim();
  return vide(v) ? null : v.slice(0, 80);
}

/** Le prompt d'une session lancée dans sa copie isolée : la même forme que le prompt de session de
 * l'orchestrateur, sauf ce qui tient à la copie — ni coche, ni `STATUS.md`, ni `TASKS.md`, ni push : c'est ce qui
 * évite les conflits de fusion sur les lignes voisines de l'index (sonde P21/S5 M2). */
function promptSessionParallele(id, suivi = null) {
  const tete = git('rev-parse', 'HEAD');
  return [
    `Lis ${cheminExecutant()} en entier avant ton premier geste : il porte les invariants de lancement.`,
    `Ouvre plans/${plan}/${id}.md et exécute-le. Tu travailles dans une copie isolée du dépôt (worktree, sur ta propre branche), ouverte pour toi : n'en ouvre pas d'autre, et committe sur cette branche — le moteur la fusionne dans \`main\` à la collecte.`,
    // L'outil Agent ouvre parfois la copie depuis `origin/main` et non depuis la branche de l'orchestrateur : le plan
    // et les sessions dont elle dépend y manquent (nova-os P26/S6 et S8, ETP interactif P14/S1 et S2, 2026-12-03 → 13).
    ...(tete ? [`Premier geste, avant d'ouvrir la fiche : \`git merge-base --is-ancestor ${tete} HEAD\` ; en échec, \`git merge --ff-only ${tete}\` (ta copie est partie d'ailleurs que la branche du plan). L'avance rapide refusée → \`FAIL\`, nature \`environnement\`. Dépendances absentes de la copie (\`node_modules\`…) : installe-les par la commande du projet avant N0.`] : []),
    "Avant ton `VERDICT:`, arrête tout serveur que tu as lancé depuis la copie (par son identifiant) : un serveur resté vivant empêche le retrait de la copie et la clôture du plan. Ce que tu laisses hors git (build, APK, témoin) disparaît avec la copie à la collecte : une question ne renvoie jamais le parent vers elle.",
    `Ne coche pas l'index (plans/${plan}/index.md), ne touche ni \`STATUS.md\` ni \`TASKS.md\` : le moteur le fait à la collecte. Ne pousse pas : le moteur pousse après la fusion.`,
    // Une copie de plan existe dans le dépôt (P22/S3/T5) : le suivi commun attend la clôture de chaque plan.
    ...(suivi?.decision === 'reporter' ? [consigneSuiviReporte(suivi.motif)] : []),
    "Mode orchestré : `/fin-de-tache`, section Mode orchestré — ta dernière ligne est `VERDICT:`. Tu es orchestrée : si l'outil Agent n'est pas disponible dans ton bac à sable, saute la relecture de session (je la lance moi-même).",
    CONSIGNE_AGENTS,
    CONSIGNE_SANS_AUTORISATION,
    "Ta réponse finale CLÔT ton tour : ce qui finit après elle n'est lu par personne, et « j'attends le rapport de l'agent » n'est pas un retour.",
    `Un blocage se diagnostique avant de conclure (WORKFLOW.md §9a) : ce qui est à ta portée se corrige et n'est pas un échec. En cas d'ÉCHEC, écris d'abord un rapport de passation dans plans/${plan}/${id}.echec.md, ligne \`Nature :\` comprise (gabarit : skill /reprendre-echec), committe-le sur ta branche, puis renvoie son chemin.`,
    'Réponse finale en UNE ligne, exactement : VERDICT: PASS|FAIL|QUESTION · MOTIF: <une phrase> · RAPPORT: <chemin, ou ->',
  ].join('\n');
}

/** Décision pour UNE session `en-attente` (P20/S6/T9) : jamais `remedier`, jamais un compteur lu ou écrit —
 * un arrêt sur un choix n'est ni une reprise ni une enquête. */
function decisionAttente(session) {
  const q = session.question;
  const id = session.session;
  if (q.reponse === null) {
    return {
      action: 'question',
      motif: `${id} s'est arrêtée sur un choix et attend ta réponse`,
      options: { source: 'attente-reponse', session: id, fichier: q.fichier, chemin: q.chemin },
    };
  }
  if (q.agent) {
    return { action: 'transmettre', session: id, agent: q.agent, message: q.reponse, question: q.chemin };
  }
  const decision = {
    action: 'reprendre',
    session: id,
    modele: session.modele,
    ...champAgent(session.modele, effortDeReprise(session, session.modele)),
    question: q.chemin,
    prompt: promptRepriseApresQuestion(id, q.chemin),
  };
  if (!q.agentIntrouvable) decision.avertissement = `${id} : \`Agent :\` sans identifiant dans ${q.chemin} — reprise à froid`;
  return decision;
}

/** Une action parmi celles de C2, dérivée de l'état déjà assemblé (`sortie`). Ordre des tests (T5,
 * P10/S2, incident ebm-msp 2026-09-24) : rebase, racine introuvable, interruption, `pousser` (arbre propre
 * seulement), le reste inchangé. */
function prochaineAction(sortie) {
  if (sortie.depot.rebase) {
    return {
      action: 'question',
      motif: 'rebase en cours : le résoudre avant de reprendre le plan',
      options: { source: 'rebase' },
    };
  }

  if (sortie.depot.racineIntrouvable) {
    return {
      action: 'question',
      motif: 'racine du dépôt introuvable (worktree lié d\'un dépôt à `.git` déplacé) : reprendre depuis l\'arbre principal',
      options: { source: 'racine-introuvable' },
    };
  }

  // Un plan clos est fini, sessions non cochées comprises : une session abandonnée, ou une preuve
  // dont les statuts vivent sur sa branche jetable, ne se relance pas (clôtures du 2026-10-08).
  // Copie de plan (P22/S5/T8) : clos, mais `main` ne contient pas encore la branche (push de clôture refusé ou
  // interrompu) — la clôture n'est pas finie tant que `main` n'a pas avancé.
  if (sortie.clos) return sortie.copieDePlan && !sortie.copieDePlan.mainContient ? { action: 'cloturer', avancerMain: true } : { action: 'fini' };

  const vagues = [...sortie.vagues].sort((a, b) => a.numero - b.numero);

  // Une session interrompue par quota (nature `interruption`) se relance avant tout `pousser`, et
  // ne consomme aucune reprise du budget (décision 2026-09-24, point 7).
  for (const vague of vagues) {
    const membres = vague.sessions.map((id) => sortie.sessions.find((s) => s.session === id)).filter(Boolean);
    const interrompue = membres.find((s) => s.etat === 'echec' && s.echec?.nature === 'interruption');
    if (interrompue) {
      return {
        action: 'relancer-interrompue',
        session: interrompue.session,
        modele: interrompue.modele,
        ...champAgent(interrompue.modele, effortDeReprise(interrompue, interrompue.modele)),
      };
    }
  }

  if (sortie.depot.amont && sortie.depot.amont.avance > 0) {
    if (sortie.depot.arbreSale) {
      return {
        action: 'question',
        motif: 'arbre non commité : impossible de pousser sans perdre ou masquer ce diff',
        options: { source: 'arbre-sale' },
      };
    }
    return { action: 'pousser' };
  }

  if (sortie.preuveN0 && !sortie.clos) {
    const invalide = sortie.sessions.find(s => s.etat === 'faite' && !s.preuve?.ok);
    if (invalide) return { action: 'valider-n0', session: invalide.session,
      motif: invalide.preuve?.motif ?? 'preuve N0 absente' };
  }
  const compromises = (s, visites = new Set()) => {
    if (visites.has(s.session)) return true;
    const suivants = new Set([...visites, s.session]);
    return (s.dependDe.match(/S\d+/g) ?? []).some(id => {
      const dep = sortie.sessions.find(x => x.session === id);
      return !dep || dep.etat !== 'faite' ||
        (dep.revue?.bloquant > 0 && dep.revue.dependances !== 'libres') || compromises(dep, suivants);
    });
  };
  const bloques = [];
  // Enquêtes du plan = somme, sur tous les `S*.echec.md` ayant existé (présents ou supprimés au PASS),
  // du maximum d'`enquete` de chacun (T4, P19/S3) — calculée à l'assemblage, depuis git.
  const enqueteTotalPlan = sortie.enquetesPlan ?? 0;

  for (const vague of vagues) {
    const membres = vague.sessions
      .map((id) => sortie.sessions.find((s) => s.session === id))
      .filter(Boolean);

    // Vague parallèle en vol (P21/S7/T16) : une session inscrite tourne dans sa copie — jamais relancée, et rien
    // d'autre de la vague ne se décide (revue, échec, question) tant qu'une copie tourne encore : l'orchestrateur
    // attend les notifications et collecte chaque verdict. Une fusion en conflit se pose en question une fois
    // la vague entièrement collectée.
    const enCours = membres.filter((s) => s.etat === 'en-cours');
    if (enCours.length > 0) {
      const tournent = enCours.filter((s) => !s.inscription.conflit);
      if (tournent.length > 0) {
        const aInscrire = membres.filter((s) => s.etat === 'a-lancer' && !compromises(s)).map((s) => s.session);
        return {
          action: 'attendre',
          vague: vague.numero,
          sessions: tournent.map((s) => ({ session: s.session, agent: s.inscription.agent, branche: s.inscription.branche })),
          ...(aInscrire.length > 0 ? { nonInscrites: aInscrire } : {}),
          ...(enCours.length > tournent.length ? { conflits: enCours.filter((s) => s.inscription.conflit).map((s) => s.session) } : {}),
        };
      }
      const c = enCours[0];
      const fichiers = c.inscription.conflit.fichiers ?? [];
      return {
        action: 'question',
        motif: `la fusion de ${c.session} dans main a rencontré un conflit${fichiers.length > 0 ? ` (${fichiers.join(', ')})` : ''} : fusion abandonnée (git merge --abort), copie et branche ${c.inscription.branche} conservées`,
        options: { source: 'fusion-conflit', session: c.session, branche: c.inscription.branche, fichiers },
      };
    }

    // Une session arrêtée sur un choix attend, quoi qu'il reste d'un rapport d'échec antérieur (P20/S6).
    const enAttente = membres.find((s) => s.etat === 'en-attente');
    if (enAttente) return decisionAttente(enAttente);

    const enEchec = membres.find((s) => s.etat === 'echec');
    if (enEchec) {
      if (vague.repriseManuelle) {
        return {
          action: 'question',
          motif: `vague ${vague.numero} marquée reprise-manuelle : arrêt sur l'échec de ${enEchec.session}`,
          options: { source: 'reprise-manuelle', session: enEchec.session },
        };
      }
      const decision = remedier(enEchec, enqueteTotalPlan, sortie.remediationOpus ?? 0);
      if (decision.action === 'verifier-premisse') {
        decision.chemin = `plans/${sortie.plan}/${enEchec.session}.echec.md`;
      }
      if (decision.action === 'reprendre' || decision.action === 'enqueter') {
        Object.assign(decision, champAgent(decision.modele, effortDeReprise(enEchec, decision.modele)));
      }
      if (enEchec.echec.avertissementAuto) {
        decision.avertissement = decision.avertissement
          ? `${decision.avertissement} · ${enEchec.echec.avertissementAuto}`
          : enEchec.echec.avertissementAuto;
      }
      return decision;
    }

    const toutesFaites = membres.every((s) => s.etat === 'faite'); // vrai par défaut si vague sans membre (clôture)
    // Vague entièrement faite : revue (plans stampés `Workflow :` seulement — un plan antérieur à
    // C4/C3 n'a jamais produit de .revue.md, lui en exiger un serait un état deviné), puis
    // validation-humaine.
    if (sortie.workflow) {
      // Une session `low` n'est pas relue (C7) — sauf si elle touche un chemin sensible (P20/S8/T12) —
      // exclue ici, au seul endroit qui décide quoi relire (T3, P7/S2), plutôt que de compter sur
      // la prose du relecteur pour l'appliquer.
      const sansRevue = membres.filter(
        (s) =>
          s.etat === 'faite' &&
          (s.fichiersSensibles.length > 0 ||
            (s.effort !== 'low' && s.zone && s.zone.replace(/`/g, '').trim().toLowerCase() !== 'aucune')) &&
          (!s.revue || s.revue.couverture !== 'complète'),
      );
      if (sansRevue.length > 0) {
        const epuisee = sansRevue.find(s => s.revue && s.revue.reprises >= 1);
        if (epuisee) return { action: 'question', motif: `revue ${epuisee.session} interrompue après une reprise`,
          options: { source: 'revue-incomplete', session: epuisee.session } };
        return {
          action: 'relire',
          vague: vague.numero,
          sessions: sansRevue.map((s) => ({ session: s.session, effort: s.effort, reprise: s.revue ? 1 : 0, sensibles: s.fichiersSensibles })),
        };
      }
    }

    // « validée » (accents/casse libres) dans le libellé de la vague l'acquitte explicitement
    // (T5, P10/S2) — l'acquittement implicite par le démarrage de la vague suivante reste valable.
    // La validation humaine ne se demande que sur une vague ENTIÈREMENT faite (P21/S1/T3, incident
    // torrent-uploader 2026-10-25 : un « oui » aurait validé le jugement d'une session jamais lancée). Un membre
    // qui n'a pas tourné parce qu'un prérequis amont est `[x]!` (revue à bloquant non trié) rend la question
    // `dependance-revue` — celle qui existe déjà plus bas — plutôt qu'une validation de travail incomplet.
    if (vague.validationHumaine && !vague.validee) {
      const bloquesDeLaVague = membres.filter((s) => s.etat === 'a-lancer' && compromises(s));
      const attendue = toutesFaites ||
        (membres.some((s) => s.etat === 'faite') && bloquesDeLaVague.length > 0 &&
          !membres.some((s) => s.etat === 'a-lancer' && !compromises(s)));
      const suivante = vagues.find((v) => v.numero === vague.numero + 1);
      const suivanteDemarree = attendue && suivante
        ? suivante.sessions.some((id) => {
            const s = sortie.sessions.find((x) => x.session === id);
            return s && s.etat !== 'a-lancer';
          })
        : false;
      if (attendue && !suivanteDemarree) {
        if (toutesFaites) return { action: 'validation-humaine', vague: vague.numero };
        return {
          action: 'question',
          motif: `prérequis non validés : ${bloquesDeLaVague.map((s) => s.session).join(', ')} (vague ${vague.numero} marquée validation-humaine : elle n'est pas entièrement faite)`,
          options: { source: 'dependance-revue', sessions: bloquesDeLaVague.map((s) => s.session) },
        };
      }
    }
    if (!toutesFaites) {
      const candidats = membres.filter((s) => s.etat === 'a-lancer');
      bloques.push(...candidats.filter(comp => compromises(comp)).map(s => s.session));
      const aLancer = candidats.filter(s => !compromises(s));
      if (aLancer.length === 0) continue;
      const effortInvalide = aLancer.find((s) => !EFFORTS_LANCABLES.includes(s.effort));
      if (effortInvalide) return questionEffortInvalide(effortInvalide);
      // Second plan (P22/S3/T4) : un autre plan est commencé dans ce dossier et celui-ci n'y a jamais été lancé —
      // la question vient avant l'arbre sale, qui est peut-être celui de l'autre plan (une copie ne le verrait pas).
      const questionSecond = questionSecondPlan(sortie);
      if (questionSecond) return questionSecond;
      const questionArbre = arreteSurArbreSale(aLancer, sortie.plan);
      if (questionArbre) return questionArbre;
      // Suivi commun (P22/S3/T5) : reporté tant qu'une copie de plan existe — la consigne part avec le lancement.
      const suivi = suiviCommun();
      const champSuivi = suivi.decision === 'reporter' ? { suiviCommun: suivi } : {};
      // Le mot `pastille` d'une ligne « en clair » : lu, ignoré, signalé (P20/S6) — lancée comme les autres.
      const pastilles = aLancer.filter((s) => s.pastille).map((s) => s.session);
      const avertissementPastille = pastilles.length > 0
        ? { avertissement: `${pastilles.join(', ')} : marque « pastille » héritée, ignorée — lancée en sous-agent comme les autres` }
        : {};
      // Plan `Parallèle : oui` (P21/S7/T15) : toute la vague à la fois, chaque appel dans sa copie isolée, sans
      // plafond — ou une seule session, en série, avec le motif. Un plan sans la ligne ne passe jamais ici.
      if (sortie.parallele) {
        const motif = motifSerie(sortie, aLancer);
        if (motif) {
          const s = aLancer.find((x) => sortie.vagueEnCours?.serie.includes(x.session)) ?? aLancer[0];
          return {
            action: 'lancer',
            vague: vague.numero,
            parallele: false,
            motifSerie: motif,
            sessions: [{ session: s.session, modele: s.modele, effort: s.effort, ...champAgent(s.modele, s.effort) }],
            ...champSuivi,
            ...avertissementPastille,
          };
        }
        return {
          action: 'lancer',
          vague: vague.numero,
          parallele: true,
          sessions: aLancer.map((s) => {
            const champ = champAgent(s.modele, s.effort);
            if (champ.agent) champ.agent = { ...champ.agent, isolation: 'worktree' };
            return { session: s.session, modele: s.modele, effort: s.effort, ...champ, prompt: promptSessionParallele(s.session, suivi) };
          }),
          ...champSuivi,
          ...avertissementPastille,
        };
      }
      return {
        action: 'lancer',
        vague: vague.numero,
        sessions: aLancer.map((s) => ({
          session: s.session,
          modele: s.modele,
          effort: s.effort,
          ...champAgent(s.modele, s.effort),
        })),
        ...champSuivi,
        ...(pastilles.length > 0
          ? { avertissement: `${pastilles.join(', ')} : marque « pastille » héritée, ignorée — lancée en sous-agent comme les autres` }
          : {}),
      };
    }

    // Sinon : vague déjà validée (explicitement, ou implicitement par le démarrage de la suivante) —
    // continuer.
  }

  // Une session `a-lancer` qui n'appartient à aucune vague ne sera jamais lancée par la boucle
  // ci-dessus : le dire plutôt que rendre `fini` sur un plan qui a encore du travail non ordonnancé
  // (T4, P10/S2).
  const idsDansVagues = new Set(vagues.flatMap((v) => v.sessions));
  const horsVague = sortie.sessions.filter((s) => s.etat === 'a-lancer' && !idsDansVagues.has(s.session));
  if (horsVague.length > 0) {
    return {
      action: 'question',
      motif: `session(s) absente(s) de toute vague de l'Ordonnancement : ${horsVague.map((s) => s.session).join(', ')}`,
      options: { source: 'session-hors-vague', sessions: horsVague.map((s) => s.session) },
    };
  }

  if (bloques.length > 0) return { action: 'question', motif: `prérequis non validés : ${bloques.join(', ')}`,
    options: { source: 'dependance-revue', sessions: bloques } };

  // Clôture (T6, P10/S2, décision 2026-09-24 point 4) : un plan stampé `Workflow :` sans `Clos :`
  // dans l'index revient à l'orchestrateur pour `fin-de-plan.md`, qui pose le marqueur — un plan déjà
  // clos, ou antérieur à C4 (jamais stampé), rend directement `fini`.
  if (sortie.workflow && !sortie.clos) {
    return { action: 'cloturer' };
  }
  return { action: 'fini' };
}

/** Écart `Workflow : v` index ↔ version courante — un avertissement, jamais une action (Étape 4). */
function avertissementVersion(sortie) {
  if (!sortie.workflow) return null;
  try {
    const binDir = dirname(fileURLToPath(import.meta.url));
    const manifestSource = join(binDir, '..', '.claude-plugin', 'plugin.json');
    const racine = racineDepot();
    const manifestVendore = racine ? join(racine, '.claude', 'workflow', 'manifest.json') : null;
    let versionCourante = null;
    if (existsSync(manifestSource)) {
      versionCourante = JSON.parse(readFileSync(manifestSource, 'utf8')).version;
    } else if (manifestVendore && existsSync(manifestVendore)) {
      versionCourante = JSON.parse(readFileSync(manifestVendore, 'utf8')).version;
    }
    if (versionCourante && sortie.workflow.replace(/^v/, '') !== String(versionCourante).replace(/^v/, '')) {
      return `index déclare Workflow : v${sortie.workflow}, plugin en v${versionCourante}`;
    }
  } catch {
    /* best-effort, jamais bloquant */
  }
  return null;
}

// ── Textes finaux (P20/S5/T8, point 10a de la revue externe du 2026-10-13) ───────────────────────────
// Chaque action porte un champ `texte` : le texte FINAL à relayer tel quel (annonce de vague, question
// avec ses options, rapport final). Le moteur ne connaît que le disque et git, il ne rédige que ce
// qu'il peut lire : les `subagent_tokens` et les motifs rendus dans la conversation ne sont pas sur
// disque — le texte le dit (« à compléter par l'orchestrateur ») plutôt que d'inventer une valeur.
// La PREMIÈRE ligne reste celle d'avant (`<action> — …`) : c'est ce que lisent `noter.mjs` et les mods.
// Les gabarits sont ceux de `orchestrer-plan/SKILL.md` (Étapes 1 et 3), déplacés ici sans changement
// de forme ; S12 réduira la skill à « relaie `texte` ».

/** Espaces et retours à la ligne ramenés à un seul espace — une phrase d'index écrite sur plusieurs
 * lignes se relaie sur une seule, mot pour mot. */
const une = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function premiereLigne(action) {
  switch (action.action) {
    case 'lancer':
      return `lancer — vague ${action.vague} : ${action.sessions.map((s) => s.session).join(', ') || '—'}`;
    case 'verifier-premisse':
      return `verifier-premisse — ${action.session}`;
    case 'reprendre':
      return `reprendre — ${action.session} (${action.modele}${action.option ? ` · option ${action.option}` : ''})`;
    case 'enqueter':
      return `enqueter — ${action.session} (${action.modele})`;
    case 'transmettre':
      return `transmettre — ${action.session}`;
    case 'relancer-interrompue':
      return `relancer-interrompue — ${action.session} (${action.modele})`;
    case 'relire':
      return `relire — vague ${action.vague} : ${action.sessions.map((s) => s.session).join(', ')}`;
    case 'valider-n0':
      return `valider-n0 — ${action.session}`;
    case 'validation-humaine':
      return `validation-humaine — vague ${action.vague}`;
    case 'attendre':
      return `attendre — vague ${action.vague} : ${action.sessions.map((s) => s.session).join(', ')}`;
    case 'ouvrir-copie':
      return `ouvrir-copie — ${action.plan} : ${action.dossier}`;
    case 'question':
      return `question — ${action.motif}`;
    default: // pousser, fini, cloturer : une ligne nue, comme avant
      return action.action;
  }
}

// ── Prose de l'Ordonnancement : *Pourquoi maintenant* et lignes « en clair » COMPLÈTES ───────────────
// Le lecteur d'index (`lire-index.mjs`) ne garde que la première ligne d'une phrase « en clair » et
// ignore le *Pourquoi maintenant* ; un index réel les écrit sur plusieurs lignes (plans/P20/index.md).
// Relayer une phrase coupée serait la relayer fausse : ce balayage reprend la prose, et elle seule.
// Table, vagues et statuts restent lus par le lecteur unique.
function lireProse(texte) {
  const vagues = new Map(); // numero → { pourquoi, enClair: { S<k>: texte } }
  let dans = false;
  let vague = null;
  let cible = null; // { objet, cle } : où se prolonge une ligne de continuation
  for (const brute of String(texte ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const l = brute.trim();
    if (/^##\s+Ordonnancement/.test(l)) { dans = true; continue; }
    if (dans && /^##\s+/.test(l)) break;
    if (!dans) continue;
    const v = /^(?:-\s*)?\*\*Vague\s+(\d+)/.exec(l);
    if (v) {
      vague = { pourquoi: '', enClair: {} };
      vagues.set(Number(v[1]), vague);
      cible = null;
      continue;
    }
    if (!vague) continue;
    const p = /^\*Pourquoi maintenant\*\s*:\s*(.*)$/.exec(l);
    if (p) { vague.pourquoi = p[1]; cible = { objet: vague, cle: 'pourquoi' }; continue; }
    const s = /^-\s*\*\*(S\d+)\*\*\s*[—-]\s*(.*)$/.exec(l);
    if (s) { vague.enClair[s[1]] = s[2]; cible = { objet: vague.enClair, cle: s[1] }; continue; }
    if (l === '' || l.startsWith('- ')) { cible = null; continue; }
    if (cible) cible.objet[cible.cle] += ` ${l}`;
  }
  for (const v of vagues.values()) {
    v.pourquoi = une(v.pourquoi);
    for (const k of Object.keys(v.enClair)) v.enClair[k] = une(v.enClair[k]);
  }
  return { vagues };
}

const idsDeDependance = (s) => s.dependDe.match(/S\d+/g) ?? [];
const sessionDe = (sortie, id) => sortie.sessions.find((x) => x.session === id);

// ── Annonce de vague (Étape 1 de la skill) ───────────────────────────────────────────────────────────
function texteLancer(action, sortie, prose) {
  const vagues = [...sortie.vagues].sort((a, b) => a.numero - b.numero);
  const vague = vagues.find((v) => v.numero === action.vague);
  const suivante = vagues.find((v) => v.numero === action.vague + 1);
  const proseVague = prose.vagues.get(action.vague);
  const sansClair = [];
  const out = [];
  out.push(`▶ Vague ${action.vague}/${vagues.length} — ${action.sessions.length} session(s)`);
  out.push(`   Pourquoi cette vague maintenant : ${proseVague?.pourquoi || "(non renseigné dans l'index)"}`);
  out.push(
    `   Si une session échoue : ${
      vague?.repriseManuelle
        ? "reprise manuelle — je m'arrête et je te rends la main"
        : "je diagnostique, je reprends une fois, j'enquête si la reprise cale — je ne te sollicite que s'il y a un choix à faire, et sous forme de question"
    }`,
  );
  out.push(
    `   Fin de vague : ${
      vague?.validationHumaine
        ? 'validation humaine — je m\'arrête pour ton jugement'
        : suivante
          ? `j'enchaîne sur la vague ${suivante.numero}`
          : 'je passe à la clôture du plan'
    }`,
  );
  // Plan `Parallèle : oui` seulement (P21/S7/T15) : un plan sans la ligne garde l'annonce d'avant, mot pour mot.
  if (action.parallele === true) {
    out.push(`   En parallèle : ${action.sessions.length > 1 ? `les ${action.sessions.length} sessions partent ensemble` : 'la session part'}, chacune dans sa copie isolée du dépôt ; le moteur fusionne chaque copie dans \`main\` à la collecte.`);
  } else if (action.parallele === false) {
    out.push(`   En série (plan \`Parallèle : oui\`) : ${action.motifSerie}.`);
  }
  // Une copie de plan existe dans le dépôt (P22/S3/T5) : un dépôt sans copie garde l'annonce d'avant, mot pour mot.
  if (action.suiviCommun?.decision === 'reporter') {
    out.push(`   ${consigneSuiviReporte(action.suiviCommun.motif, { sessions: true })}`);
  }
  for (const { session: id } of action.sessions) {
    const s = sessionDe(sortie, id);
    const clair = proseVague?.enClair[id];
    out.push('');
    out.push(`   ${id} · ${s?.titre ?? ''}`);
    if (clair) out.push(`      En clair : ${une(clair)}`);
    else sansClair.push(id);
    out.push(`      Tâches ${s?.taches ?? '—'} · ${s?.modele ?? '?'}/${s?.effort ?? '?'}`);
    const ids = s ? idsDeDependance(s) : [];
    const passees = ids.length > 0 && ids.every((d) => sessionDe(sortie, d)?.etat === 'faite');
    const dep = ids.length === 0 ? '—' : `${ids.join(', ')}${passees ? `, déjà passée${ids.length > 1 ? 's' : ''}` : ''}`;
    out.push(`      Fichiers touchés : ${s?.zone ?? '—'} · Dépend de : ${dep}`);
  }
  out.push('');
  out.push('   Pendant que ça tourne : ne pas modifier les fichiers listés — les sessions y écrivent.');
  out.push(`   À la fin : un commit par tâche, retrouvable par son repère \`Plan: ${sortie.plan}/S<k>/T<m>\`.`);
  if (sansClair.length > 0) {
    out.push(`   Index sans ligne « en clair » pour ${sansClair.join(', ')} : annoncé sans elle, jamais inventée.`);
  }
  return out.join('\n');
}

// ── `## Issues` d'un rapport d'échec : les options, recopiées ligne à ligne ──────────────────────────
const CLES_MECANIQUES = ['nature', 'tentatives', 'blocage', 'mesure', 'auto', 'premisse'];

/** `{ lignes, recommandation }` — `lignes` : les lignes de la section `## Issues`, sans rien changer ;
 * `recommandation` : le texte d'une ligne « Recommandation : … » si le rapport en porte une. La section
 * s'arrête au titre suivant, ou à une ligne mécanique (`Premisse :` est ajoutée EN FIN de fichier par
 * l'orchestrateur, après les issues — elle n'est pas une option). Rapport absent ou sans section :
 * `{ lignes: [], recommandation: null }`. */
function lireIssues(id) {
  const chemin = join(RACINE, 'plans', plan, `${id}.echec.md`);
  if (!existsSync(chemin)) return { lignes: [], recommandation: null };
  const lignes = [];
  let recommandation = null;
  let dans = false;
  for (const brute of readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (/^##\s+Issues\s*$/i.test(brute.trim())) { dans = true; continue; }
    if (!dans) continue;
    if (/^##\s/.test(brute)) break;
    const cle = /^([A-Za-zÀ-ÿ ]+?)\s*:/.exec(brute.trim());
    if (cle && CLES_MECANIQUES.includes(normaliserSimple(cle[1]))) break;
    const reco = /^(?:ma\s+)?recommandation\s*:\s*(.*)$/i.exec(brute.trim());
    if (reco) { recommandation = reco[1].trim(); continue; }
    if (brute.trim() !== '') lignes.push(brute.replace(/\s+$/, ''));
  }
  return { lignes, recommandation };
}

// ── Questions (Étape 3 de la skill) : une entrée par `options.source` ────────────────────────────────
const REPLI_SESSION = (id) => [
  `Reprendre la session à la main — débloque ${id}`,
  'Sortir la session du plan — débloque les autres sessions',
];
const ARBRE_SALE_FICHIERS = [
  'Committer ces fichiers toi-même, puis relancer — débloque la vague',
  'Les mettre de côté (git stash), puis relancer — débloque la vague, tes changements restent récupérables',
  'Sortir la session concernée de la vague (index) — débloque les autres sessions',
];
const ARBRE_SALE_ZONE = [
  'Réécrire ce segment en chemins explicites dans l\'index, puis relancer — débloque la vague',
  'Sortir la session concernée de la vague (index) — débloque les autres sessions',
];

/** Sources dont la question vise le plan entier, pas une session : rien ne reste lançable sans
 * décider, et l'en-tête de la question ne porte pas de `S<k>`. */
const SOURCES_PLAN = ['rebase', 'autostash', 'racine-introuvable', 'historique-partiel', 'session-hors-vague', 'boucle-appliquer', 'ecriture-echec', 'copies-restantes', 'second-plan', 'mauvaise-copie', 'fusion-cloture', 'n0-apres-fusion', 'main-en-mouvement', 'fusion-entrante'];

/** `{ question, options, graines, rapport }` pour une `question` du moteur, ou `null` si la source est
 * inconnue (l'appelant rend alors l'option unique « mettre à jour le workflow »). `options` : listes
 * fixes de la skill (arbre-sale, zone illisible, revue-incomplete, dependance-revue), `liste` de S3
 * (panne d'environnement), sinon un repli dont chaque première ligne reprend le motif du moteur ; la
 * section `## Issues` du rapport, quand il y en a une, les remplace (`redigerQuestion`). */
function definirQuestion(action, sortie) {
  const o = action.options ?? {};
  const id = o.session ?? null;
  const ids = o.sessions ?? [];
  const nomsIds = ids.join(', ');
  switch (o.source) {
    case 'boucle-appliquer':
      return {
        question: `Le moteur a enchaîné ${o.tours} gestes sans atteindre une action pour un agent ou pour toi : que fait-on ?`,
        options: [
          "Relancer le moteur (`--appliquer`) : chaque appel repart de l'état du disque — débloque le plan si la cause était passagère",
          "Lire l'état (`prochaine-action.mjs P<n> --etat`) et déposer un incident du workflow (§9b, nature `orchestration`) si le moteur tourne en rond — débloque le plan une fois le défaut corrigé",
        ],
        graines: [],
      };
    case 'copies-restantes': {
      const copies = o.copies ?? [];
      const relancer = `\`node ${cheminScript()} ${plan} --appliquer --cloture-faite\``;
      return {
        question: `Des restes de copies de session ne sont pas retirés (${copies.map((c) => c.chemin).join(', ')}) : que fait-on ?`,
        contexte: copies.map((c) => `${c.chemin} — ${c.motif}`),
        options: [
          `Retirer les restes : \`node ${cheminScript()} --retirer-copies\` (réessaie ce qu'un fichier retenu a empêché ; ne touche jamais la copie d'une session non fusionnée ni un dossier qui contient un .git), puis relancer ${relancer} — débloque la clôture`,
          `Examiner puis retirer à la main ${copies.length > 1 ? 'les dossiers nommés' : 'le dossier nommé'} (\`git worktree remove --force --force <dossier>\` pour une copie enregistrée), puis relancer ${relancer} — débloque la clôture`,
        ],
        graines: [],
      };
    }
    case 'second-plan': {
      // P22/S3/T4 : posée une fois par plan — `ici` est gardée dans `.claude/plan-en-cours.json`.
      const autres = (o.autres ?? []).join(', ');
      const ici = `Ici, à côté de ${autres} : \`node ${cheminScript()} ${plan} --appliquer --reponse-second-plan ici\` — réponse gardée, la question ne revient plus pour ${plan} ; les deux plans partagent ce dossier, son contrôle N0 et ses pushs — débloque ${plan}`;
      if (o.copieImpossible) {
        return {
          question: `${autres} est déjà commencé dans ce dossier et une copie de ${plan} n'est pas possible ici : lancer ${plan} à côté ?`,
          contexte: [o.copieImpossible],
          options: [ici],
          graines: [],
        };
      }
      return {
        question: `Un autre plan est commencé dans ce dossier (${autres}) : où exécuter ${plan} ?`,
        options: [
          `Dans une copie : \`node ${cheminScript()} ${plan} --appliquer --reponse-second-plan copie\` — le moteur crée ${o.dossier} (branche plan/${plan}, poussée) et te dit d'y ouvrir la conversation ; ${autres} continue ici sans voir les fichiers de ${plan} — débloque ${plan}`,
          ici,
        ],
        graines: [],
      };
    }
    case 'fusion-cloture': {
      // P22/S5/T8 : jamais résolu par le moteur ni par l'orchestrateur — la copie et sa branche restent intactes.
      const fichiers = (o.fichiers ?? []).length > 0 ? ` (${o.fichiers.join(', ')})` : '';
      return {
        question: `\`main\` ne se fusionne pas dans ${o.branche} sans conflit${fichiers} : que fait-on ?`,
        options: [
          `Résoudre à la main dans cette copie : \`git merge --no-ff -m "Fusion main dans ${o.branche}" origin/main\` (jamais de ligne \`Plan: ${plan}/S<k>/\` dans ce message), régler les conflits, committer, puis relancer \`node ${cheminScript()} ${plan} --appliquer\` — N0 est rejoué sur le résultat — débloque la clôture`,
          `Abandonner la clôture pour l'instant : rien n'est poussé vers \`main\`, la copie et la branche ${o.branche} restent telles quelles — ${plan} attend`,
        ],
        graines: [],
      };
    }
    case 'n0-apres-fusion':
      // P22/S5/T8 : le N0 du résultat de la fusion, pas une preuve de session — rouge, `main` n'avance pas.
      return {
        question: `Le contrôle N0 est rouge sur la fusion de \`main\` dans ${o.branche} (${(o.commandes ?? []).join(', ') || 'commandes non nommées'}) : que fait-on ?`,
        contexte: o.resume ? [o.resume] : [],
        options: [
          `Corriger dans cette copie (commit sur ${o.branche}), puis relancer \`node ${cheminScript()} ${plan} --appliquer\` — N0 est rejoué sur le résultat — débloque la clôture`,
          `Abandonner la clôture pour l'instant : rien n'est poussé vers \`main\`, la copie et la branche ${o.branche} restent telles quelles — ${plan} attend`,
        ],
        graines: [],
      };
    case 'main-en-mouvement':
      // P22/S5/T8 : `main` a avancé entre la fusion et chaque push de la clôture.
      return {
        question: `\`main\` a avancé avant chacun des ${o.tentatives} pushs de la clôture de ${plan} : que fait-on ?`,
        contexte: o.detail ? [`dernier refus : ${o.detail}`] : [],
        options: [
          `Relancer \`node ${cheminScript()} ${plan} --appliquer\` une fois \`main\` calme : la fusion de \`main\`, N0 et le push vers \`main\` sont repris (\`Clos :\` est déjà posé dans la copie) — débloque la clôture`,
        ],
        graines: [],
      };
    case 'fusion-entrante': {
      // P22/S5/T8 : dossier principal, commits entrants porteurs d'une fusion — jamais un rebase (sonde M5).
      const fichiers = (o.fichiers ?? []).length > 0 ? ` (${o.fichiers.join(', ')})` : '';
      return {
        question: `Les commits du dépôt distant (dont une fusion, clôture d'une copie de plan) ne se fusionnent pas avec les tiens sans conflit${fichiers} : que fait-on ?`,
        options: [
          'Fusionner à la main (`git pull --no-rebase`, régler les conflits, committer — jamais de rebase : il périmerait les preuves N0 non poussées), puis relancer — débloque le plan',
        ],
        graines: [],
      };
    }
    case 'mauvaise-copie':
      // P22/S3/T5 : une copie de plan ne déroule que son plan.
      return {
        question: `Ce dossier est la copie de ${o.planCopie} : où exécuter ${plan} ?`,
        options: [
          `Ouvrir la conversation de ${plan} dans le dossier principal (\`${o.principal}\`), puis y lancer \`/orchestrer-plan ${plan}\` — débloque ${plan}`,
          `Continuer ${o.planCopie} dans ce dossier : \`/orchestrer-plan ${o.planCopie}\` — ${plan} attend`,
        ],
        graines: [],
      };
    case 'ecriture-echec':
      return {
        question: `Une écriture du moteur a échoué (${o.geste}) : que fait-on ?`,
        options: [
          `Régler la cause (${o.detail}), puis relancer — l'état est celui du disque, rien n'est à défaire — débloque le plan`,
        ],
        graines: [],
      };
    case 'rebase':
      if (o.abandonne) {
        return {
          question: 'Le rebase de tes commits sur ceux du dépôt distant a rencontré un conflit et a été abandonné : que fait-on ?',
          options: ['Réconcilier à la main (`git pull --rebase`, régler les conflits, `git rebase --continue`), puis relancer — débloque le plan'],
          graines: [],
        };
      }
      return {
        question: 'Un rebase est en cours : comment le résoudre avant de reprendre le plan ?',
        options: ['Résoudre le rebase à la main (`git rebase --abort`, ou `--continue` une fois les conflits réglés), puis relancer — débloque le plan'],
        graines: [],
      };
    case 'autostash':
      return {
        question: `Le rebase a réussi, mais tes modifications locales ne se réappliquent pas sans conflit (${(o.fichiers ?? []).join(', ')}) : que fait-on ?`,
        options: ['Régler les conflits à la main (elles sont aussi dans `git stash` : `git stash drop` une fois réglé), puis relancer — débloque le plan, qui poussera alors'],
        graines: [],
      };
    case 'racine-introuvable':
      return {
        question: "La racine du dépôt est introuvable : depuis où reprendre le plan ?",
        options: ["Reprendre depuis l'arbre principal du dépôt (pas depuis ce worktree lié), puis relancer — débloque le plan"],
        graines: [],
      };
    case 'historique-partiel':
      return {
        question: "L'historique git du clone est partiel et n'a pas pu être complété : que fait-on ?",
        options: ['Lancer `git fetch --unshallow` à la main, puis relancer — débloque le plan'],
        graines: [],
      };
    case 'arbre-sale':
      if (o.motif === 'arbre-inverifiable') {
        return {
          question: 'Git ne répond pas dans ce dépôt : que fait-on ?',
          options: ['Vérifier git dans ce dépôt, puis relancer — débloque la vague'],
          graines: id ? [id] : [],
        };
      }
      if (o.segment) {
        return {
          question: `La zone modifiée de ${id} ne se lit pas (« ${o.segment} ») : que fait-on ?`,
          options: ARBRE_SALE_ZONE,
          graines: id ? [id] : [],
        };
      }
      if (id) {
        return {
          question: `Des fichiers non commités recoupent la zone de ${id} : que fait-on ?`,
          options: ARBRE_SALE_FICHIERS,
          graines: [id],
        };
      }
      return {
        question: 'Des fichiers non commités empêchent de pousser : que fait-on ?',
        options: [
          'Committer ces fichiers toi-même, puis relancer — débloque le push',
          'Les mettre de côté (git stash), puis relancer — débloque le push, tes changements restent récupérables',
        ],
        graines: [],
      };
    case 'budget-epuise':
      return {
        question: o.nature === 'environnement'
          ? `Une panne d'environnement bloque ${id} : que fait-on ?`
          : `Le budget de reprises ou d'enquête de ${id} est épuisé : que fait-on ?`,
        options: Array.isArray(o.liste) && o.liste.length > 0 ? o.liste : REPLI_SESSION(id),
        graines: [id],
      };
    case 'budget-opus':
      return {
        question: `La remédiation Opus du plan est déjà consommée : que fait-on pour ${id} ?`,
        options: REPLI_SESSION(id),
        graines: [id],
      };
    case 'effort-invalide':
      return {
        question: `L'effort de ${id} ("${o.effort}") ne se lance pas depuis l'index : que fait-on ?`,
        options: [
          `Corriger la colonne Effort de ${id} dans l'index (low, medium, high ou xhigh), puis relancer — débloque ${id}`,
          'Sortir la session du plan — débloque les autres sessions',
        ],
        graines: [id],
      };
    case 'nature-inconnue':
      return {
        question: `La ligne \`Nature :\` du rapport de ${id} n'est pas reconnue ("${o.valeur}") : que fait-on ?`,
        options: [
          `Corriger la ligne \`Nature :\` de plans/${plan}/${id}.echec.md (environnement, exécution, prémisse, filtre ou interruption), puis relancer — débloque ${id}`,
          ...REPLI_SESSION(id),
        ],
        graines: [id],
      };
    case 'filtre':
      return {
        question: `Un filtre de contenu a arrêté ${id} : que fait-on ?`,
        options: [
          `Reformuler la tâche qui déclenche le filtre dans plans/${plan}/${id}.md, puis relancer — débloque ${id}`,
          ...REPLI_SESSION(id),
        ],
        graines: [id],
      };
    case 'etape6': {
      const phrases = {
        'premisse-confirmee': `Le constat de ${id} est confirmé : le plan repose sur une prémisse fausse — que fait-on ?`,
        'premisse-indecidable': `La prémisse de ${id} ne se vérifie pas par lecture : que fait-on ?`,
        'premisse-illisible': `La ligne \`Premisse :\` du rapport de ${id} est illisible : que fait-on ?`,
        'premisse-deja-verifiee': `La prémisse de ${id} a déjà été vérifiée, sans issue écrite : que fait-on ?`,
      };
      const premiere = {
        'premisse-confirmee': `Réviser le plan pour tenir compte de ce constat (\`/cadrer\`, puis \`/nouveau-plan\`), puis relancer — débloque ${id}`,
        'premisse-indecidable': `Sonder la prémisse à la main (une mesure commitée), puis relancer — débloque ${id}`,
        'premisse-illisible': `Corriger la ligne \`Premisse :\` du rapport (refutee, confirmee ou indecidable), puis relancer — débloque ${id}`,
        'premisse-deja-verifiee': `Réviser le plan pour tenir compte de ce constat (\`/cadrer\`, puis \`/nouveau-plan\`), puis relancer — débloque ${id}`,
      };
      const cas = phrases[o.cas] ? o.cas : 'premisse-confirmee';
      return {
        question: phrases[cas],
        options: [premiere[cas], ...REPLI_SESSION(id)],
        graines: [id],
      };
    }
    case 'reprise-manuelle':
      return {
        question: `La vague est en reprise manuelle et ${id} a échoué : que fait-on ?`,
        options: [
          `Reprendre ${id} à la main (rapport : plans/${plan}/${id}.echec.md), puis relancer — débloque ${id}`,
          'Sortir la session du plan — débloque les autres sessions',
        ],
        graines: [id],
      };
    case 'revue-incomplete':
      return {
        question: `La revue de ${id} est restée incomplète après une reprise : que fait-on ?`,
        options: [
          `Terminer la revue de ${id} à la main (plans/${plan}/${id}.revue.md : \`Bloquant :\` et \`Couverture : complète\`), puis relancer — débloque la vague suivante`,
          `Reporter le plan — la revue de ${id} reste interrompue, sa couverture n'est pas annoncée complète`,
        ],
        graines: [id],
        rapport: `plans/${plan}/${id}.revue.md`,
      };
    case 'dependance-revue': {
      const bloquantes = new Set();
      const remonter = (s, vus = new Set()) => {
        for (const d of idsDeDependance(s)) {
          if (vus.has(d)) continue;
          vus.add(d);
          const dep = sessionDe(sortie, d);
          if (!dep) continue;
          if (dep.etat === 'faite' && dep.revue?.bloquant > 0 && dep.revue.dependances !== 'libres') bloquantes.add(d);
          remonter(dep, vus);
        }
      };
      for (const r of ids) { const s = sessionDe(sortie, r); if (s) remonter(s); }
      const sources = [...bloquantes];
      return {
        question: `Les prérequis de ${nomsIds} ont des bloquants de revue non triés : que fait-on ?`,
        options: [
          `Corriger le prérequis${sources.length > 1 ? 's' : ''} ${sources.join(', ') || '(voir sa revue)'} (bloquants de sa revue), puis relancer — débloque ${nomsIds}`,
          `Lever le bloquant de ${sources.join(', ') || '<S>'} si une décision le justifie : \`node ${cheminScript()} ${plan} --appliquer --lever-bloquant ${sources.length === 1 ? sources[0] : `<${sources.join('|') || 'S'}>`} <docs/decisions/…>\` — débloque ${nomsIds}`,
        ],
        graines: [], // les sessions en attente ne sont pas des graines : leurs dépendances les bloquent déjà
        rapport: sources.length > 0 ? `plans/${plan}/${sources[0]}.revue.md` : null,
        attente: ids,
      };
    }
    case 'attente-reponse': {
      // Le fichier de la session : ses lignes d'options sont recopiées, numérotées seulement si elles ne le sont pas.
      const q = sessionDe(sortie, id).question;
      const numerotees = q.options.some((l) => /^\s*\d+[.)]\s/.test(l));
      return {
        question: q.question ?? `${id} attend ta réponse`,
        options: q.options.length === 0
          ? ['Répondre par écrit — la session reprend avec ta réponse']
          : q.options.map((l) => l.trimEnd()),
        dejaNumerotees: q.options.length > 0 && numerotees,
        contexte: q.contexte,
        graines: [id],
        rapport: q.fichier ?? q.chemin,
      };
    }
    case 'fusion-conflit': {
      // Jamais résolu par le moteur ni par l'orchestrateur (P21/S7/T16, décision clé) : deux gestes, chacun écrit.
      const fichiers = (o.fichiers ?? []).length > 0 ? ` (${o.fichiers.join(', ')})` : '';
      return {
        question: `La copie de ${id} ne se fusionne pas dans main sans conflit${fichiers} : que fait-on ?`,
        options: [
          `Résoudre à la main : \`git merge --no-ff -m "Fusion ${plan}/${id}" ${o.branche}\` (jamais \`Plan: ${plan}/${id}/\` dans ce message), régler les conflits, committer, puis relancer \`node ${cheminScript()} ${plan} --appliquer --collecter ${id}\` — débloque ${id}`,
          `Relancer ${id} en série sur \`main\` : \`node ${cheminScript()} ${plan} --appliquer --relancer-en-serie ${id}\` — sa copie et la branche ${o.branche} restent en place (à supprimer à la main) — débloque ${id}`,
        ],
        graines: [id],
      };
    }
    case 'session-hors-vague':
      return {
        question: `Des sessions ne sont dans aucune vague de l'Ordonnancement (${nomsIds}) : que fait-on ?`,
        options: [
          `Ajouter ${nomsIds} à une vague de l'Ordonnancement de l'index, puis relancer — débloque ${nomsIds}`,
          `Sortir ${nomsIds} du plan — débloque la fin du plan`,
        ],
        graines: [],
      };
    default:
      return null;
  }
}

/** Sessions encore lançables sans que l'utilisateur tranche : non faites, sans échec, dont AUCUNE
 * dépendance — directe ou transitive — n'est une session bloquée (`graines`), en échec, ou une
 * faite à bloquants de revue non libres. `null` si l'état des sessions est inconnu. */
function resteLancable(sortie, graines) {
  if (!sortie?.sessions?.every((s) => s.etat)) return null;
  const memo = new Map();
  const bloque = (s, pile = new Set()) => {
    if (memo.has(s.session)) return memo.get(s.session);
    if (pile.has(s.session)) return true;
    const pile2 = new Set([...pile, s.session]);
    let r = graines.includes(s.session) || s.etat === 'echec';
    if (!r) {
      r = idsDeDependance(s).some((d) => {
        const dep = sessionDe(sortie, d);
        if (!dep) return true;
        if (graines.includes(d)) return true;
        if (dep.etat === 'faite') return dep.revue?.bloquant > 0 && dep.revue.dependances !== 'libres';
        return bloque(dep, pile2);
      });
    }
    memo.set(s.session, r);
    return r;
  };
  return sortie.sessions.filter((s) => s.etat === 'a-lancer' && !bloque(s)).map((s) => s.session);
}

/** `❓ P<n>/S<k> — …` : la question au format imposé, options comprises. Source ou action inconnue :
 * option unique « mettre à jour le workflow » (le moteur la rédige lui-même, la skill n'a plus à la
 * décrire). */
function redigerQuestion(action, sortie) {
  const o = action.options ?? {};
  let def = definirQuestion(action, sortie);
  let inconnue = false;
  if (!def) {
    inconnue = true;
    def = {
      question: `Le moteur rend une source de question inconnue (${o.source ?? action.action}) : que fait-on ?`,
      options: ['Mettre à jour le workflow (`/maj-workflow`), puis relancer — débloque le plan'],
      graines: [],
    };
  }
  const id = o.session ?? (o.sessions ?? [])[0] ?? null;
  const issues = o.session && !inconnue ? lireIssues(o.session) : { lignes: [], recommandation: null };
  // Listes FIXES de la skill (arbre-sale, revue-incomplete, dependance-revue) : jamais remplacées par
  // un rapport d'échec qui n'a pas ces options en vue. Le reste : `## Issues` du rapport si elle existe.
  const attente = o.source === 'attente-reponse'; // options écrites par la session elle-même, dans son `.question.md`
  const fixes = attente || ['arbre-sale', 'revue-incomplete', 'dependance-revue', 'fusion-conflit'].includes(o.source);
  const delIssues = !fixes && issues.lignes.length > 0;
  const options = delIssues
    ? issues.lignes
    : def.dejaNumerotees ? def.options : def.options.map((opt, i) => `${i + 1}. ${opt}`);

  const sessionEnTete = id ? `${plan}/${id}` : plan;
  const echecChemin = o.session && !attente && existsSync(join(RACINE, 'plans', plan, `${o.session}.echec.md`))
    ? `plans/${plan}/${o.session}.echec.md`
    : null;
  const rapport = def.rapport ?? echecChemin ?? '—';

  let reste;
  if (o.session && !SOURCES_PLAN.includes(o.source) || def.attente) {
    const liste = resteLancable(sortie, def.graines);
    reste = liste === null ? "inconnu (l'état des sessions n'a pas pu être lu)" : liste.length > 0 ? liste.join(', ') : 'rien';
  } else {
    reste = 'rien';
  }

  const out = [];
  out.push(`❓ ${sessionEnTete} — ${def.question}`);
  out.push(`   Pourquoi je m'arrête ici : ${action.motif}`);
  for (const l of def.contexte ?? []) out.push(`     ${l.trim()}`);
  if (echecChemin) {
    const blocage = valeurDeCle(readFileSync(join(RACINE, echecChemin), 'utf8').replace(/\r\n/g, '\n'), 'Blocage');
    if (blocage && !action.motif.includes(blocage)) out.push(`     Blocage noté dans le rapport : ${une(blocage)}`);
  }
  out.push('');
  for (const l of options) out.push(`   ${l}`);
  // Pas de `## Issues` : options de repli du moteur — dit une fois, jamais présentées comme celles
  // d'une enquête (la skill demandait de le dire quand la section manque).
  if (echecChemin && !delIssues && !fixes && !inconnue) {
    out.push("   (le rapport n'a pas de section `## Issues` : options de repli du moteur)");
  }
  out.push('');
  if (attente) out.push(`   Réponds par le numéro d'une option ou en une phrase : ta réponse est écrite dans ${o.chemin}, puis transmise à ${id}, qui reprend avec tout ce qu'elle avait lu.`);
  if (delIssues && issues.recommandation) {
    out.push(`   Ma recommandation : ${issues.recommandation.replace(/^(?:ma\s+)?recommandation\s*:\s*/i, '')}`);
  }
  out.push(`   Rapport : ${rapport} · reste lançable sans décider : ${reste}`);
  if (inconnue) out.push("   Une action ou une source inconnue du moteur est un incident du workflow (§9b, nature `orchestration`).");
  return out.join('\n');
}

// ── Rapport final (`fini`) : tiré du disque ──────────────────────────────────────────────────────────
function incidentsDuPlan() {
  const dossier = join(RACINE, 'docs', 'workflow', 'incidents');
  if (!existsSync(dossier)) return [];
  const motif = new RegExp(`\\bPlan\\s*:\\s*${plan}\\b`);
  return readdirSync(dossier)
    .filter((f) => f.endsWith('.md'))
    .filter((f) => motif.test(readFileSync(join(dossier, f), 'utf8').split('\n').slice(0, 15).join('\n')))
    .sort()
    .map((f) => `docs/workflow/incidents/${f}`);
}

/** Les `N1 S<k> : à faire — <écran>` consignés dans le bilan de session d'un `S<k>.md`. */
function n1ALfaire(id) {
  const chemin = join(RACINE, 'plans', plan, `${id}.md`);
  if (!existsSync(chemin)) return [];
  const texte = readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n');
  const debut = texte.search(/^##\s+Bilan de session/m);
  if (debut < 0) return [];
  const trouves = [];
  for (const l of texte.slice(debut).split('\n')) {
    const m = /^\W*N1(?:\s+S\d+)?\s*:\s*à faire\s*[—-]\s*(.+?)\s*$/i.exec(l);
    if (m && !m[1].startsWith('<')) trouves.push(`N1 ${id} : à faire — ${m[1]}`);
  }
  return trouves;
}

function texteFini(action, sortie) {
  const out = [];
  out.push(`Plan ${sortie.plan} — rapport final (${sortie.sessions.length} session(s))`);
  const n1 = [];
  for (const s of sortie.sessions) {
    const statut = s.etat === 'faite' ? 'PASS' : s.etat === 'echec' ? 'FAIL' : 'non faite (plan clos)';
    const chemin = `plans/${sortie.plan}/${s.session}.echec.md`;
    const textes = versionsCommitees(chemin);
    if (existsSync(join(RACINE, chemin))) textes.push(readFileSync(join(RACINE, chemin), 'utf8').replace(/\r\n/g, '\n'));
    const t = maxTentatives(textes);
    const reprises = [
      t.reprise > 0 ? `${t.reprise} reprise(s)` : null,
      t.enquete > 0 ? `${t.enquete} enquête(s)` : null,
    ].filter(Boolean);
    let revue;
    const fichierRevue = `plans/${sortie.plan}/${s.session}.revue.md`;
    if (s.revue) {
      if (s.revue.bloquant === null) revue = 'revue illisible';
      else if (s.revue.bloquant > 0) {
        revue = `revue : ${s.revue.bloquant} bloquant(s)${existsSync(join(RACINE, fichierRevue)) ? ` → ${fichierRevue}` : ' (revue rangée au tri de clôture)'}`;
      } else revue = 'revue : 0 bloquant';
    } else if (!sortie.workflow) revue = 'revue : — (plan antérieur à la revue)';
    else if (!(s.fichiersSensibles?.length > 0) && (s.effort === 'low' || !s.zone || s.zone.replace(/`/g, '').trim().toLowerCase() === 'aucune')) revue = 'revue : sautée (low ou zone aucune)';
    else revue = 'revue : absente';
    out.push(`   ${s.session} · ${statut} · ${s.titre}${reprises.length ? ` · ${reprises.join(' + ')}` : ''} · ${revue}`);
    n1.push(...n1ALfaire(s.session));
  }
  const incidents = incidentsDuPlan();
  out.push(`   Incidents du plan : ${incidents.length > 0 ? incidents.join(', ') : 'aucun'}`);
  if (n1.length > 0) for (const l of n1) out.push(`   ${l}`);
  else out.push('   N1 : rien à faire');
  out.push('   Tokens : à compléter par l\'orchestrateur (une ligne `subagent_tokens` par session — absents du disque).');
  // Copie de plan (P22/S5/T8) : fusionnée dans `main` — elle se retire depuis le dossier principal (sonde M7b).
  if (sortie.copieDePlan) {
    out.push(`   Copie de plan : ${sortie.plan} est fusionné dans \`main\` — ferme cette conversation. La copie \`${sortie.copieDePlan.dossier}\` et la branche ${sortie.copieDePlan.branche} (locale et distante) sont retirées au prochain passage du moteur dans le dossier principal (\`node ${cheminScript()} --retirer-copies\`, ou tout appel \`--appliquer\`).`);
  }
  return out.join('\n');
}

// ── Les autres actions : une ligne, et ce qu'elle demande ────────────────────────────────────────────
function texteSimple(action, sortie) {
  const nomPlan = sortie?.plan ?? plan;
  const l = [];
  switch (action.action) {
    case 'verifier-premisse':
      l.push(`   Vérifier l'affirmation de « Ce qu'il faudrait pour que ça passe » de ${action.chemin}.`);
      break;
    case 'reprendre':
      if (action.question) {
        l.push(`   ${action.session} s'était arrêtée sur une question et son agent est introuvable : reprise à froid sur ${action.modele}, hors budget (ni reprise ni enquête décomptée).`);
        l.push(`   Lancer l'agent avec le \`prompt\` ci-dessous : il fait lire ${action.question} et la réponse qu'il porte.`);
        l.push('   --- prompt ---');
        for (const ligne of action.prompt.split('\n')) l.push(`   ${ligne}`);
        l.push('   --- fin du prompt ---');
        break;
      }
      l.push(`   Reprise de ${action.session} sur ${action.modele}${action.option ? `, option ${action.option} de la section ## Issues` : ''}.`);
      break;
    case 'transmettre':
      l.push(`   ${action.session} attend sa réponse : l'envoyer à l'agent ${action.agent} par SendMessage, \`message\` tel quel (hors budget : ni reprise ni enquête décomptée) :`);
      for (const ligne of action.message.split('\n')) l.push(`   > ${ligne}`);
      l.push(`   Envoi en échec (agent introuvable, session fermée) : écrire \`Agent : introuvable\` dans ${action.question}, committer ce fichier, rappeler le moteur — il rend alors la reprise à froid.`);
      break;
    case 'enqueter':
      l.push(`   Enquête en lecture seule sur ${action.session} (${action.modele}).`);
      break;
    case 'relancer-interrompue':
      l.push(`   ${action.session} a été coupée par un quota : la relancer, hors budget de reprises.`);
      break;
    case 'attendre': {
      const ids = action.sessions.map((s) => s.session);
      l.push(`   ${ids.join(', ')} ${ids.length > 1 ? 'tournent' : 'tourne'} dans ${ids.length > 1 ? 'leur copie isolée' : 'sa copie isolée'} : attendre la notification de fin de ${ids.length > 1 ? 'chacune' : 'l\'agent'} — rien n'est relancé tant qu'une copie tourne.`);
      l.push(`   À chaque verdict, quel qu'il soit : \`node ${cheminScript()} ${nomPlan} --appliquer --collecter S<k>\` — le moteur fusionne la copie dans \`main\`, la retire, et coche la vague une fois toute collectée.`);
      if (action.nonInscrites?.length > 0) {
        l.push(`   ${action.nonInscrites.join(', ')} : pas encore inscrite(s) — lancée(s) avec les autres : \`node ${cheminScript()} ${nomPlan} --appliquer --lancee S<k> --agent <id>\` ; sinon elle(s) partira(ont) quand la vague sera collectée.`);
      }
      if (action.conflits?.length > 0) {
        l.push(`   ${action.conflits.join(', ')} : fusion en conflit, copie conservée — la question viendra une fois les autres collectées.`);
      }
      break;
    }
    case 'ouvrir-copie': {
      // P22/S3/T4 : le moteur ne lance jamais de session dans la copie (WORKFLOW.md §9c) — il dit où l'ouvrir.
      l.push(`   ${action.plan} s'exécute dans \`${action.dossier}\` : ouvre la conversation dans ce dossier.`);
      if (action.aRecreer) {
        l.push(`   La branche ${action.branche} existe, mais sa copie n'est pas sur ce poste : \`node ${cheminScript()} ${action.plan} --appliquer\` la recrée (branche, dossier, push, fichiers locaux), puis ouvre la conversation dans ce dossier.`);
      }
      l.push(`   Puis y lancer \`/orchestrer-plan ${action.plan}\` : le plan avance sur la branche ${action.branche}, poussée à chaque session, et se fusionne dans \`main\` à sa clôture.`);
      l.push("   Le moteur n'ouvre aucune conversation à ta place : rien ne tourne dans la copie tant que tu ne l'y as pas ouverte.");
      if (action.manquants) {
        l.push('   Reste à ta charge dans la copie : réinstaller les dépendances du projet (elles ne sont pas copiées),');
        l.push(`   et fournir les fichiers hors git absents de la copie (ou les lister dans \`.claude/copie-plan.json\`, le moteur les copie) : ${action.manquants.length > 0 ? action.manquants.join(', ') : 'aucun'}.`);
      }
      if (action.depotSource) {
        l.push('   Dépôt source : les hooks et les skills du workflow viennent du dossier principal (plugin chargé par un chemin absolu, `.claude/settings.local.json`) — un changement de `plugin/` dans la copie n\'agit pas sur sa propre conversation ; N0, lui, teste le `plugin/` de la copie.');
      }
      break;
    }
    case 'relire':
      l.push(`   Relecture de ${action.sessions.map((s) => `${s.session} (effort ${s.effort}${s.reprise ? ', reprise' : ''})`).join(', ')}.`);
      for (const s of action.sessions.filter((x) => x.sensibles?.length > 0)) {
        l.push(`   ${s.session} touche des chemins sensibles : ${s.sensibles.join(', ')} — à relire même si la session est \`low\` ou si le diff est du Markdown ; le relecteur ne saute pas leur diff.`);
      }
      break;
    case 'valider-n0':
      l.push(`   La preuve N0 de ${action.session} manque ou est invalide : ${action.motif}.`);
      break;
    case 'pousser':
      l.push('   Des commits locaux ne sont pas poussés : `git pull --rebase`, puis `git push`.');
      break;
    case 'cloturer':
      if (action.avancerMain) {
        // P22/S5/T8 : `Clos :` posé dans la copie, `main` pas encore avancée (push refusé ou interrompu).
        l.push(`   ${nomPlan} est clos dans sa copie, mais \`main\` ne contient pas encore la branche ${brancheDuPlan(nomPlan)} : \`node ${cheminScript()} ${nomPlan} --appliquer\` reprend la fusion de \`main\`, le N0 sur le résultat et le push vers \`main\`.`);
        break;
      }
      l.push('   Toutes les sessions sont faites : dérouler la clôture du plan (`fin-de-tache/references/fin-de-plan.md`).');
      if (action.reste) {
        const r = action.reste;
        l.push('   Le moteur a fait les points 1, 2 et 3 (rien de non commité côté revues et incidents, marqueurs nettoyés). Reste, à toi :');
        l.push(r.revues.length > 0 || r.bloquants.length > 0
          ? `   - point 4 : verser dans TASKS.md puis supprimer, dans le même commit, ${r.revues.length > 0 ? r.revues.join(', ') : 'aucune revue'} ; \`[x]!\` à repasser à \`[x]\` : ${r.bloquants.length > 0 ? r.bloquants.join(', ') : 'aucun'}`
          : '   - point 4 : aucune revue à trier, aucun `[x]!`');
        l.push('   - point 6 : ranger le contexte (`ROADMAP.md` : items livrés cochés, `TASKS.md`, `STATUS.md`, points N2 dans `VALIDATION.md`)');
        if (r.sales.length > 0) l.push(`   - fichiers encore non commités (à rattacher à leur session, jamais balayés dans un commit fourre-tout) : ${r.sales.join(', ')}`);
        if (r.enVol?.length > 0) l.push(`   - vague parallèle non collectée : ${r.enVol.join(', ')} encore inscrite(s) dans ${FICHIER_VAGUE_REL} — la clôture est refusée tant qu'il en reste : collecter chacune (\`node ${cheminScript()} ${nomPlan} --appliquer --collecter S<k>\`)`);
        if (r.copies?.length > 0) l.push(`   - copies à retirer : ${r.copies.map((c) => `${c.chemin} (${c.motif})`).join(', ')} — la clôture est refusée tant qu'il en reste : \`node ${cheminScript()} --retirer-copies\``);
        // P22/S5/T8 : le suivi commun, reporté tant qu'une copie de plan existe, s'écrit à la clôture — et seulement là.
        if (action.suiviCommunMaintenant) {
          l.push(`   - suivi commun : c'est ici, et ici seulement, qu'il s'écrit (${action.suiviCommunMaintenant}) — \`STATUS.md\`, \`VALIDATION.md\`, \`ROADMAP.md\`, lignes de \`TASKS.md\` du plan purgées ; dans le dépôt source, version et \`CHANGELOG.md\` si le plan publie`);
        }
        if (action.copieDePlan) {
          l.push(`   Puis rappeler :\`${action.rappel}\` — le moteur pose \`Clos : <date>\` (point 5), fusionne de nouveau \`main\` si elle a avancé (N0 sur le résultat), pousse le même commit vers \`main\` et vers ${action.copieDePlan.branche} (point 7) et rend le rapport final.`);
        } else {
          l.push(`   Puis rappeler :\`${action.rappel}\` — le moteur pose \`Clos : <date>\` (point 5), pousse (point 7) et rend le rapport final.`);
        }
      }
      break;
    case 'validation-humaine': {
      const v = sortie?.vagues.find((x) => x.numero === action.vague);
      const noms = (v?.sessions ?? []).map((id) => {
        const s = sessionDe(sortie, id);
        return s ? `${id} (${s.titre})` : id;
      });
      l.push(`   La vague ${action.vague} (${noms.join(', ') || '—'}) attend ton jugement : aucune mesure ne le remplace.`);
      l.push(`   Au « oui » : ajouter \`· validée\` au libellé de la vague ${action.vague} dans plans/${nomPlan}/index.md, committer, pousser, puis relancer.`);
      break;
    }
    default:
      break;
  }
  return l;
}

/** Le champ `texte` d'une action : première ligne inchangée, puis le texte final à relayer.
 * `sortie` : l'état assemblé (`null` seulement avant la lecture de l'état : historique partiel). */
function redigerTexte(action, sortie, prose) {
  const out = [premiereLigne(action)];
  switch (action.action) {
    case 'lancer':
      out.push(texteLancer(action, sortie, prose));
      break;
    case 'question':
      out.push(redigerQuestion(action, sortie));
      break;
    case 'fini':
      out.push(texteFini(action, sortie));
      break;
    default:
      out.push(...texteSimple(action, sortie));
  }
  if (action.avertissement) out.push(`Avertissement : ${action.avertissement}`);
  return out.join('\n');
}

const MARQUE_DONNEES = '— données de l\'action pour le moteur, à ne pas relayer —';

/** Sortie sans `--json` : le `texte`, puis (si l'action en porte) ses champs et ses appels d'agent —
 * ce que la skill d'orchestration lit encore tant que S12 ne l'a pas réduite à « relaie `texte` ». */
function formaterTexte(action) {
  // Les prompts d'une vague parallèle : en clair plus bas (`lignesAppelAgent`), pas recopiés dans la ligne JSON.
  const sansPrompt = (valeur) => (Array.isArray(valeur) ? valeur.map((v) => (v && typeof v === 'object' && 'prompt' in v ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'prompt')) : v)) : valeur);
  const champs = Object.entries(action)
    .filter(([cle]) => cle !== 'action' && cle !== 'texte' && cle !== 'prompt') // `prompt` : déjà en entier dans le texte
    .map(([cle, valeur]) => `${cle}: ${typeof valeur === 'object' ? JSON.stringify(sansPrompt(valeur)) : valeur}`);
  const donnees = [...champs, ...lignesAppelAgent(action)];
  return [action.texte ?? premiereLigne(action), ...(donnees.length > 0 ? ['', MARQUE_DONNEES, ...donnees] : [])].join('\n');
}

/** Une ligne lisible par appel d'agent prêt à recopier (D2) — `S1 → subagent_type: general-purpose ·
 * model: sonnet · effort: low` — pour la sortie sans `--json` de `lancer`, `reprendre`, `enqueter`. */
function lignesAppelAgent(action) {
  const ligne = (session, agent) => `${session} → subagent_type: ${agent.subagent_type} · model: ${agent.model} · effort: ${agent.effort}${agent.isolation ? ` · isolation: ${agent.isolation}` : ''}`;
  if (action.action === 'lancer') {
    const lignes = action.sessions.filter((s) => s.agent).map((s) => ligne(s.session, s.agent));
    // Vague parallèle : le prompt de chaque appel, tel quel, et le rappel d'inscription (P21/S7/T15).
    for (const s of action.sessions.filter((x) => x.prompt)) {
      lignes.push(`--- prompt ${s.session} ---`, ...s.prompt.split('\n'), `--- fin du prompt ${s.session} ---`);
    }
    if (action.parallele === true) {
      lignes.push(`après chaque appel : node ${cheminScript()} ${plan} --appliquer --lancee S<k> --agent <id>`);
    }
    return lignes;
  }
  if (
    (action.action === 'reprendre' || action.action === 'enqueter' || action.action === 'relancer-interrompue') &&
    action.agent
  ) {
    return [ligne(action.session, action.agent)];
  }
  return [];
}

// ── Assemblage ─────────────────────────────────────────────────────────────────────────────────────
const dossierPlan = join(RACINE, 'plans', plan);
const INDEX_REL = `plans/${plan}/index.md`;

/** Somme, sur tous les `plans/P<n>/S<k>.echec.md` ayant existé dans l'historique ou présents dans
 * l'arbre de travail, du maximum d'`enquete` de chacun (T4, P19/S3). */
function enquetesDuPlan(index) {
  const prefixe = `plans/${plan}/`;
  const motif = new RegExp(`^${prefixe}S\\d+\\.echec\\.md$`);
  const chemins = new Set(
    (git('log', '--format=', '--name-only', '--', prefixe) || '').split('\n').map((l) => l.trim()).filter((l) => motif.test(l)),
  );
  for (const s of index.sessions) {
    if (existsSync(join(dossierPlan, `${s.session}.echec.md`))) chemins.add(`${prefixe}${s.session}.echec.md`);
  }
  let total = 0;
  for (const chemin of chemins) {
    const textes = versionsCommitees(chemin);
    if (existsSync(join(RACINE, chemin))) textes.push(readFileSync(join(RACINE, chemin), 'utf8').replace(/\r\n/g, '\n'));
    total += maxTentatives(textes).enquete;
  }
  return total;
}

/** `{ erreur }` (index illisible) | `{ partiel }` (la `question` d'historique partiel) | `{ sortie, index }` :
 * l'état du plan, lu sur le disque et dans git. Une fois en lecture seule ; sous `--appliquer`, après
 * chaque geste (le moteur se rappelle lui-même). */
function assembler() {
  const index = lireIndex(dossierPlan);
  if (index.erreur) return { erreur: index.erreur };

  // Historique partiel (T3, P19/S3) : avant toute lecture de l'historique. Un clone `--depth` a perdu
  // les commits de tâche plus anciens — lu comme complet, il ferait relancer une session déjà faite.
  const partiel = verifierHistoriqueComplet();
  if (partiel) return { partiel };

  // Vague parallèle en vol (P21/S7/T16) : le fichier non suivi des sessions inscrites. Illisible → erreur nommée,
  // jamais un fichier deviné vide (des sessions qui tournent seraient relancées dans une seconde copie).
  const fichierVague = lireVagueEnCours();
  if (fichierVague?.erreur) return { erreur: fichierVague.erreur };
  const vagueEnCours = vagueDuPlan(fichierVague);
  // Registre des plans commencés (P22/S3/T4) : illisible → erreur nommée, jamais deviné vide (la question du second
  // plan serait posée à tort, ou pas posée).
  const registre = lirePlansEnCours();
  if (registre.erreur) return { erreur: registre.erreur };

  const refs = refsCommitees();
  for (const s of index.sessions) {
    const cheminEchec = join(dossierPlan, `${s.session}.echec.md`);
    const cheminRevue = join(dossierPlan, `${s.session}.revue.md`);

    const taches = parseTaches(s.taches).map((n) => `${plan}/${s.session}/T${n}`);
    const toutesCommitees = taches.length > 0 && taches.every((ref) => refs.has(ref));

    // `en-attente` (P20/S6) avant `echec` et avant « toutes les tâches commitées » : le WIP commité avant
    // la question porte un repère `Plan:` de tâche sans que la session ait fini ; un `.echec.md` plus
    // ancien (reprise arrêtée sur un choix) ne prime pas non plus. Une session cochée l'emporte.
    // `en-cours` (P21/S7) juste après la coche : la session travaille dans sa copie, ses commits et ses
    // rapports sont sur sa branche, invisibles ici jusqu'à la collecte.
    const cheminQuestion = join(dossierPlan, `${s.session}.question.md`);
    const inscription = vagueEnCours?.sessions[s.session];
    if (inscription) s.inscription = { agent: inscription.agent ?? null, branche: inscription.branche ?? null, conflit: inscription.conflit ?? null };
    if (s.coche && !(existsSync(cheminEchec) && echecApresCoche(`plans/${plan}/${s.session}.echec.md`, s.session))) {
      s.etat = 'faite';
    } else if (s.coche) {
      s.etat = 'echec';
    } else if (inscription) {
      s.etat = 'en-cours';
    } else if (existsSync(cheminQuestion) && !questionConsommee(`plans/${plan}/${s.session}.question.md`, s.session)) {
      s.etat = 'en-attente';
    } else if (existsSync(cheminEchec)) {
      s.etat = 'echec';
    } else if (toutesCommitees) {
      s.etat = 'faite';
    } else {
      s.etat = 'a-lancer';
    }

    s.preuve = index.preuveN0 && s.etat === 'faite' ? verifierPreuve(RACINE, `${plan}/${s.session}`) : null;
    s.echec = s.etat === 'echec' ? lireEchec(cheminEchec, `plans/${plan}/${s.session}.echec.md`) : null;
    s.question = s.etat === 'en-attente' ? lireQuestion(cheminQuestion, `plans/${plan}/${s.session}.question.md`) : null;
    // Une revue toujours présente se lit normalement ; une revue **ajoutée par un commit** puis
    // supprimée depuis (tri de clôture) compte comme faite mais sans `Bloquant :` à relire — le
    // fichier n'existe plus (T6, P10/S2).
    if (existsSync(cheminRevue)) {
      s.revue = lireRevue(cheminRevue);
    } else if (ajouteParUnCommit(`plans/${plan}/${s.session}.revue.md`)) {
      const derniere = git('log', '-1', '--diff-filter=AM', '--format=%H', '--', `plans/${plan}/${s.session}.revue.md`);
      const texte = derniere ? git('show', `${derniere}:plans/${plan}/${s.session}.revue.md`) : null;
      s.revue = texte ? lireRevue(cheminRevue, texte) : null;
    } else {
      s.revue = null;
    }
    // Relecture selon le risque (P20/S8/T12) : chemins sensibles touchés, et `n0.json` hors zone — contrôle du
    // moteur sur TOUS les commits de la session. Le bloquant est compté ici (en mémoire) tant que la `.revue.md`
    // ne porte pas sa ligne `Bloquant moteur :` ; le geste `bloquant-moteur` l'y écrit.
    const fichiers = s.etat === 'faite' ? fichiersDeSession(s.session) : [];
    s.fichiersSensibles = toucheSensible(fichiers);
    s.n0HorsZone = n0HorsZone(s.zone, fichiers);
    if (s.n0HorsZone && s.revue && s.revue.couverture === 'complète' && s.revue.bloquant !== null && existsSync(cheminRevue)) {
      s.revue.moteurAEcrire = !readFileSync(cheminRevue, 'utf8').includes(MOTIF_BLOQUANT_MOTEUR);
      if (s.revue.moteurAEcrire) s.revue.bloquant += 1;
    }
  }

  // Racine introuvable (worktree lié d'un dépôt à `.git` déplacé) : le moteur ne conclut rien, il pose
  // une question (plugin/hooks/lib.mjs `racineIntrouvable`, même refus par défaut côté hook).
  const racineActuelle = racineDepot();
  const sortie = {
    plan,
    workflow: index.workflow,
    clos: index.clos,
    preuveN0: index.preuveN0,
    remediationOpus: index.remediationOpus,
    enquetesPlan: enquetesDuPlan(index),
    depot: {
      racineIntrouvable: racineActuelle === null,
      amont: etatAmont(),
      rebase: rebaseEnCours(),
      arbreSale: arbreTrackedSale(),
    },
    vagues: index.vagues,
    sessions: index.sessions,
    // Champs posés pour un plan `Parallèle : oui` seulement : l'état d'un plan sans la ligne reste celui d'avant.
    ...(index.parallele ? { parallele: true } : {}),
    ...(vagueEnCours ? { vagueEnCours } : {}),
    // Copie de CE plan (P22/S5/T8) : sa branche, son dossier, et si `origin/main` (référence locale, sans fetch en
    // lecture) la contient déjà — la clôture n'est finie qu'alors. Champ absent hors d'une copie : état d'avant.
    ...(estCopieDuPlan()
      ? { copieDePlan: { branche: brancheDuPlan(plan), dossier: affiche(RACINE), mainContient: estContenu('HEAD', REF_MAIN_DISTANTE) } }
      : {}),
  };
  return { sortie, index };
}

/** L'avertissement de version, puis le `texte` final — rédigé en dernier : il porte aussi l'avertissement.
 * `sortie` `null` : historique partiel, aucun état lu. */
function completerAction(action, sortie) {
  if (!sortie) {
    action.texte = redigerTexte(action, null, { vagues: new Map() });
    return action;
  }
  const avertissement = avertissementVersion(sortie);
  if (avertissement) {
    // Ne pas écraser un avertissement déjà posé (modèle inconnu, D2) : les deux comptent.
    action.avertissement = action.avertissement ? `${action.avertissement} · ${avertissement}` : avertissement;
  }
  action.texte = redigerTexte(action, sortie, lireProse(readFileSync(join(dossierPlan, 'index.md'), 'utf8')));
  return action;
}

/** Marque d'une ligne de geste appliqué : aucune autre ligne de la sortie n'en commence — `noter.mjs` lit la
 * première ligne de la DERNIÈRE action, après ces lignes. */
const MARQUE_APPLIQUE = 'appliqué — ';

function ecrireSortie(action, appliques) {
  if (json) {
    process.stdout.write(JSON.stringify(appliquer ? { ...action, appliques } : action, null, 2) + '\n');
    return;
  }
  const lignes = appliquer ? appliques.map((a) => `${MARQUE_APPLIQUE}${a.replace(/\s+/g, ' ')}`) : [];
  process.stdout.write([...lignes, formaterTexte(action)].join('\n') + '\n');
}

// ── `--appliquer` : les gestes mécaniques (P20/S7/T11) ────────────────────────────────────────────────
// Un geste = une écriture + UN commit (staging explicite des seuls fichiers touchés, dernière ligne
// `Plan:`, jamais `--no-verify` : les hooks du dépôt s'appliquent au moteur comme à tout le monde).

/** Un geste qui n'a pas pu s'écrire (commit refusé par un hook, identité absente, push rejeté…) : le moteur
 * s'arrête sur une `question` plutôt que de laisser croire que le plan avance. */
class EchecEcriture extends Error {
  constructor(geste, detail) {
    super(`${geste} : ${detail}`);
    this.geste = geste;
    this.detail = detail;
  }
}

const DELAI_GIT_MS = 60000;
const DELAI_RESEAU_MS = 180000;
const DELAI_N0_MS = 30 * 60 * 1000;

/** git qui ÉCRIT : le moindre échec lève `EchecEcriture` avec le texte de git (jamais un `null` à deviner). */
function gitStrict(a, delai = DELAI_GIT_MS) {
  try {
    return execFileSync('git', a, {
      cwd: RACINE,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: delai,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
  } catch (e) {
    // Le texte de git seulement (jamais `e.message` : il recopie la ligne de commande, message de commit compris).
    const brut = e.killed ? `délai de ${delai / 1000} s dépassé` : `${e.stderr ?? ''} ${e.stdout ?? ''}`;
    throw new EchecEcriture(`git ${a[0]}`, brut.replace(/\s+/g, ' ').trim().slice(0, 300) || `code de sortie ${e.status ?? '?'}`);
  }
}

/** Committe EXACTEMENT `chemins` (relatifs à la racine) : `git commit -- <chemins>` ne prend jamais ce
 * qu'un autre outil a déjà mis dans l'index. Un chemin absent du disque est une suppression (`git rm
 * --cached`, sans effet s'il est déjà retiré de l'index). Rend le hash court, ou `null` si rien n'a changé. */
function committer(chemins, sujet, repere) {
  for (const c of chemins) {
    if (existsSync(join(RACINE, c))) gitStrict(['add', '-A', '--', c]);
    else gitStrict(['rm', '-q', '--cached', '--ignore-unmatch', '--', c]);
  }
  // `git diff --cached --quiet` : code 0 = rien à committer (gitBrut rend alors une chaîne), 1 = des changements (null).
  if (gitBrut('diff', '--cached', '--quiet', '--', ...chemins) !== null) return null;
  gitStrict(['commit', '-q', '-m', `${sujet}\n\nPlan: ${repere}`, '--', ...chemins]);
  return gitStrict(['rev-parse', '--short', 'HEAD']);
}

function supprimerEtCommitter(relatif, sujet, repere) {
  gitStrict(['rm', '-q', '--', relatif]);
  return committer([relatif], sujet, repere);
}

const aujourdhui = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Réécrit `index.md` (fins de ligne d'origine conservées) ; `false` si le transformateur n'a rien changé. */
function modifierIndex(transformer) {
  const chemin = join(dossierPlan, 'index.md');
  const brut = readFileSync(chemin, 'utf8');
  const crlf = brut.includes('\r\n');
  const texte = brut.replace(/\r\n/g, '\n');
  const nouveau = transformer(texte);
  if (nouveau === texte) return false;
  writeFileSync(chemin, crlf ? nouveau.replace(/\n/g, '\r\n') : nouveau);
  return true;
}

/** Applique `f` à la cellule « Statut » (9e colonne) de la ligne de table de `id`. */
function surStatutDeSession(texte, id, f) {
  return texte.split('\n').map((ligne) => {
    if (!ligne.trim().startsWith('|')) return ligne;
    const parts = ligne.split('|'); // '' + cellules + ''
    if (parts.length < 11) return ligne;
    const m = /\bS(\d+)\b/.exec(parts[1]);
    if (!m || `S${m[1]}` !== id) return ligne;
    parts[9] = ` ${f(parts[9].trim())} `;
    return parts.join('|');
  }).join('\n');
}

/** Pose ou remplace une ligne d'en-tête (`Remédiation Opus :`, `Clos :`) : sous la dernière ligne d'en-tête
 * existante (`Workflow :`, `Preuve N0 :`…), sinon avant la première section `##`. */
function poserLigneEnTete(texte, motif, ligne) {
  const lignes = texte.split('\n');
  const i = lignes.findIndex((l) => motif.test(l.trim()));
  if (i >= 0) {
    lignes[i] = ligne;
    return lignes.join('\n');
  }
  let dernier = -1;
  lignes.forEach((l, k) => { if (/^(Workflow|Preuve N0|Rem[ée]diation Opus|Clos)\s*:/.test(l.trim())) dernier = k; });
  if (dernier >= 0) lignes.splice(dernier + 1, 0, ligne);
  else {
    const titre = lignes.findIndex((l) => /^##\s/.test(l));
    if (titre >= 0) lignes.splice(titre, 0, ligne, '');
    else lignes.push(ligne);
  }
  return lignes.join('\n');
}

const MOTIF_OPUS = /^Rem[ée]diation\s+Opus\s*:/i;
const MOTIF_CLOS = /^Clos\s*:/;

// ── Prélude : reprendre les écritures laissées par un appel interrompu ──────────────────────────────────
const MOTIF_REVUE = new RegExp(`^plans/${plan}/(S\\d+)\\.revue\\.md$`);
const MOTIF_ECRITURES_PLAN = new RegExp(`^plans/${plan}/(index\\.md|S\\d+\\.(echec|question)\\.md|S\\d+\\.n0\\.json)$`);

/** Une preuve N0 en échec laissée sur le disque n'est jamais committée par la reprise (le geste `valider-n0`
 * ne committe qu'une preuve verte, la reprise ne doit pas faire autrement). */
function preuveEnEchec(relatif) {
  try {
    return JSON.parse(readFileSync(join(RACINE, relatif), 'utf8')).resultat !== 'PASS';
  } catch {
    return true;
  }
}

function reprendreEcrituresEnAttente(decrire) {
  const sales = fichiersSales([`plans/${plan}/`]);
  if (sales === null) throw new EchecEcriture('git status', 'arbre invérifiable');
  // Les revues d'abord, chacune avec son message : c'est ce qu'écrit `relire` (le relecteur ne committe plus la sienne).
  const autres = [];
  for (const f of sales.sort()) {
    const m = MOTIF_REVUE.exec(f);
    if (!m) {
      if (MOTIF_ECRITURES_PLAN.test(f) && existsSyncOuSuivi(f) && !(f.endsWith('.n0.json') && existsSync(join(RACINE, f)) && preuveEnEchec(f))) autres.push(f);
      continue;
    }
    if (!existsSync(join(RACINE, f))) continue; // suppression non commitée : le tri de clôture est à l'orchestrateur
    const revue = lireRevue(join(RACINE, f));
    if (revue.bloquant === null) { autres.push(f); continue; } // illisible : reprise générique, jamais un « 0 bloquant » deviné
    const hash = committer([f], `revue(${plan}): ${m[1]} relue, ${revue.bloquant} bloquant(s)`, `${plan}/${m[1]}`);
    if (hash) decrire(`revue de ${m[1]} committée (${hash}) : revue(${plan}): ${m[1]} relue, ${revue.bloquant} bloquant(s)`);
  }
  if (autres.length > 0) {
    const hash = committer(autres, `chore(${plan}): écritures du moteur reprises après interruption`, plan);
    if (hash) decrire(`écritures en attente reprises (${hash}) : ${autres.map((f) => f.slice(`plans/${plan}/`.length)).join(', ')}`);
  }
}

/** Fichier présent sur le disque, ou dans le dernier commit : une suppression non commitée compte, qu'elle soit
 * déjà dans l'index (`git rm` interrompu avant le commit) ou seulement sur le disque. */
const existsSyncOuSuivi = (relatif) => existsSync(join(RACINE, relatif)) || git('cat-file', '-e', `HEAD:${relatif}`) !== null;

// ── Gestes déduits de l'état (idempotents : une interruption se répare au tour suivant) ─────────────────
/** Le premier geste mécanique que l'état appelle : `{ cle, faire }` ou `null`. `faire` écrit, committe, et
 * rend la phrase du journal. Une seule écriture par geste, jamais deux commits dans un geste. */
function gesteEtat(sortie) {
  // 1. Un rapport ou une question dont la session a repris le travail depuis : supprimé par un commit.
  for (const s of sortie.sessions) {
    const id = s.session;
    const relQuestion = `plans/${plan}/${id}.question.md`;
    if (existsSync(join(RACINE, relQuestion)) && questionConsommee(relQuestion, id)) {
      return {
        cle: `question:${id}`,
        faire: () => {
          const hash = supprimerEtCommitter(relQuestion, `chore(${plan}): ${id} question consommée, fichier supprimé`, `${plan}/${id}`);
          return `${id} : question consommée, ${relQuestion} supprimé (${hash})`;
        },
      };
    }
    const relEchec = `plans/${plan}/${id}.echec.md`;
    // Même règle que la question : propre, committé, et un commit de TÂCHE depuis. Jamais pendant une attente
    // de réponse (le WIP commité avant la question porte aussi un repère de tâche).
    if (s.etat !== 'en-attente' && existsSync(join(RACINE, relEchec)) && questionConsommee(relEchec, id)) {
      return {
        cle: `echec:${id}`,
        faire: () => {
          const hash = supprimerEtCommitter(relEchec, `chore(${plan}): ${id} reprise réussie, rapport d'échec supprimé`, `${plan}/${id}`);
          return `${id} : reprise réussie, ${relEchec} supprimé (${hash})`;
        },
      };
    }
    // Une session COCHÉE dont le rapport d'échec est resté (acceptée par l'utilisateur malgré l'échec, ou reprise
    // à la main) : la coche vient après l'échec, le rapport est obsolète — et un `.echec.md` encore présent fait
    // refuser la clôture (`fin-de-plan.md`, point 1). Propre et committé seulement : un rapport en cours
    // d'écriture n'est jamais supprimé. L'historique garde le rapport, et les compteurs de budget avec lui.
    if (s.coche && s.etat === 'faite' && existsSync(join(RACINE, relEchec)) && git('status', '--porcelain', '--', relEchec) === '' && git('log', '-1', '--format=%H', '--', relEchec)) {
      return {
        cle: `echec-obsolete:${id}`,
        faire: () => {
          const hash = supprimerEtCommitter(relEchec, `chore(${plan}): ${id} cochée, rapport d'échec obsolète supprimé`, `${plan}/${id}`);
          return `${id} : cochée, ${relEchec} obsolète supprimé (${hash})`;
        },
      };
    }
  }
  // 2. Cocher `[x]` : tâches commitées (état `faite`) et preuve N0 valide — jamais une preuve inconnue ou périmée.
  // Vague parallèle (P21/S7/T16) : pas tant qu'une copie de la même vague tourne — la vague se coche à la
  // collecte de sa dernière session, toutes ses lignes ensemble.
  const vagueEnVol = (id) => sortie.vagues.some((v) => v.sessions.includes(id) &&
    v.sessions.some((m) => sortie.sessions.find((x) => x.session === m)?.etat === 'en-cours'));
  for (const s of sortie.sessions) {
    if (s.etat !== 'faite' || s.coche) continue;
    if (s.preuve !== null && s.preuve.ok !== true) continue;
    if (vagueEnVol(s.session)) continue;
    return {
      cle: `cocher:${s.session}`,
      faire: () => {
        const date = aujourdhui();
        if (!modifierIndex((t) => surStatutDeSession(t, s.session, (c) => (c.includes('[ ]') ? c.replace('[ ]', `[x] ${date}`) : c)))) {
          throw new EchecEcriture('cocher', `la ligne de ${s.session} n'a pas de case « [ ] » à cocher dans ${INDEX_REL}`);
        }
        const hash = committer([INDEX_REL], `plan(${plan}): ${s.session} faite`, `${plan}/${s.session}`);
        return `${s.session} cochée [x] ${date} (${hash})`;
      },
    };
  }
  // 2b. `n0.json` modifié hors zone : la ligne `Bloquant moteur :` est écrite dans la `.revue.md` (présente,
  // complète) et le compte de `Bloquant :` l'inclut ; la suite (`[x]!`, `dependance-revue`) est celle d'un
  // bloquant de relecture.
  for (const s of sortie.sessions) {
    if (!s.revue?.moteurAEcrire) continue;
    return {
      cle: `bloquant-moteur:${s.session}`,
      faire: () => {
        const rel = `plans/${plan}/${s.session}.revue.md`;
        const abs = join(RACINE, rel);
        const brut = readFileSync(abs, 'utf8');
        const crlf = brut.includes('\r\n');
        let t = brut.replace(/\r\n/g, '\n');
        t = t.replace(/^(Bloquant\s*:\s*)(\d+)/m, (_, a, n) => `${a}${Number(n) + 1}`);
        if (/^## Bloquants[ \t]*$/m.test(t)) {
          t = t.replace(/^(## Bloquants[ \t]*\n)(\s*- aucun[ \t]*\n)?/m, `$1- ${MOTIF_BLOQUANT_MOTEUR}\n`);
        } else {
          t = `${t.replace(/\s*$/, '')}\n\n## Bloquants\n- ${MOTIF_BLOQUANT_MOTEUR}\n`;
        }
        t = t.replace(/^Dépendances\s*:.*$/m, 'Dépendances : bloquées');
        writeFileSync(abs, crlf ? t.replace(/\n/g, '\r\n') : t);
        const n = s.revue.bloquant;
        const hash = committer([rel], `revue(${plan}): ${s.session} relue, ${n} bloquant(s) (n0.json hors zone)`, `${plan}/${s.session}`);
        return `${s.session} : « ${MOTIF_BLOQUANT_MOTEUR} » ajouté à ${rel} (${n} bloquant(s)) (${hash})`;
      },
    };
  }
  // 3. `[x]` → `[x]!` : une revue PRÉSENTE à `Bloquant : n > 0` (une revue rangée au tri de clôture ne
  // rouvre rien — le versement vient de repasser la session à `[x]`).
  for (const s of sortie.sessions) {
    if (!s.coche || s.bloquantNonTrie || !(s.revue?.bloquant > 0)) continue;
    if (!existsSync(join(dossierPlan, `${s.session}.revue.md`))) continue;
    return {
      cle: `bloquant:${s.session}`,
      faire: () => {
        if (!modifierIndex((t) => surStatutDeSession(t, s.session, (c) => c.replace(/\[x\](?!!)/, '[x]!')))) {
          throw new EchecEcriture('[x]!', `la ligne de ${s.session} n'a pas de « [x] » à passer à « [x]! » dans ${INDEX_REL}`);
        }
        const hash = committer([INDEX_REL], `plan(${plan}): ${s.session} passe à [x]! (revue : ${s.revue.bloquant} bloquant(s))`, `${plan}/${s.session}`);
        return `${s.session} passée à [x]! (${s.revue.bloquant} bloquant(s)) (${hash})`;
      },
    };
  }
  return null;
}

// ── Options à effet d'écriture ─────────────────────────────────────────────────────────────────────────
function ecrireInterruption(sortie, id, agent) {
  const s = sortie.sessions.find((x) => x.session === id);
  if (!s) erreurUsage(`--interruption : ${id} absente de plans/${plan}/index.md`);
  const rel = `plans/${plan}/${id}.echec.md`;
  const abs = join(RACINE, rel);
  // `Tentatives :` recopiées du fichier s'il existait déjà, sinon à zéro : une coupure par quota n'en consomme aucune.
  const { reprise, enquete } = existsSync(abs) ? lireTentatives(readFileSync(abs, 'utf8').replace(/\r\n/g, '\n')) : { reprise: 0, enquete: 0 };
  const refs = refsCommitees();
  const enCours = parseTaches(s.taches).map((n) => `T${n}`).find((t) => !refs.has(`${plan}/${id}/${t}`)) ?? null;
  writeFileSync(abs, [
    `# ${id} — interruption du ${aujourdhui()}`,
    '',
    'Nature : interruption',
    `Tentatives : reprise=${reprise} enquete=${enquete}`,
    `Blocage : coupure par quota${enCours ? ` pendant ${enCours}` : ''}`,
    `Agent : ${une(agent)}`,
    '',
  ].join('\n'));
  const hash = committer([rel], `chore(${plan}): ${id} coupée par un quota, interruption consignée`, `${plan}/${id}`);
  return `interruption de ${id} consignée dans ${rel} (${hash ?? 'inchangé'})`;
}

// ── Vague parallèle : inscription, collecte, relance en série (P21/S7/T16) ───────────────────────────
/** Le fichier de la vague tel qu'on va l'écrire pour CE plan : celui sur le disque, ou un neuf. Un fichier
 * d'un autre plan encore en vol : refus (une seule vague parallèle en vol par dépôt). */
function vaguePourEcrire(contexte) {
  const v = lireVagueEnCours();
  if (v?.erreur) erreurUsage(`${contexte} : ${v.erreur}`);
  if (v && v.plan !== plan && (Object.keys(v.sessions).length > 0 || v.serie.length > 0)) {
    erreurUsage(`${contexte} : ${FICHIER_VAGUE_REL} porte une vague en vol du plan ${v.plan} — la collecter avant d'en lancer une autre`);
  }
  return v && v.plan === plan ? v : { plan, vague: null, sessions: {}, serie: [] };
}

const numeroDeVague = (sortie, id) => sortie.vagues.find((v) => v.sessions.includes(id))?.numero ?? null;

function inscrireLancement(sortie, id, agent) {
  const s = sortie.sessions.find((x) => x.session === id);
  if (!s) erreurUsage(`--lancee : ${id} absente de plans/${plan}/index.md`);
  if (!sortie.parallele) erreurUsage(`--lancee : le plan ${plan} n'est pas \`Parallèle : oui\` — ses sessions se lancent dans l'arbre courant, sans inscription`);
  // Copie liée (P22/S3/T5) : jamais de vague parallèle, donc jamais de `.claude/vague-en-cours.json` — un fichier
  // non suivi présent à la génération d'une preuve N0 la rend invalide (sonde P22/S2 M2.7).
  if (dansUneCopieLiee()) erreurUsage(`--lancee : ce dossier est une copie liée du dépôt (${brancheCourante() ?? 'tête détachée'}) — les sessions d'une vague y tournent une à la fois, sans inscription`);
  const v = vaguePourEcrire('--lancee');
  const branche = brancheDeLAgent(agent);
  const deja = v.sessions[id];
  if (deja && deja.agent === agent) return `${id} déjà inscrite en cours (agent ${agent}) — rien à écrire`;
  if (s.etat !== 'a-lancer') erreurUsage(`--lancee : ${id} n'est pas à lancer (état ${s.etat})`);
  const numero = numeroDeVague(sortie, id);
  if (v.vague !== null && v.vague !== numero && Object.keys(v.sessions).length > 0) {
    erreurUsage(`--lancee : ${id} est de la vague ${numero}, la vague ${v.vague} est encore en vol`);
  }
  v.vague = numero;
  v.sessions[id] = { agent, branche, heure: new Date().toISOString() };
  ecrireVagueEnCours(v);
  return `${id} inscrite en cours dans ${FICHIER_VAGUE_REL} (agent ${agent}, branche ${branche})`;
}

/** Copies de `git worktree list --porcelain` : `[{ chemin, branche, tete }]` (branche sans `refs/heads/`, `tete` :
 * le commit extrait). La première est toujours le dossier principal. */
function copiesDuDepot() {
  const copies = [];
  let courante = null;
  for (const l of (git('worktree', 'list', '--porcelain') ?? '').split('\n')) {
    if (l.startsWith('worktree ')) { courante = { chemin: l.slice('worktree '.length).trim(), branche: null, tete: null }; copies.push(courante); }
    else if (l.startsWith('branch ') && courante) courante.branche = l.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    else if (l.startsWith('HEAD ') && courante) courante.tete = l.slice('HEAD '.length).trim();
  }
  return copies;
}

// ── Retrait des copies de session (P22/S1) ───────────────────────────────────────────────────────────
// `git worktree remove` retire l'ENREGISTREMENT même quand il ne vide pas le dossier (fichiers retenus par
// Windows, chemins longs) et refuse une copie verrouillée (l'outil Agent la verrouille : « claude agent … (pid n) »,
// verrou qui survit à la session) : le moteur lisait un échec, écrivait « à retirer à la main » et ne réessayait
// jamais. Ici : l'état du disque juge, pas le code de retour de git, et chaque passage reprend les restes.

const RACINE_COPIES = join(RACINE, '.claude', 'worktrees');
const affiche = (p) => String(p).replaceAll('\\', '/');
const BRANCHES_SESSION = 'worktree-agent-*';

/** Chemin comparable : réel s'il existe (noms courts Windows, liens), sinon résolu ; casse ignorée sous Windows. */
function cheminComparable(p) {
  let r;
  try { r = realpathSync(p); } catch { r = resolve(p); }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
const memeChemin = (a, b) => cheminComparable(a) === cheminComparable(b);
const estSousCopies = (p) => cheminComparable(p).startsWith(cheminComparable(RACINE_COPIES) + sep);

/** Suppression d'un dossier, avec essais (un fichier retenu se libère parfois quelques secondes plus tard). */
const supprimerArbre = (chemin) => rmSync(chemin, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const brefErreur = (e) => `${e?.code ? `${e.code} : ` : ''}${String(e?.message ?? e)}`.replace(/\s+/g, ' ').trim().slice(0, 200);

/** Fichiers que git compterait comme du travail dans la copie : suivis modifiés ou non suivis non ignorés (les
 * fichiers ignorés, dont `node_modules`, ne comptent pas). Le journal des modèles et le cache `.claude/n0/` sont
 * écrits par le workflow lui-même, jamais du travail de la session. `null` : git n'a pas pu répondre. */
function fichiersAPerdre(chemin) {
  const fichiers = cheminsDePorcelain(gitBrut('-C', chemin, 'status', '--porcelain', '-z', '--untracked-files=all'));
  return fichiers === null ? null : fichiers.filter((f) => f !== JOURNAL_MODELES && !f.startsWith('.claude/n0/'));
}

/** Retire la copie `chemin` (dossier compris) puis supprime sa branche `branche` (fusionnée : la garder ne protège
 * rien et c'est elle qui s'accumule). `chemin` : `null` si git ne connaît plus la copie. Rien de non fusionné ne se
 * perd : une copie qui porte du travail (`fichiersAPerdre`) est conservée et ses fichiers nommés. Un dossier que git
 * ne connaît plus (reste d'un retrait partiel) est supprimé, sauf s'il contient un `.git`. Rend `{ retiree, lignes }`
 * — `retiree` : le dossier n'existe plus (l'état du disque, pas le code de retour de git). */
function retirerCopie(chemin, branche) {
  const lignes = [];
  const nom = chemin ? affiche(chemin) : null;
  const enregistree = () => chemin !== null && copiesDuDepot().some((c) => memeChemin(c.chemin, chemin));
  const existait = chemin !== null && existsSync(chemin);
  const etaitEnregistree = existait && enregistree();
  let raison = null;
  let tentee = false;
  if (etaitEnregistree) {
    const aPerdre = fichiersAPerdre(chemin);
    if (aPerdre === null || aPerdre.length > 0) {
      lignes.push(`copie ${nom} conservée : ${aPerdre === null ? "état illisible (`git status` a échoué)" : `fichiers non fusionnés (${aPerdre.join(', ')})`}`);
      return { retiree: false, lignes };
    }
    tentee = true;
    // Deux `--force` : le second passe un verrou (l'outil Agent verrouille la copie de sa session).
    // `core.longpaths` : sous Windows, un `node_modules` profond faisait échouer le retrait (« Filename too long »,
    // nova-os P21 2026-12-01, six copies restées).
    try { gitStrict(['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', '--force', chemin]); } catch (e) {
      if (!(e instanceof EchecEcriture)) throw e;
      raison = e.detail;
    }
  } else if (existait) {
    // Dossier que git ne connaît plus : un reste. Sauf s'il contient encore un `.git` (copie complète non
    // enregistrée) — rien ne dit qu'elle est sans travail : conservé, nommé, laissé à l'utilisateur.
    if (existsSync(join(chemin, '.git'))) lignes.push(`dossier ${nom} contient encore un .git (copie complète non enregistrée) — conservé : à examiner, puis à retirer à la main`);
    else tentee = true;
  }
  // Git a retiré l'enregistrement sans toujours vider le dossier : le reste est celui d'une copie propre.
  if (tentee && existsSync(chemin)) {
    try { supprimerArbre(chemin); } catch (e) { raison = brefErreur(e); }
  }
  if (chemin) gitBrut('worktree', 'prune');
  const dossierRestant = chemin !== null && existsSync(chemin);
  // EPERM/EBUSY sous Windows : un processus lancé depuis la copie (serveur de dev, `vite preview`) tient un fichier
  // ouvert ; rien ne le reprendra seul (EBM-MSPv2 P30 et P31, 2026-12-15 et 12-18 : clôture refusée deux fois).
  const tenu = /EPERM|EBUSY|Permission denied|being used|en cours d'utilisation/i.test(raison ?? '');
  if (dossierRestant && tentee) lignes.push(`dossier ${nom} non vidé (${raison ?? 'cause inconnue'}) — ${tenu ? 'un processus lancé depuis la copie le tient sans doute (serveur de dev, `vite preview`) : l\'arrêter par son identifiant, puis relancer `--retirer-copies`' : 'repris au prochain passage'}`);
  else if (existait && !dossierRestant) lignes.push(etaitEnregistree ? `copie ${nom} retirée` : `dossier résiduel ${nom} retiré`);
  // La branche suit l'enregistrement, pas le dossier.
  if (branche && !enregistree()) {
    try {
      gitStrict(['branch', '-d', branche]);
      lignes.push(`branche ${branche} supprimée`);
    } catch (e) {
      if (!(e instanceof EchecEcriture)) throw e;
      lignes.push(`branche ${branche} conservée (${e.detail})`);
    }
  }
  return { retiree: !dossierRestant, lignes };
}

/** Sommets de branche (second parent) des fusions `Fusion P<n>/S<k>` faites par `--collecter` : une copie dont la
 * tête en fait partie est celle d'une session collectée. `planCible` : seulement les fusions de ce plan. */
function sommetsCollectes(planCible = null) {
  const sommets = new Set();
  for (const l of (gitBrut('log', '--merges', '--format=%P%x09%s') ?? '').split('\n')) {
    const [parents, sujet] = l.split('\t');
    const m = /^Fusion (P\d+)\/S\d+$/.exec((sujet ?? '').trim());
    if (!m || (planCible && m[1] !== planCible)) continue;
    const second = (parents ?? '').trim().split(' ')[1];
    if (second) sommets.add(second);
  }
  return sommets;
}

/** Ce que le dépôt garde de copies de session — lecture seule :
 *  - `fusionnees` : copies enregistrées sous `.claude/worktrees/` dont la session est collectée (retirables) ;
 *  - `enVol` : copies enregistrées d'une session non collectée (jamais touchées) ; `dePlan` : celles qui portent
 *    des commits `Plan: <planCible>/S<k>/` non fusionnés (une session de ce plan, restée là) ;
 *  - `orphelins` : dossiers de `.claude/worktrees/` absents de `git worktree list` (`aGit` : contiennent un `.git`). */
function inventaireCopies(planCible = null) {
  const enregistrees = copiesDuDepot().slice(1).filter((c) => estSousCopies(c.chemin));
  const collectes = sommetsCollectes();
  const fusionnees = enregistrees.filter((c) => c.tete && collectes.has(c.tete));
  const enVol = enregistrees.filter((c) => !fusionnees.includes(c));
  const dePlan = planCible
    ? enVol.filter((c) => c.branche && new RegExp(String.raw`Plan:\s*${planCible}/S\d+/`).test(git('log', '--format=%B', `HEAD..${c.branche}`) ?? ''))
    : [];
  const orphelins = [];
  if (existsSync(RACINE_COPIES)) {
    for (const e of readdirSync(RACINE_COPIES, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const chemin = join(RACINE_COPIES, e.name);
      if (enregistrees.some((c) => memeChemin(c.chemin, chemin))) continue;
      orphelins.push({ chemin, aGit: existsSync(join(chemin, '.git')) });
    }
  }
  return { fusionnees, enVol, dePlan, orphelins };
}

/** Branches `worktree-agent-*` sans copie enregistrée : `{ fusionnees, autres }` (fusionnées dans la branche courante ou non). */
function branchesSansCopie() {
  const noms = (...a) => (git('branch', '--list', BRANCHES_SESSION, '--format=%(refname:short)', ...a) ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const prises = new Set(copiesDuDepot().map((c) => c.branche).filter(Boolean));
  const fusionnees = new Set(noms('--merged', 'HEAD'));
  const libres = noms().filter((b) => !prises.has(b));
  return { fusionnees: libres.filter((b) => fusionnees.has(b)), autres: libres.filter((b) => !fusionnees.has(b)) };
}

/** Le balayage (P22/S1/T2), à chaque collecte, clôture et `--retirer-copies` : reprend les restes — copies
 * enregistrées de sessions collectées dont le retrait a échoué, dossiers orphelins, branches fusionnées sans
 * copie. Ne touche JAMAIS une copie enregistrée d'une session non collectée (elle y travaille encore). Un
 * orphelin n'a plus d'état git à lire : retiré sans autre contrôle, sauf s'il contient un `.git` (copie
 * complète non enregistrée : conservée, nommée). Rend `{ lignes, retirees, restantes, branchesConservees }`. */
function balayerCopies() {
  const lignes = [];
  const retirees = [];
  const restantes = [];
  for (const c of inventaireCopies().fusionnees) {
    const r = retirerCopie(c.chemin, c.branche);
    lignes.push(...r.lignes);
    (r.retiree ? retirees : restantes).push(affiche(c.chemin));
  }
  for (const o of inventaireCopies().orphelins) {
    const r = retirerCopie(o.chemin, null);
    lignes.push(...r.lignes);
    (r.retiree ? retirees : restantes).push(affiche(o.chemin));
  }
  const { fusionnees, autres } = branchesSansCopie();
  for (const b of fusionnees) {
    try {
      gitStrict(['branch', '-d', b]);
      lignes.push(`branche ${b} supprimée`);
    } catch (e) {
      if (!(e instanceof EchecEcriture)) throw e;
      lignes.push(`branche ${b} conservée (${e.detail})`);
    }
  }
  for (const b of autres) lignes.push(`branche ${b} conservée : non fusionnée dans ${git('rev-parse', '--abbrev-ref', 'HEAD') ?? 'la branche courante'}, sans copie`);
  // Copies de plans clos (P22/S5/T9) : depuis le dossier principal seulement.
  const p = balayerCopiesDePlan();
  return { lignes: [...lignes, ...p.lignes], retirees: [...retirees, ...p.retirees], restantes: [...restantes, ...p.restantes], branchesConservees: autres };
}

// ── Retrait des copies de plan (P22/S5/T9) ─────────────────────────────────────────────────────────────
// Une copie de plan (dossier frère, branche `plan/P<x>`) se retire depuis le dossier principal SEULEMENT : lancé depuis
// la copie, le retrait vide le dossier et le désenregistre, mais Windows refuse de supprimer le répertoire courant —
// exactement le reste « dossier vide, branche oubliée » du cadrage (sonde P22/S2 M7b). « Fusionnée » se juge contre
// `origin/main` après `fetch`, jamais contre le `main` local. Une copie d'un plan non clos n'est jamais touchée.

/** Index d'un plan tel que `origin/main` le porte (référence locale, à jour après `fetch`), ou `null`. */
function indexSurMain(p) {
  const texte = gitBrut('show', `${REF_MAIN_DISTANTE}:plans/${p}/index.md`);
  if (texte === null) return null;
  const i = lireIndexTexte(texte.replace(/\r\n/g, '\n'), `origin/main:plans/${p}/index.md`);
  return i.erreur ? null : i;
}

/** Noms courts des références sous `prefixe` (`refs/heads/plan/`, `refs/remotes/origin/plan/`). */
const refsSous = (prefixe) => (git('for-each-ref', '--format=%(refname)', prefixe) ?? '').split('\n').map((l) => l.trim()).filter(Boolean);

let balayagePlansFait = false;

/** Retire les copies des plans clos : `{ lignes, retirees, restantes }`. Une fois par appel du moteur (le prélude, puis
 * chaque balayage de l'appel, rendraient les mêmes lignes). Pour chaque plan qui a une copie, une branche `plan/P<x>`
 * (locale ou distante) ou une entrée `copie` au registre : rien tant qu'il n'est pas clos sur `origin/main` ; sinon,
 * si sa branche est contenue dans `origin/main`, copie retirée (`retirerCopie` : du travail non fusionné la fait
 * conserver, fichiers nommés), puis — dossier parti — branche locale, branche distante (seulement contenue dans
 * `origin/main`) et entrée du registre. */
function balayerCopiesDePlan() {
  const vide = { lignes: [], retirees: [], restantes: [] };
  if (balayagePlansFait || dansUneCopieLiee() || !racineDepot()) return vide;
  balayagePlansFait = true;
  const registre = lirePlansEnCours();
  const entrees = registre.erreur ? [] : registre.entrees;
  const candidats = () => new Set([
    ...copiesDuDepot().slice(1).map((c) => planDeLaBranche(c.branche)),
    ...refsSous('refs/heads/plan/').map((r) => planDeLaBranche(r.slice('refs/heads/'.length))),
    ...refsSous('refs/remotes/origin/plan/').map((r) => planDeLaBranche(r.slice('refs/remotes/origin/'.length))),
    ...entrees.filter((e) => e.copie).map((e) => e.plan),
  ].filter(Boolean));
  if (candidats().size === 0 || !distantOrigin()) return vide;
  try {
    gitStrict(['fetch', '--quiet', '--prune', 'origin'], DELAI_RESEAU_MS);
  } catch (e) {
    if (!(e instanceof EchecEcriture)) throw e;
    return { ...vide, lignes: [`copies de plan : git fetch impossible (${e.detail}) — rien n'est retiré (origin/main n'a pas pu être lue à jour)`] };
  }
  const lignes = [];
  const retirees = [];
  const restantes = [];
  for (const p of [...candidats()].sort((a, b) => numeroDePlan(a) - numeroDePlan(b))) {
    if (!indexSurMain(p)?.clos) continue; // plan non clos sur origin/main : jamais touché, même inactif
    const b = brancheDuPlan(p);
    const copie = copiesDuDepot().slice(1).find((c) => c.branche === b);
    const entree = entrees.find((e) => e.plan === p);
    const chemin = copie?.chemin ?? (entree?.copie && existsSync(entree.copie) ? entree.copie : null);
    const locale = refExiste(`refs/heads/${b}`);
    const tete = copie?.tete ?? (locale ? `refs/heads/${b}` : null);
    if (tete && !estContenu(tete, REF_MAIN_DISTANTE)) {
      lignes.push(`copie de ${p} conservée : la branche ${b} porte des commits absents de origin/main (plan clos, branche non fusionnée)`);
      if (chemin) restantes.push(affiche(chemin));
      continue;
    }
    if (chemin) {
      const r = retirerCopie(chemin, null);
      lignes.push(...r.lignes.map((l) => `${p} : ${l}`));
      if (!r.retiree) { restantes.push(affiche(chemin)); continue; } // branches et entrée gardées : repris au prochain passage
      retirees.push(affiche(chemin));
    }
    if (locale) {
      // Contenue dans `origin/main` (contrôlé ci-dessus) : rien ne s'y perd. `-D` : `-d` jugerait contre le `main`
      // local ou l'amont, qui peuvent ne pas avoir récupéré la clôture (décision clé de T9).
      try { gitStrict(['branch', '-D', b]); lignes.push(`${p} : branche ${b} supprimée`); } catch (e) {
        if (!(e instanceof EchecEcriture)) throw e;
        lignes.push(`${p} : branche ${b} conservée (${e.detail})`);
      }
    }
    if (refExiste(`refs/remotes/origin/${b}`)) {
      // Jamais une branche distante qui porte autre chose que ce que `origin/main` contient (critère 1 de T9).
      if (!estContenu(`refs/remotes/origin/${b}`, REF_MAIN_DISTANTE)) {
        lignes.push(`${p} : branche distante origin/${b} conservée : elle porte des commits absents de origin/main`);
      } else {
        try { gitStrict(['push', '--quiet', 'origin', '--delete', b], DELAI_RESEAU_MS); lignes.push(`${p} : branche distante origin/${b} supprimée`); } catch (e) {
          if (!(e instanceof EchecEcriture)) throw e;
          lignes.push(`${p} : branche distante origin/${b} conservée (${e.detail}) — reprise au prochain passage`);
        }
      }
    }
    if (entree) {
      const r = lirePlansEnCours();
      if (!r.erreur) ecrirePlansEnCours(r.entrees.filter((e) => e.plan !== p));
      lignes.push(`${p} : entrée retirée de ${FICHIER_PLANS_REL}`);
    }
  }
  return { lignes, retirees, restantes };
}

const brancheExiste = (b) => Boolean(b) && git('rev-parse', '--verify', '--quiet', `refs/heads/${b}`) !== null;

/** La branche d'une session : celle de son inscription, sinon celle de l'agent nommé, sinon — fichier perdu — la
 * branche `worktree-agent-*` d'une copie qui porte des commits de la session (`git worktree list`). */
function brancheDeSession(id, inscription, agent) {
  for (const b of [inscription?.branche, agent ? brancheDeLAgent(agent) : null]) if (brancheExiste(b)) return b;
  for (const c of copiesDuDepot()) {
    if (!c.branche || !/^worktree-agent-/.test(c.branche)) continue;
    const messages = git('log', '--format=%B', `HEAD..${c.branche}`) ?? '';
    if (new RegExp(String.raw`Plan:\s*${plan}/${id}/`).test(messages)) return c.branche;
  }
  return null;
}

/** Fusionne la branche d'une session dans la branche courante (`main`) : `merge --no-ff`, message `Fusion
 * P<n>/S<k>` dont la ligne `Plan:` n'a PAS de barre finale (sonde P21/S5 M1 : `Plan: P<n>/S<k>/` dans le message
 * de fusion rend la preuve N0 illisible). Conflit → `merge --abort`, copie et branche conservées, conflit noté
 * dans l'inscription : `{ conflit: [fichiers] }`. Sinon retire la copie dossier compris et supprime la branche
 * (`retirerCopie` : une copie qui porte du travail non fusionné est conservée, fichiers nommés), reprend les restes
 * des collectes précédentes (`balayerCopies`), désinscrit. Rend `{ lignes, conflit }`. */
function fusionnerSession(id, agent) {
  const v = vaguePourEcrire(`fusion de ${id}`);
  const inscription = v.sessions[id] ?? null;
  const branche = brancheDeSession(id, inscription, agent);
  const lignes = [];
  if (!inscription && !branche) return { lignes: [`${id} : ni inscription ni copie à collecter — rien à fusionner`], conflit: null };
  if (branche) {
    const avance = Number(git('rev-list', '--count', `HEAD..${branche}`) ?? 0);
    if (avance > 0) {
      try {
        gitStrict(['merge', '--no-ff', '-m', `Fusion ${plan}/${id}\n\nPlan: ${plan}/${id}`, branche]);
        lignes.push(`${id} : copie fusionnée dans ${git('rev-parse', '--abbrev-ref', 'HEAD') ?? 'la branche courante'} (${gitStrict(['rev-parse', '--short', 'HEAD'])}, ${avance} commit(s) de ${branche})`);
      } catch (e) {
        if (!(e instanceof EchecEcriture)) throw e;
        const enFusion = git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD') !== null;
        if (!enFusion) throw e; // refus avant fusion (arbre local en travers…) : question `ecriture-echec`
        const fichiers = (gitBrut('diff', '--name-only', '--diff-filter=U') ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
        gitStrict(['merge', '--abort']);
        v.sessions[id] = { ...(inscription ?? { agent: agent ?? null, branche, heure: new Date().toISOString() }), branche, conflit: { fichiers, date: aujourdhui() } };
        ecrireVagueEnCours(v);
        lignes.push(`${id} : fusion de ${branche} en conflit (${fichiers.join(', ') || 'fichiers non nommés'}) — git merge --abort, copie et branche conservées`);
        return { lignes, conflit: fichiers };
      }
    } else {
      lignes.push(`${id} : ${branche} n'a aucun commit à fusionner`);
    }
    // Git ne connaît plus la copie (enregistrement retiré, dossier resté) : le dossier de l'outil Agent est
    // `.claude/worktrees/agent-<id>` pour la branche `worktree-agent-<id>`.
    const copie = copiesDuDepot().find((c) => c.branche === branche);
    const conventionnel = /^worktree-(agent-.+)$/.exec(branche)?.[1];
    const chemin = copie?.chemin ?? (conventionnel ? join(RACINE_COPIES, conventionnel) : null);
    for (const l of retirerCopie(chemin, branche).lignes) lignes.push(`${id} : ${l}`);
    for (const l of balayerCopies().lignes) lignes.push(`balayage : ${l}`);
  }
  delete v.sessions[id];
  ecrireVagueEnCours(v);
  lignes.push(`${id} : désinscrite de ${FICHIER_VAGUE_REL}${existsSync(FICHIER_VAGUE) ? '' : ' (vague collectée, fichier supprimé)'}`);
  return { lignes, conflit: null };
}

/** Après un conflit de fusion, l'option « relancer en série » : la session est désinscrite (sa copie et sa branche
 * restent, pour mémoire) et marquée série — le prochain `lancer` de sa vague la lance seule, dans l'arbre courant. */
function relancerEnSerie(sortie, id) {
  if (!sortie.sessions.some((x) => x.session === id)) erreurUsage(`--relancer-en-serie : ${id} absente de plans/${plan}/index.md`);
  const v = vaguePourEcrire('--relancer-en-serie');
  const inscription = v.sessions[id];
  if (!inscription) erreurUsage(`--relancer-en-serie : ${id} n'est pas inscrite dans ${FICHIER_VAGUE_REL}`);
  delete v.sessions[id];
  if (!v.serie.includes(id)) v.serie.push(id);
  ecrireVagueEnCours(v);
  return `${id} désinscrite et marquée série : relancée seule dans l'arbre courant au prochain lancement (copie et branche ${inscription.branche ?? '—'} conservées)`;
}

/** Une session marquée série et désormais cochée : la marque n'a plus d'objet (aucun commit, fichier non suivi). */
function nettoyerMarquesSerie(sortie) {
  const v = sortie.vagueEnCours;
  if (!v || v.serie.length === 0) return null;
  const faites = v.serie.filter((id) => sortie.sessions.find((x) => x.session === id)?.coche);
  if (faites.length === 0) return null;
  v.serie = v.serie.filter((id) => !faites.includes(id));
  ecrireVagueEnCours(v);
  return `${faites.join(', ')} : faite(s), marque série retirée de ${FICHIER_VAGUE_REL}`;
}

function validerVague(index, numero) {
  const v = index.vagues.find((x) => x.numero === Number(numero));
  if (!v) erreurUsage(`--valider-vague : la vague ${numero} n'existe pas dans plans/${plan}/index.md`);
  if (!v.validationHumaine) erreurUsage(`--valider-vague : la vague ${numero} n'est pas une validation-humaine`);
  if (v.validee) return `vague ${numero} déjà validée — rien à écrire`;
  const motif = new RegExp(`^(\\s*(?:-\\s*)?\\*\\*Vague\\s+${numero}\\b[^*]*?)(\\s*)(\\*\\*)`, 'm');
  // Mot-clé écrit après les deux-points (`**Vague 3** : S4 — validation-humaine.`) : insérer ` · validée`
  // dans un gras sans `—` donnerait `**Vague 3 · validée**`, que le lecteur ne reconnaît plus — la vague
  // sortirait de l'ordonnancement au premier « oui » (P21/S1/T1, critique du plan, constat 5). La ligne est
  // réécrite en forme canonique : mots dans le gras, mot retiré de la queue quand il la termine.
  const horsGras = new RegExp(`^(\\s*(?:-\\s*)?\\*\\*Vague\\s+${numero})((?:\\s*\\([^)]*\\))?)\\s*\\*\\*(\\s*(?:\\([^)]*\\)\\s*)?:\\s*)(.*)$`, 'm');
  const mots = [v.validationHumaine ? 'validation-humaine' : null, v.repriseManuelle ? 'reprise-manuelle' : null].filter(Boolean);
  const reecrire = (t) => {
    if (!v.labelHorsGras || !horsGras.test(t)) return t.replace(motif, '$1 · validée$3');
    return t.replace(horsGras, (_, debut, paren, sep, queue) =>
      `${debut}${paren} — ${[...mots, 'validée'].join(' · ')}**${sep}${queue.replace(/\s*—\s*`?(?:validation-humaine|reprise-manuelle)`?(\.?)\s*$/, '$1')}`);
  };
  if (!modifierIndex(reecrire)) {
    throw new EchecEcriture('valider-vague', `l'en-tête de la vague ${numero} n'a pas pu être réécrit dans ${INDEX_REL}`);
  }
  const hash = committer([INDEX_REL], `plan(${plan}): vague ${numero} validée`, plan);
  return `vague ${numero} validée : \`· validée\` ajouté à son en-tête (${hash})`;
}

/** `--lever-bloquant S<k> <décision>` : contrôles d'usage (code 2, rien d'écrit) — la décision est un fichier
 * existant sous `docs/decisions/`, la session existe, sa revue est présente et porte un bloquant. Jamais de
 * levée sans décision écrite (P21/S2/T5, L11). Rend la session et le chemin normalisé de la décision. */
function controlerLevee(sortie, id, decision) {
  const rel = decision.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!/^docs\/decisions\/[^/].*/.test(rel) || rel.split('/').includes('..')) {
    erreurUsage(`--lever-bloquant : "${decision}" n'est pas sous docs/decisions/ — une levée demande une décision écrite`);
  }
  const abs = join(RACINE, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) erreurUsage(`--lever-bloquant : la décision ${rel} n'existe pas — une levée demande une décision écrite`);
  const s = sortie.sessions.find((x) => x.session === id);
  if (!s) erreurUsage(`--lever-bloquant : ${id} absente de plans/${plan}/index.md`);
  if (!existsSync(join(dossierPlan, `${id}.revue.md`)) || !(s.revue?.bloquant > 0)) {
    erreurUsage(`--lever-bloquant : ${id} n'a aucun bloquant de revue à lever (plans/${plan}/${id}.revue.md)`);
  }
  return { s, rel };
}

/** Écrit la levée : la marque que la revue porte déjà pour libérer ses dépendants (`Dépendances : libres`) et
 * une ligne `Bloquant levé :` qui cite la décision ; un commit. Idempotent : dépendances déjà libres → rien. */
function leverBloquant(id, rel) {
  const relRevue = `plans/${plan}/${id}.revue.md`;
  const abs = join(RACINE, relRevue);
  const brut = readFileSync(abs, 'utf8');
  const crlf = brut.includes('\r\n');
  let t = brut.replace(/\r\n/g, '\n');
  if (lireRevue(abs, t).dependances === 'libres') return `${id} : dépendances déjà libres dans ${relRevue} — rien à écrire`;
  const levee = `Dépendances : libres\nBloquant levé : ${rel} (${aujourdhui()})`;
  if (/^Dépendances\s*:.*$/m.test(t)) t = t.replace(/^Dépendances\s*:.*$/m, levee);
  else if (/^Reprises\s*:.*$/m.test(t)) t = t.replace(/^(Reprises\s*:.*)$/m, `$1\n${levee}`);
  else if (/^Couverture\s*:.*$/m.test(t)) t = t.replace(/^(Couverture\s*:.*)$/m, `$1\n${levee}`);
  else t = t.replace(/^(Bloquant\s*:.*)$/m, `$1\n${levee}`);
  writeFileSync(abs, crlf ? t.replace(/\n/g, '\r\n') : t);
  const hash = committer([relRevue], `revue(${plan}/${id}): bloquant levé — ${rel}`, `${plan}/${id}`);
  return `${id} : bloquant levé (${rel}), \`Dépendances : libres\` écrit dans ${relRevue} (${hash ?? 'inchangé'})`;
}

function ecrirePremisse(action, verdict, preuve) {
  const rel = action.chemin;
  const abs = join(RACINE, rel);
  const mot = VERDICTS_PREMISSE.find((v) => normaliserSimple(verdict).startsWith(v));
  const texte = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(abs, `${texte.replace(/\n*$/, '\n')}Premisse : ${mot} · ${une(preuve)}\n`);
  const hash = committer([rel], `chore(${plan}): ${action.session} prémisse ${mot} écrite au rapport`, `${plan}/${action.session}`);
  return `${action.session} : ligne \`Premisse : ${mot}\` écrite dans ${rel} (${hash})`;
}

// ── Remédiation Opus : une passe consignée à sa première apparition, jamais deux fois pour la même ───────
/** `{ id, valeur }` quand l'index porte déjà le compteur écrit pour une passe Opus RENDUE mais pas encore
 * consommée : le rapport de la session est identique à celui du commit du compteur (l'agent n'a rien rendu).
 * Sans ce test, un appel de plus — avant le lancement, ou après une coupure — verrait le compteur à 1 et
 * rendrait `budget-opus` pour une passe qui n'a jamais eu lieu. */
function passeOpusEnAttente(sortie) {
  // Le dernier commit du moteur qui a touché le compteur (sujet reconnu ici : aucun accent passé en argument à git).
  const motif = new RegExp(`^plan\\(${plan}\\): remédiation Opus n°(\\d+) \\((S\\d+)\\)$`);
  let hash = null;
  let m = null;
  for (const ligne of (git('log', '-n', '30', '--format=%H%x09%s', '--', INDEX_REL) ?? '').split('\n')) {
    const [h, ...sujet] = ligne.split('\t');
    const trouve = motif.exec(sujet.join('\t'));
    if (trouve) { hash = h; m = trouve; break; }
  }
  if (!hash || sortie.remediationOpus !== Number(m[1])) return null;
  const s = sortie.sessions.find((x) => x.session === m[2]);
  const rel = `plans/${plan}/${m[2]}.echec.md`;
  if (!s || s.etat !== 'echec' || !existsSync(join(RACINE, rel))) return null;
  if (gitBrut('diff', '--quiet', hash, '--', rel) === null) return null; // rapport modifié depuis : la passe a eu lieu
  return { id: m[2], valeur: Number(m[1]) };
}

function consignerPasseOpus(action) {
  let valeur = 0;
  modifierIndex((t) => {
    const ligne = t.split('\n').find((l) => MOTIF_OPUS.test(l.trim()));
    valeur = ligne ? Number(/:\s*(\d+)/.exec(ligne)?.[1] ?? 0) + 1 : 1;
    return poserLigneEnTete(t, MOTIF_OPUS, `Remédiation Opus : ${valeur}`);
  });
  const hash = committer([INDEX_REL], `plan(${plan}): remédiation Opus n°${valeur} (${action.session})`, `${plan}/${action.session}`);
  return `Remédiation Opus : ${valeur} (${action.action} ${action.session} sur Opus) (${hash})`;
}

// ── N0, push, clôture ─────────────────────────────────────────────────────────────────────────────────
/** `{ vert: true, hash }` (preuve committée) ou `{ vert: false, resume }` (rien committé, aucune preuve en échec
 * laissée sur le disque) — jamais une preuve fabriquée. */
function lancerN0(id) {
  const n0 = join(dirname(fileURLToPath(import.meta.url)), 'n0.mjs');
  const rel = `plans/${plan}/${id}.n0.json`;
  const r = spawnSync(process.execPath, [n0, '--session', `${plan}/${id}`], {
    cwd: RACINE,
    encoding: 'utf8',
    timeout: DELAI_N0_MS,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 50 * 1024 * 1024,
  });
  let preuve = null;
  try { preuve = JSON.parse(readFileSync(join(RACINE, rel), 'utf8')); } catch { /* absente ou illisible : pas de preuve */ }
  if (r.status === 0 && preuve?.resultat === 'PASS' && preuve?.portee === 'complete') {
    return { vert: true, hash: committer([rel], `test(${plan}): preuve N0 de ${id}`, `${plan}/${id}`) };
  }
  if (existsSync(join(RACINE, rel))) {
    if (git('ls-files', '--', rel) === rel) gitBrut('checkout', '--', rel);
    else rmSync(join(RACINE, rel), { force: true });
  }
  // Les lignes en échec d'abord : les trois premières lignes seules taisaient la commande rouge quand elle venait
  // en quatrième (nova-os P21/S7, 2026-12-01 : « typecheck → PASS · tests → PASS · build → PASS », `regles` absent).
  const lignesN0 = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const enEchec = lignesN0.filter((l) => /FAIL|^n0:/.test(l));
  const sortieN0 = [...enEchec, ...lignesN0.filter((l) => !enEchec.includes(l))].slice(0, 4).join(' · ');
  const code = r.error ? `échec de lancement : ${r.error.message}` : r.status === null ? `interrompu (${r.signal ?? 'délai'})` : `code ${r.status}`;
  const deps = dependancesPerimees();
  return { vert: false, resume: `N0 rouge (${code})${sortieN0 ? ` — ${sortieN0}` : ''}${deps ? ` — ${deps}` : ''}` };
}

/** Un verrou de dépendances commité après la dernière installation (dossier d'installation absent, ou plus ancien) :
 * la phrase à ajouter au résumé de N0, ou `null`. Une fusion de collecte qui ajoute une dépendance laisse le dépôt
 * principal sans elle, et N0 y rougit sur un défaut d'environnement (EBM-MSPv2 P30/S2, 2026-12-15). */
function dependancesPerimees() {
  const VERROUS = [['package-lock.json', 'node_modules', 'npm ci'], ['pnpm-lock.yaml', 'node_modules', 'pnpm install --frozen-lockfile'],
    ['yarn.lock', 'node_modules', 'yarn install --frozen-lockfile'], ['uv.lock', '.venv', 'uv sync'], ['poetry.lock', '.venv', 'poetry install']];
  for (const [verrou, dossier, commande] of VERROUS) {
    if (!existsSync(join(RACINE, verrou))) continue;
    const quand = Number(git('log', '-1', '--format=%ct', '--', verrou) ?? 0) * 1000;
    let installe = 0;
    try { installe = statSync(join(RACINE, dossier)).mtimeMs; } catch { /* absent */ }
    if (quand > installe) return `\`${verrou}\` a changé depuis la dernière installation (\`${dossier}\` ${installe ? 'plus ancien' : 'absent'}) : installer (\`${commande}\`), puis rappeler le moteur — rouge d'environnement, pas un échec de la session`;
  }
  return null;
}

/** `pull --rebase --autostash` puis `push`. Rend `null` (poussé) ou la `question` à rendre : conflit → `rebase
 * --abort` (le dépôt revient à son état d'avant), question `rebase` ; modifications locales qui ne se
 * réappliquent pas après le rebase → question `autostash`, rien n'est poussé. Tout autre échec →
 * `EchecEcriture`. `--autostash` : un fichier suivi modifié que `arbreTrackedSale` laisse passer (le journal
 * des modèles, suivi dans certains projets) ferait refuser `pull --rebase` (P21/S1/T4). */
let recuperation = 'pull --rebase'; // la récupération du dernier `pousser()`, pour la ligne du journal
function pousser() {
  // Copie de plan (P22/S3/T5) : la branche `plan/P<n>` se récupère et se pousse vers `origin/plan/P<n>`, nommée —
  // jamais un `git push` nu, qui suivrait l'amont configuré (`origin/main` pour une copie jamais poussée, M3) : la
  // branche du plan n'atteint `main` qu'à la clôture (S5).
  const brancheDePlan = planDeLaBranche(brancheCourante()) ? brancheCourante() : null;
  // Dossier principal (P22/S5/T8) : des commits entrants qui portent une fusion — la clôture d'une copie de plan —
  // se récupèrent par une fusion, jamais par un rebase : rebaser les commits locaux sur la clôture périmerait leur
  // preuve N0 non poussée (sonde P22/S2 M5 : rebase → « périmée », fusion → valide). `--ff` : un `pull.ff=only`
  // du poste ne doit pas refuser la fusion. Fetch best-effort : en échec, le `pull` dira pourquoi.
  // Amont déjà contenu dans HEAD : rien à récupérer, push direct. Un `pull --rebase` y aplatissait les fusions
  // de collecte et rejouait les conflits qu'elles avaient réglés (nova-os P25/S4 2026-11-26, atelier-cao P3/S10
  // 2026-12-16). Des fusions SORTANTES (collecte d'une vague parallèle) se récupèrent aussi par fusion : rebasées,
  // elles rejoueraient leurs conflits et périmeraient les preuves N0 de leurs sessions.
  let parFusion = false;
  let rienARecuperer = false;
  if (!brancheDePlan) {
    try { gitStrict(['fetch', '--quiet'], DELAI_RESEAU_MS); } catch (e) { if (!(e instanceof EchecEcriture)) throw e; }
    const entrants = git('rev-list', '--count', 'HEAD..@{upstream}');
    rienARecuperer = entrants !== null && Number(entrants) === 0;
    parFusion = Number(git('rev-list', '--merges', '--count', 'HEAD..@{upstream}') ?? 0) > 0 ||
      Number(git('rev-list', '--merges', '--count', '@{upstream}..HEAD') ?? 0) > 0;
  }
  recuperation = rienARecuperer ? 'rien à récupérer' : parFusion ? 'pull --no-rebase' : 'pull --rebase';
  // Branche de plan : rien à récupérer tant que `origin/plan/P<n>` est contenue dans HEAD — un `pull --rebase` y
  // aplatirait la fusion de clôture (`Fusion main dans plan/P<n>`, P22/S5) : git ne tient pour « à jour » qu'un
  // historique linéaire. Sinon `--rebase=merges`, qui garde les fusions.
  const distanteDePlan = brancheDePlan ? `refs/remotes/origin/${brancheDePlan}` : null;
  const recuperer = brancheDePlan
    ? (refExiste(distanteDePlan) && !estContenu(distanteDePlan, 'HEAD') ? ['pull', '--rebase=merges', '--autostash', 'origin', brancheDePlan] : null)
    : rienARecuperer ? null : parFusion ? ['pull', '--no-rebase', '--ff', '--autostash', '--no-edit'] : ['pull', '--rebase', '--autostash'];
  try {
    if (recuperer) gitStrict(recuperer, DELAI_RESEAU_MS);
  } catch (e) {
    if (e instanceof EchecEcriture && parFusion && refExiste('MERGE_HEAD')) {
      const fichiers = (gitBrut('diff', '--name-only', '--diff-filter=U') ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
      gitBrut('merge', '--abort');
      return {
        action: 'question',
        motif: `la fusion des commits entrants (dont une fusion de clôture) a rencontré un conflit${fichiers.length > 0 ? ` (${fichiers.join(', ')})` : ''} : fusion abandonnée (git merge --abort), rien n'a été poussé`,
        options: { source: 'fusion-entrante', fichiers },
      };
    }
    if (e instanceof EchecEcriture && rebaseEnCours()) {
      gitBrut('rebase', '--abort');
      return {
        action: 'question',
        motif: `le rebase sur l'amont a rencontré un conflit et a été abandonné (git rebase --abort) : ${e.detail}`,
        options: { source: 'rebase', abandonne: true },
      };
    }
    throw e;
  }
  // Le rebase a réussi mais la réapplication des modifications locales (le stash automatique) peut avoir
  // laissé des conflits dans l'arbre : git garde alors ces modifications dans `git stash`. Jamais résolu ici.
  const conflits = (gitBrut('diff', '--name-only', '--diff-filter=U') ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (conflits.length > 0) {
    return {
      action: 'question',
      motif: `le rebase a réussi mais la réapplication de tes modifications locales (autostash) a rencontré un conflit : ${conflits.join(', ')} — elles restent dans \`git stash\`, rien n'a été poussé`,
      options: { source: 'autostash', fichiers: conflits },
    };
  }
  gitStrict(brancheDePlan ? ['push', '-u', 'origin', `${brancheDePlan}:${brancheDePlan}`] : ['push'], DELAI_RESEAU_MS);
  return null;
}

/** Ce que la clôture laisse à l'orchestrateur : les revues à trier (point 4), les `[x]!` à repasser, le reste non commité. */
function resteDeCloture(sortie) {
  const revues = sortie.sessions.map((s) => `plans/${plan}/${s.session}.revue.md`).filter((p) => existsSync(join(RACINE, p)));
  const bloquants = sortie.sessions.filter((s) => s.bloquantNonTrie).map((s) => s.session);
  const brut = fichiersSales();
  const sales = brut === null ? ["arbre invérifiable (`git status` a échoué)"] : brut.filter((f) => !f.startsWith('.claude/n0/') && f !== FICHIER_VAGUE_REL && f !== FICHIER_PLANS_REL);
  // Vague parallèle (P21/S7/T16) : une session encore inscrite — ou marquée série — refuse la clôture.
  const v = sortie.vagueEnCours;
  const enVol = v ? [...Object.keys(v.sessions), ...v.serie.filter((id) => !v.sessions[id])] : [];
  return { revues, bloquants, sales, enVol, copies: copiesRestantes() };
}

/** Les restes de copies de session que le balayage n'a pas pu retirer (P22/S1/T2), à nommer à l'utilisateur :
 * dossiers orphelins non vidés ou porteurs d'un `.git`, copies enregistrées de sessions collectées dont le retrait
 * a échoué, copies enregistrées de sessions de CE plan restées là sans être collectées. `[{ chemin, motif }]`. */
function copiesRestantes() {
  const inv = inventaireCopies(plan);
  const vague = lireVagueEnCours();
  const inscrites = new Set(Object.values(vague && !vague.erreur ? vague.sessions : {}).map((s) => s.branche));
  return [
    ...inv.fusionnees.map((c) => ({ chemin: affiche(c.chemin), motif: 'copie d\'une session déjà fusionnée, retrait échoué' })),
    ...inv.dePlan.filter((c) => !inscrites.has(c.branche)).map((c) => ({ chemin: affiche(c.chemin), motif: `copie d'une session du plan, non fusionnée (branche ${c.branche})` })),
    ...inv.orphelins.map((o) => ({ chemin: affiche(o.chemin), motif: o.aGit ? 'dossier non enregistré qui contient un .git' : 'dossier résiduel non vidé' })),
  ];
}

/** Points 1 et 2 de `fin-de-plan.md` (le 3 est fait par le prélude) : incidents non commités, marqueurs transitoires. */
function ranger(decrire) {
  for (const f of (fichiersSales(['docs/workflow/incidents/']) ?? []).filter((x) => x.endsWith('.md') && existsSync(join(RACINE, x))).sort()) {
    const slug = f.split('/').pop().replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
    const hash = committer([f], `incident(workflow): ${slug}`, plan);
    if (hash) decrire(`incident ${slug} committé (${hash})`);
  }
  const vague = join(RACINE, '.claude', 'vague');
  // Borné à son plan (P22/S5/T8) : les marqueurs d'une vague d'un AUTRE plan encore en vol dans ce dossier restent.
  const enVol = lireVagueEnCours();
  const autreEnVol = enVol && !enVol.erreur && enVol.plan !== plan && (Object.keys(enVol.sessions).length > 0 || enVol.serie.length > 0) ? enVol.plan : null;
  if (existsSync(vague) && !autreEnVol) {
    rmSync(vague, { recursive: true, force: true });
    decrire('marqueurs transitoires `.claude/vague/` nettoyés');
  }
  // Restes de copies de session (P22/S1/T2) : repris à chaque passage, jamais une copie d'une session non collectée.
  for (const l of balayerCopies().lignes) decrire(`balayage : ${l}`);
}

// ── Clôture d'un plan dans sa copie (P22/S5/T8) ──────────────────────────────────────────────────────
// `main` est extrait dans le dossier principal, où un autre plan peut travailler : la clôture fusionne `origin/main`
// DANS `plan/P<n>`, contrôle le résultat par N0, puis avance `main` par un push en avance rapide du même commit.
// Jamais de fusion résolue par le moteur, jamais de `push --force`, jamais de rebase de la branche du plan.

/** Fusionne `origin/main` (après `git fetch`) dans la branche du plan, si elle n'y est pas déjà. `null` (rien à
 * fusionner, ou fusion faite) ou la `question` : arbre sale, conflit (`merge --abort`, copie intacte). Le message
 * de fusion n'a pas de ligne `Plan: P<n>/S<k>/` : elle rendrait illisible la preuve N0 d'une session (sonde M4). */
function fusionnerMainDansCopie(decrire) {
  const b = brancheDuPlan(plan);
  if (!distantOrigin()) throw new EchecEcriture('clôture en copie', "aucun distant `origin` : la clôture d'une copie de plan avance `main` par un push");
  gitStrict(['fetch', '--quiet', 'origin'], DELAI_RESEAU_MS);
  if (!refExiste(REF_MAIN_DISTANTE)) throw new EchecEcriture('clôture en copie', '`origin/main` introuvable après `git fetch`');
  if (estContenu(REF_MAIN_DISTANTE, 'HEAD')) return null;
  if (arbreTrackedSale()) {
    return {
      action: 'question',
      motif: `arbre non commité : la fusion de main dans ${b} ne part pas sur des fichiers modifiés`,
      options: { source: 'arbre-sale' },
    };
  }
  const entrants = Number(git('rev-list', '--count', `HEAD..${REF_MAIN_DISTANTE}`) ?? 0);
  try {
    gitStrict(['merge', '--no-ff', '-m', `Fusion main dans ${b}`, REF_MAIN_DISTANTE]);
  } catch (e) {
    if (!(e instanceof EchecEcriture)) throw e;
    if (!refExiste('MERGE_HEAD')) throw e; // refus avant fusion : question `ecriture-echec`
    const fichiers = (gitBrut('diff', '--name-only', '--diff-filter=U') ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    gitStrict(['merge', '--abort']);
    return {
      action: 'question',
      motif: `la fusion de main dans ${b} a rencontré un conflit${fichiers.length > 0 ? ` (${fichiers.join(', ')})` : ''} : fusion abandonnée (git merge --abort), copie et branche intactes, rien n'est poussé vers main`,
      options: { source: 'fusion-cloture', branche: b, fichiers },
    };
  }
  decrire(`main fusionnée dans ${b} (${gitStrict(['rev-parse', '--short', 'HEAD'])}, ${entrants} commit(s) de origin/main)`);
  return null;
}

/** La marque du dernier N0 vert après fusion : dans le dossier Git PROPRE à la copie (`--git-path`, jamais dans
 * l'arbre — elle n'entre dans aucune empreinte), retirée avec la copie. */
const cheminMarqueN0Fusion = () => git('rev-parse', '--path-format=absolute', '--git-path', 'workflow-n0-apres-fusion.json');

/** N0 complet (sans `--session`) sur le résultat de la fusion : dû dès que la dernière fusion de la branche absente
 * de `origin/main` n'est couverte par aucun N0 vert (marque). Une fusion résolue à la main compte aussi. `null`
 * (vert, ou rien à contrôler) ou la question `n0-apres-fusion` — jamais un N0 vert supposé. */
function n0ApresFusion(decrire) {
  const b = brancheDuPlan(plan);
  const fusion = git('rev-list', '--merges', '-n', '1', 'HEAD', '--not', REF_MAIN_DISTANTE);
  if (!fusion) return null;
  const marque = cheminMarqueN0Fusion();
  let vert = null;
  try { vert = JSON.parse(readFileSync(marque, 'utf8')).vert ?? null; } catch { /* aucune marque : N0 dû */ }
  if (vert && estContenu(fusion, vert) && estContenu(vert, 'HEAD')) return null;
  const tete = git('rev-parse', 'HEAD');
  const noter = () => { try { writeFileSync(marque, JSON.stringify({ vert: tete, fusion, date: new Date().toISOString() }, null, 2) + '\n'); } catch { /* best-effort : N0 rejoué au prochain passage */ } };
  let config = null;
  try { config = JSON.parse(readFileSync(join(RACINE, '.claude', 'n0.json'), 'utf8')); } catch { /* absent ou illisible */ }
  if (!Array.isArray(config?.commandes) || config.commandes.length === 0) {
    decrire(`N0 après la fusion de main : sauté (${typeof config?.sansCommande === 'string' ? `projet sans commande : ${config.sansCommande}` : '`.claude/n0.json` absent ou sans commande'})`);
    noter();
    return null;
  }
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'n0.mjs')], {
    cwd: RACINE,
    encoding: 'utf8',
    timeout: DELAI_N0_MS,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 50 * 1024 * 1024,
  });
  if (r.status === 0) {
    noter();
    decrire(`N0 vert sur la fusion de main (${tete.slice(0, 7)}, ${config.commandes.length} commande(s))`);
    return null;
  }
  const rouges = [...String(r.stdout ?? '').matchAll(/^(.+?) → FAIL/gm)].map((m) => m[1].trim());
  const extrait = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' · ');
  const code = r.error ? `échec de lancement : ${r.error.message}` : r.status === null ? `interrompu (${r.signal ?? 'délai'})` : `code ${r.status}`;
  return {
    action: 'question',
    motif: `N0 rouge sur la fusion de main dans ${b} (${rouges.join(', ') || code}) : rien n'est poussé vers main`,
    options: { source: 'n0-apres-fusion', branche: b, commandes: rouges, resume: `N0 rouge (${code})${extrait ? ` — ${extrait}` : ''}` },
  };
}

/** Reprises de la fusion quand `main` a avancé entre la fusion et le push de la clôture (P22/S5/T8). */
const REPRISES_PUSH_CLOTURE = 3;

/** Avance `main` : fusion de `origin/main` si besoin, N0 sur le résultat, puis le même commit poussé vers `main` et
 * vers `plan/P<n>` (`--atomic` : les deux ou aucun ; avance rapide seulement, jamais `--force`). Refusé parce que
 * `main` a bougé → tout est repris, trois fois au plus, puis question `main-en-mouvement`. `null` : poussé. */
function pousserCloture(decrire) {
  const b = brancheDuPlan(plan);
  for (let reprises = 0; ; reprises++) {
    const question = fusionnerMainDansCopie(decrire) ?? n0ApresFusion(decrire);
    if (question) return question;
    try {
      gitStrict(['push', '--atomic', 'origin', `${b}:main`, `${b}:${b}`], DELAI_RESEAU_MS);
      decrire(`clôture poussée : ${b} vers main et vers ${b} (${gitStrict(['rev-parse', '--short', 'HEAD'])}, même commit)`);
      return null;
    } catch (e) {
      if (!(e instanceof EchecEcriture)) throw e;
      try { gitStrict(['fetch', '--quiet', 'origin'], DELAI_RESEAU_MS); } catch { throw e; }
      if (estContenu(REF_MAIN_DISTANTE, 'HEAD')) throw e; // refus qui ne vient pas d'une avance de `main`
      if (reprises >= REPRISES_PUSH_CLOTURE) {
        return {
          action: 'question',
          motif: `main a avancé avant chacun des ${reprises + 1} pushs de la clôture : ${b} n'est pas poussée vers main (Clos : déjà posé dans la copie)`,
          options: { source: 'main-en-mouvement', branche: b, tentatives: reprises + 1, detail: e.detail },
        };
      }
      decrire(`push de la clôture refusé : main a avancé entre-temps — fusion reprise (${reprises + 1}/${REPRISES_PUSH_CLOTURE})`);
    }
  }
}

/** Le motif du rappel « le suivi commun s'écrit maintenant » de `cloturer`, ou `null` (clôture d'avant P22). */
function suiviCommunMaintenant() {
  if (estCopieDuPlan()) return 'copie de plan : `main` vient d\'y être fusionnée, le push de la clôture l\'avance';
  const r = lirePlansEnCours();
  const reporte = !r.erreur && r.entrees.some((e) => e.plan === plan && e.suiviReporte);
  return reporte || suiviCommun().decision === 'reporter' ? 'reporté pendant le plan, une copie de plan existait' : null;
}

/** Chemin du script, tel qu'on le relance depuis la racine du dépôt (source : `plugin/bin/…`, vendoré : `.claude/workflow/bin/…`). */
function cheminScript() {
  const rel = relative(RACINE, fileURLToPath(import.meta.url)).replaceAll('\\', '/');
  return rel.startsWith('..') || isAbsolute(rel) ? fileURLToPath(import.meta.url).replaceAll('\\', '/') : rel;
}

const questionEcriture = (e) => ({
  action: 'question',
  motif: `une écriture du moteur a échoué (${e.geste}) : ${e.detail}`,
  options: { source: 'ecriture-echec', geste: e.geste, detail: e.detail },
});

/** L'enchaînement : prélude, puis — tant que l'état appelle un geste mécanique — le geste, puis le moteur se
 * rappelle ; s'arrête sur la première action qui demande un agent ou un humain, ou sur `fini`. Rend
 * `{ action, sortie, appliques }` (ou `{ erreur }` : index illisible). */
function appliquerPlan() {
  const appliques = [];
  const decrire = (s) => appliques.push(s);
  let sortie = null;
  let tours = 0;
  let toursMax = optToursMax === null ? null : Number(optToursMax);
  let optionsFaites = false;
  let premisseEcrite = false;
  let levee = null; // `--lever-bloquant` : { s, rel, faite }
  const dejaN0 = new Set();
  const rendre = (action, avertissement = null) => {
    if (avertissement) action.avertissement = action.avertissement ? `${action.avertissement} · ${avertissement}` : avertissement;
    if (optPremisse && !premisseEcrite) {
      const w = '`--premisse` ignoré : aucune vérification de prémisse en attente';
      action.avertissement = action.avertissement ? `${action.avertissement} · ${w}` : w;
    }
    return { action, sortie, appliques };
  };
  try {
    // Copies de plans clos (P22/S5/T9), dossier principal seulement : retirées avant tout le reste — un plan clos sur
    // `origin/main` dont la copie traîne ne doit pas non plus être aiguillé vers elle.
    for (const l of balayerCopiesDePlan().lignes) decrire(`balayage : ${l}`);
    // Copie de plan (P22/S3), AVANT tout geste : la copie d'un autre plan refuse (`mauvaise-copie`) ; un plan qui a
    // sa copie ne s'exécute jamais ici — sa création est reprise là où elle s'est arrêtée, puis `ouvrir-copie`.
    const aiguillage = aiguillageCopie();
    if (aiguillage?.action) return { action: aiguillage, sortie: null, appliques };
    if (aiguillage?.copieDuPlan) {
      if (optReponseSecondPlan === 'ici') erreurUsage(`--reponse-second-plan ici : ${plan} a déjà sa copie (branche ${brancheDuPlan(plan)}) — il ne s'exécute pas dans ce dossier`);
      return { action: actionOuvrirCopie(creerCopieDePlan(decrire)), sortie: null, appliques };
    }
    if (optReponseSecondPlan) {
      if (!existsSync(join(dossierPlan, 'index.md'))) erreurUsage(`--reponse-second-plan : plans/${plan}/index.md absent`);
      if (planDeLaBranche(brancheCourante())) erreurUsage(`--reponse-second-plan : ce dossier est déjà la copie de ${planDeLaBranche(brancheCourante())}`);
      if (optReponseSecondPlan === 'copie') {
        const impossible = copieImpossible();
        if (impossible) erreurUsage(`--reponse-second-plan copie : ${impossible}`);
        return { action: actionOuvrirCopie(creerCopieDePlan(decrire)), sortie: null, appliques };
      }
      // `ici` : gardée dans l'entrée du plan — la question n'est plus posée pour lui (fichier non suivi, aucun commit).
      inscrirePlan({ reponse: 'ici' });
      decrire(`${plan} : réponse « ici » gardée dans ${FICHIER_PLANS_REL} — la question du second plan ne revient plus`);
    }
    reprendreEcrituresEnAttente(decrire);
    for (;;) {
      const r = assembler();
      if (r.erreur) return { erreur: r.erreur };
      if (r.partiel) return { action: r.partiel, sortie: null, appliques };
      sortie = r.sortie;
      if (toursMax === null) toursMax = Math.max(1, r.index.sessions.length * 4);
      const borne = () => {
        if (tours < toursMax) return null;
        return {
          action: 'question',
          motif: `enchaînement interrompu : ${toursMax} gestes mécaniques sans atteindre une action pour un agent ou pour toi`,
          options: { source: 'boucle-appliquer', tours: toursMax },
        };
      };

      // Écritures demandées par l'orchestrateur, indépendantes de l'action : une fois, au premier tour.
      if (!optionsFaites) {
        optionsFaites = true;
        if (optLancee) { decrire(inscrireLancement(sortie, optLancee, optAgent)); continue; }
        if (optCollecter) {
          if (!sortie.sessions.some((x) => x.session === optCollecter)) erreurUsage(`--collecter : ${optCollecter} absente de plans/${plan}/index.md`);
          for (const l of fusionnerSession(optCollecter, optAgent).lignes) decrire(l);
          continue;
        }
        if (optRelancerEnSerie) { decrire(relancerEnSerie(sortie, optRelancerEnSerie)); continue; }
        if (optInterruption) {
          // Une session inscrite (vague parallèle) : ce que porte sa branche — commits partiels — est fusionné
          // d'abord ; la coupure est consignée ensuite, sur `main`. Conflit : rien n'est consigné, la question vient.
          if (sortie.sessions.find((x) => x.session === optInterruption)?.inscription) {
            const r = fusionnerSession(optInterruption, optAgent);
            for (const l of r.lignes) decrire(l);
            if (r.conflit) continue;
          }
          decrire(ecrireInterruption(sortie, optInterruption, optAgent));
          continue;
        }
        if (optValiderVague !== null) { decrire(validerVague(r.index, optValiderVague)); continue; }
        if (optLeverBloquant) levee = controlerLevee(sortie, optLeverBloquant[0], optLeverBloquant[1]);
      }
      // Levée : après que le moteur a écrit son propre `Bloquant moteur :` (sinon le geste `bloquant-moteur`
      // remettrait `Dépendances : bloquées` par-dessus la levée).
      if (levee && !levee.faite && !sortie.sessions.find((x) => x.session === levee.s.session)?.revue?.moteurAEcrire) {
        levee.faite = true;
        decrire(leverBloquant(levee.s.session, levee.rel));
        continue;
      }

      const marques = nettoyerMarquesSerie(sortie);
      if (marques) { decrire(marques); continue; }

      const geste = gesteEtat(sortie);
      if (geste) {
        const q = borne();
        if (q) return rendre(q);
        decrire(geste.faire());
        tours++;
        continue;
      }

      const pendante = passeOpusEnAttente(sortie);
      if (pendante) sortie.remediationOpus = pendante.valeur - 1; // la passe déjà consignée ne compte pas contre elle-même
      const action = prochaineAction(sortie);

      switch (action.action) {
        case 'valider-n0': {
          if (dejaN0.has(action.session)) {
            return rendre(action, `N0 déjà rejoué dans cet appel et la preuve reste invalide (${action.motif ?? 'motif inconnu'})`);
          }
          const q = borne();
          if (q) return rendre(q);
          dejaN0.add(action.session);
          const n0 = lancerN0(action.session);
          if (!n0.vert) return rendre(action, n0.resume);
          decrire(`N0 de ${action.session} vert, preuve plans/${plan}/${action.session}.n0.json committée (${n0.hash})`);
          tours++;
          continue;
        }
        case 'pousser': {
          const q = borne();
          if (q) return rendre(q);
          const question = pousser();
          if (question) return rendre(question);
          decrire(`poussé (${recuperation}, push)`);
          tours++;
          continue;
        }
        case 'verifier-premisse': {
          if (!optPremisse || premisseEcrite) return rendre(action);
          const q = borne();
          if (q) return rendre(q);
          decrire(ecrirePremisse(action, optPremisse[0], optPremisse[1]));
          premisseEcrite = true;
          tours++;
          continue;
        }
        case 'reprendre':
        case 'enqueter': {
          // Une passe Opus : consignée ICI, avant d'être rendue (jamais par l'orchestrateur, qui l'oubliait).
          // Une reprise à froid après une question est hors budget (`question`), jamais comptée.
          if (action.modele === 'Opus' && !action.question && !(pendante && pendante.id === action.session)) {
            const q = borne();
            if (q) return rendre(q);
            decrire(consignerPasseOpus(action));
            tours++;
          }
          return rendre(action);
        }
        case 'cloturer': {
          const enCopie = Boolean(sortie.copieDePlan);
          if (action.avancerMain) {
            // P22/S5/T8 : `Clos :` posé dans la copie, `main` pas encore avancée — fusion, N0 et push repris.
            const q = borne();
            if (q) return rendre(q);
            const question = pousserCloture(decrire);
            if (question) return rendre(question);
            tours++;
            continue;
          }
          if (enCopie) {
            // P22/S5/T8, étapes 1 et 2, à chaque passage (`main` a pu avancer depuis le dernier) : `origin/main`
            // fusionnée dans la branche du plan, N0 sur le résultat. Une fusion faite : la branche est à pousser vers
            // `origin/plan/P<n>` (geste `pousser`), puis la clôture reprend.
            const q = borne();
            if (q) return rendre(q);
            const avant = git('rev-parse', 'HEAD');
            const question = fusionnerMainDansCopie(decrire) ?? n0ApresFusion(decrire);
            if (question) return rendre(question);
            if (git('rev-parse', 'HEAD') !== avant) { tours++; continue; }
          }
          ranger(decrire);
          const reste = resteDeCloture(sortie);
          const jugement = reste.revues.length > 0 || reste.bloquants.length > 0 || reste.enVol.length > 0;
          if (optClotureFaite && !jugement && reste.copies.length > 0) {
            // P22/S1/T2 : la clôture ne se déclare pas faite tant qu'une copie de session traîne.
            return rendre({
              action: 'question',
              motif: `des restes de copies de session ne sont pas retirés (${reste.copies.map((c) => c.chemin).join(', ')}) — la clôture n'est pas posée`,
              options: { source: 'copies-restantes', copies: reste.copies },
            });
          }
          if (optClotureFaite && !jugement) {
            const q = borne();
            if (q) return rendre(q);
            const date = aujourdhui();
            modifierIndex((t) => poserLigneEnTete(t, MOTIF_CLOS, `Clos : ${date}`));
            const hash = committer([INDEX_REL], `plan(${plan}): clos le ${date}`, plan);
            decrire(`Clos : ${date} (${hash})`);
            tours++;
            // P22/S3/T4 : l'entrée du plan quitte le registre des plans commencés (fichier non suivi, sans ligne de
            // journal : un plan seul garde la sortie d'avant).
            desinscrirePlan();
            // Copie de plan (P22/S5/T8) : le push de la clôture avance `main` — `Clos :` part avec lui.
            if (enCopie) {
              const question = pousserCloture(decrire);
              if (question) return rendre(question);
              continue;
            }
            // Point 7 : un seul push, celui de la clôture (un plan clos rend `fini` avant tout `pousser`).
            const amont = etatAmont();
            if (amont && amont.avance > 0 && !arbreTrackedSale()) {
              const question = pousser();
              if (question) return rendre(question);
              decrire(`poussé (${recuperation}, push)`);
            }
            continue;
          }
          action.reste = reste;
          // P22/S5/T8 : champs posés seulement quand une copie de plan est en jeu — sinon l'action de 0.69.1.
          const maintenant = suiviCommunMaintenant();
          if (maintenant) action.suiviCommunMaintenant = maintenant;
          if (enCopie) action.copieDePlan = { branche: sortie.copieDePlan.branche, dossier: sortie.copieDePlan.dossier };
          action.rappel = `node ${cheminScript()} ${plan} --appliquer --cloture-faite`;
          return rendre(action, optClotureFaite ? `\`--cloture-faite\` refusé : reste à trier (${[...reste.revues, ...reste.bloquants.map((b) => `${b} en [x]!`), ...reste.enVol.map((id) => `${id} encore inscrite dans ${FICHIER_VAGUE_REL}`), ...reste.copies.map((c) => `copie ${c.chemin}`)].join(', ')})` : null);
        }
        case 'lancer':
          // P22/S3/T4 : au premier lancement d'un plan dans ce dossier, son entrée dans le registre des plans
          // commencés (non suivi, sans ligne de journal : un plan seul garde la sortie d'avant). Lancé pendant qu'une
          // copie de plan existe (P22/S5/T8) : `suiviReporte` — sa clôture rappellera que le suivi commun s'écrit alors.
          inscrirePlan(action.suiviCommun?.decision === 'reporter' ? { suiviReporte: true } : {});
          return rendre(action);
        default:
          // lancer, reprendre/enqueter (ci-dessus), relire, transmettre, question, validation-humaine,
          // relancer-interrompue, fini : un agent ou un humain, ou la fin.
          return rendre(action);
      }
    }
  } catch (e) {
    if (e instanceof EchecEcriture) return { action: questionEcriture(e), sortie, appliques };
    throw e;
  }
}

// ── Copie de plan (P22/S3) ────────────────────────────────────────────────────────────────────────────
// Un plan lancé pendant qu'un autre est commencé dans le même dossier peut s'exécuter dans SA copie du projet :
// dossier frère `<parent>/<nom du dossier>-P<n>` (pas sous `.claude/worktrees/` : une conversation ouverte dans
// un sous-dossier chargerait aussi le `CLAUDE.md` du parent), worktree lié sur la branche `plan/P<n>`, poussée
// avec `-u` dès la création (sonde P22/S2 M3). Le moteur crée la copie ; il n'y ouvre jamais de conversation
// (WORKFLOW.md §9c) : il rend `ouvrir-copie`, le dossier et la commande à y lancer.
//
// Registre `.claude/plan-en-cours.json` (non suivi) : liste d'entrées `{ plan, depuis }` — un plan commencé dans
// CE dossier, écrit à son premier `lancer`, retiré à sa clôture ; `reponse: "ici"` y garde la réponse à la
// question du second plan ; `copie: "<dossier>"` y nomme la copie créée depuis ce dossier. Exclu par
// `.git/info/exclude` (commun aux copies) : un fichier non suivi présent à la génération d'une preuve N0 la
// rendrait invalide (sonde P22/S2 M2.7), et l'arbre ne doit pas paraître sale.

/** `{ entrees }` (liste, vide si le fichier manque) ou `{ erreur }` — jamais un registre deviné vide. */
function lirePlansEnCours() {
  if (!existsSync(FICHIER_PLANS)) return { entrees: [] };
  try {
    const v = JSON.parse(readFileSync(FICHIER_PLANS, 'utf8'));
    if (!Array.isArray(v) || v.some((e) => !e || typeof e !== 'object' || !/^P\d+$/.test(e.plan ?? ''))) throw new Error('liste d\'entrées `{ plan, depuis }` attendue');
    return { entrees: v };
  } catch (e) {
    return { erreur: `${FICHIER_PLANS_REL} illisible (${e.message}) : le corriger ou le supprimer — il ne porte que les plans commencés dans ce dossier et la réponse « ici » à la question du second plan` };
  }
}

/** `.git/info/exclude` (dossier Git commun : vaut pour les copies) porte le registre — best-effort, idempotent. */
function exclureRegistre(rel = FICHIER_PLANS_REL) {
  const exclude = git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude');
  if (!exclude) return;
  try {
    const texte = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (texte.split(/\r?\n/).some((l) => l.trim() === `/${rel}`)) return;
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${texte && !texte.endsWith('\n') ? '\n' : ''}/${rel}\n`);
  } catch { /* best-effort : l'exclusion manque, l'arbre montrera le fichier */ }
}

function ecrirePlansEnCours(entrees) {
  if (entrees.length === 0) {
    rmSync(FICHIER_PLANS, { force: true });
    return;
  }
  exclureRegistre();
  mkdirSync(dirname(FICHIER_PLANS), { recursive: true });
  writeFileSync(FICHIER_PLANS, JSON.stringify(entrees, null, 2) + '\n');
}

/** Index d'un autre plan de ce dossier, ou `null` (absent, illisible). */
function indexDe(p) {
  const i = lireIndex(join(RACINE, 'plans', p));
  return i.erreur ? null : i;
}

/** Inscrit (ou complète) l'entrée de CE plan ; retire au passage les entrées de plans clos. Idempotent. */
function inscrirePlan(champs = {}) {
  const r = lirePlansEnCours();
  if (r.erreur) throw new EchecEcriture('registre des plans', r.erreur);
  const entrees = r.entrees.filter((e) => e.plan === plan || !indexDe(e.plan)?.clos);
  const i = entrees.findIndex((e) => e.plan === plan);
  const avant = JSON.stringify(r.entrees);
  if (i < 0) entrees.push({ plan, depuis: aujourdhui(), ...champs });
  else entrees[i] = { ...entrees[i], ...champs };
  if (JSON.stringify(entrees) !== avant) ecrirePlansEnCours(entrees);
}

function desinscrirePlan() {
  const r = lirePlansEnCours();
  if (r.erreur || !r.entrees.some((e) => e.plan === plan)) return;
  ecrirePlansEnCours(r.entrees.filter((e) => e.plan !== plan));
}

const numeroDePlan = (p) => Number(p.slice(1));

/** Autres plans commencés dans ce dossier : une entrée du registre (plan non clos), ou des commits de tâche
 * `Plan: P<a>/S<k>/T<m>` d'un plan non clos qui a encore des sessions non cochées. `[{ plan, motif }]`. */
function autresPlansCommences(entrees, refs) {
  const autres = [];
  const vus = new Set([plan]);
  for (const e of entrees) {
    if (vus.has(e.plan)) continue;
    const i = indexDe(e.plan);
    if (!i || i.clos) continue;
    vus.add(e.plan);
    autres.push({ plan: e.plan, motif: e.copie ? `en copie dans ${e.copie}` : `commencé ici le ${e.depuis ?? '?'}` });
  }
  const commites = [...new Set([...refs].map((r) => r.split('/')[0]))].sort((a, b) => numeroDePlan(a) - numeroDePlan(b));
  for (const p of commites) {
    if (vus.has(p)) continue;
    const i = indexDe(p);
    if (!i || i.clos || i.sessions.every((s) => s.coche)) continue;
    vus.add(p);
    autres.push({ plan: p, motif: 'commits de tâche, sessions non cochées' });
  }
  return autres;
}

/** Ce qui rend une copie de plan impossible depuis ce dossier, ou `null`. */
function copieImpossible() {
  const principal = racineDepot();
  if (!principal) return 'racine du dépôt introuvable';
  // `.git` du dossier principal en fichier (dossier Git déplacé) : hooks et outil Agent y refusent une copie liée.
  if (!estDossierGit(principal)) {
    return `le \`.git\` du dossier principal est un fichier (dossier Git déplacé) : une copie de plan n'y fonctionnerait pas (hooks et outil Agent y refusent) — \`node ${dirname(cheminScript())}/rapatrier-git.mjs --appliquer ${affiche(principal)}\` le rapatrie, puis relance le moteur`;
  }
  // Dépôt source (sonde P22/S2 M6) : la copie ne charge le plugin que par `.claude/settings.local.json`, copié.
  if (estDepotSource() && !existsSync(join(principal, '.claude', 'settings.local.json'))) {
    return 'dépôt source : sans `.claude/settings.local.json` dans le dossier principal, la copie n\'aurait ni hooks ni skills du workflow (sonde P22/S2 M6) — installer le plugin en local (`claude plugin install workflow@templates --scope local`), puis relancer';
  }
  return null;
}

/** Question `second-plan` (avant le premier `lancer` du plan dans ce dossier), ou `null`. Jamais dans une copie de
 * plan (elle est dédiée à son plan), jamais pour un plan déjà commencé ici (entrée du registre — réponse `ici`
 * comprise —, commit de tâche, session cochée, vague en vol). */
function questionSecondPlan(sortie) {
  if (planDeLaBranche(brancheCourante())) return null;
  const r = lirePlansEnCours();
  if (r.erreur) return null; // l'assemblage l'a déjà rendue en erreur nommée
  if (r.entrees.some((e) => e.plan === plan)) return null;
  const refs = refsCommitees();
  if ([...refs].some((ref) => ref.startsWith(`${plan}/`)) || sortie.sessions.some((s) => s.coche) || sortie.vagueEnCours) return null;
  const autres = autresPlansCommences(r.entrees, refs);
  if (autres.length === 0) return null;
  const impossible = copieImpossible();
  return {
    action: 'question',
    motif: `${autres.map((a) => `${a.plan} (${a.motif})`).join(', ')} : ${autres.length > 1 ? 'd\'autres plans sont commencés' : 'un autre plan est commencé'} dans ce dossier, ${plan} n'y a jamais été lancé`,
    options: {
      source: 'second-plan',
      autres: autres.map((a) => a.plan),
      dossier: affiche(dossierCopieDePlan()),
      ...(impossible ? { copieImpossible: impossible } : {}),
    },
  };
}

/** Ce que le dépôt connaît de la copie de CE plan : branche locale, branche distante, copie enregistrée. */
function etatCopieDePlan() {
  const b = brancheDuPlan(plan);
  return {
    branche: refExiste(`refs/heads/${b}`),
    distante: refExiste(`refs/remotes/origin/${b}`),
    copie: copiesDuDepot().find((c) => c.branche === b)?.chemin ?? null,
  };
}

/** Avant toute décision : `null` (le plan se déroule dans ce dossier), `{ action }` (question `mauvaise-copie` : ce
 * dossier est la copie d'un AUTRE plan), ou `{ copieDuPlan }` (le plan a une copie ou une branche : il s'exécute
 * là-bas, jamais ici — jamais deux fois le même plan). Un plan clos dans ce dossier n'est pas renvoyé (S5). */
function aiguillageCopie() {
  const courante = brancheCourante();
  const planCopie = planDeLaBranche(courante);
  if (planCopie === plan) return null;
  if (planCopie) {
    return {
      action: 'question',
      motif: `ce dossier est la copie de ${planCopie} (branche ${courante}) : ${plan} ne s'y exécute pas`,
      options: { source: 'mauvaise-copie', planCopie, principal: affiche(racineDepot() ?? RACINE) },
    };
  }
  const etatCopie = etatCopieDePlan();
  if (!etatCopie.branche && !etatCopie.distante && !etatCopie.copie) return null;
  // Un plan clos — ici, ou sur `origin/main` quand ce dossier n'a pas encore récupéré la clôture faite dans sa copie
  // (P22/S5/T9) — n'est jamais renvoyé vers sa copie : elle ne serait pas recréée pour rien.
  if (indexDe(plan)?.clos || indexSurMain(plan)?.clos) return null;
  return { copieDuPlan: etatCopie };
}

function dossierCopieDePlan() {
  const principal = resolve(racineDepot() ?? RACINE);
  return join(dirname(principal), `${basename(principal)}-${plan}`);
}

/** La branche d'intégration d'où part la copie : `origin/main` à jour (fetch), à défaut ce qui existe. */
function baseDeCopie() {
  for (const r of ['refs/remotes/origin/main', 'refs/heads/main', 'refs/remotes/origin/master', 'refs/heads/master']) {
    if (refExiste(r)) return r.replace(/^refs\/(remotes|heads)\//, '');
  }
  return 'HEAD';
}

/** Fichiers hors git à fournir à la copie : `.claude/settings.local.json` (sans lui, ni plugin ni mod actif dans la
 * copie, sonde M6), puis ceux que liste `.claude/copie-plan.json` (facultatif, suivi : `{ "copier": [...] }`). */
function fichiersACopier(principal) {
  const liste = existsSync(join(principal, '.claude', 'settings.local.json')) ? ['.claude/settings.local.json'] : [];
  const cfg = join(principal, '.claude', 'copie-plan.json');
  if (!existsSync(cfg)) return liste;
  let copier;
  try {
    copier = JSON.parse(readFileSync(cfg, 'utf8')).copier;
  } catch (e) {
    throw new EchecEcriture('.claude/copie-plan.json', `illisible (${brefErreur(e)}) : \`{ "copier": ["<chemin relatif>", …] }\` attendu`);
  }
  if (copier === undefined) return liste;
  if (!Array.isArray(copier)) throw new EchecEcriture('.claude/copie-plan.json', '`copier` doit être une liste de chemins relatifs');
  for (const brut of copier) {
    const rel = String(brut ?? '').replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split('/').includes('..')) {
      throw new EchecEcriture('.claude/copie-plan.json', `entrée refusée « ${brut} » : un chemin relatif au projet, sans « .. », est attendu`);
    }
    if (!liste.includes(rel)) liste.push(rel);
  }
  return liste;
}

/** Crée — ou reprend — la copie de CE plan, chaque étape faite seulement si son effet manque : `git fetch` ; branche
 * `plan/P<n>` depuis `origin/main` (ou depuis `origin/plan/P<n>` s'il existe) ; worktree frère ; `git push -u
 * origin plan/P<n>` ; fichiers locaux copiés. Un appel interrompu (push hors ligne…) se reprend au suivant. Inscrit la
 * copie dans le registre du dossier principal. Rend le dossier de la copie. */
function creerCopieDePlan(decrire) {
  const b = brancheDuPlan(plan);
  const principal = racineDepot();
  if (!principal) throw new EchecEcriture('copie de plan', 'racine du dépôt introuvable');
  const origine = distantOrigin();
  if (origine) {
    // Hors ligne : la création continue depuis les références locales ; le push manqué sera repris.
    try { gitStrict(['fetch', '--quiet', 'origin'], DELAI_RESEAU_MS); } catch (e) {
      if (!(e instanceof EchecEcriture)) throw e;
      decrire(`copie de ${plan} : git fetch impossible (${e.detail}) — création depuis les références locales`);
    }
  }
  if (!refExiste(`refs/heads/${b}`)) {
    if (refExiste(`refs/remotes/origin/${b}`)) {
      gitStrict(['branch', '--track', b, `origin/${b}`]);
      decrire(`copie de ${plan} : branche ${b} recréée depuis origin/${b}`);
    } else {
      const base = baseDeCopie();
      // `--no-track` : partie de `origin/main`, la branche le suivrait (sonde M3) ; son amont est posé par le push.
      gitStrict(['branch', '--no-track', b, base]);
      decrire(`copie de ${plan} : branche ${b} créée depuis ${base}`);
    }
  }
  let dossier = copiesDuDepot().find((c) => c.branche === b)?.chemin ?? null;
  if (dossier) {
    dossier = resolve(dossier);
  } else {
    dossier = dossierCopieDePlan();
    if (existsSync(dossier) && readdirSync(dossier).length > 0) {
      throw new EchecEcriture('copie de plan', `le dossier ${affiche(dossier)} existe déjà et n'est pas la copie de ${plan} : le déplacer ou le retirer, puis relancer`);
    }
    gitStrict(['worktree', 'add', '--quiet', dossier, b]);
    decrire(`copie de ${plan} : dossier ${affiche(dossier)} créé (git worktree add, branche ${b})`);
  }
  if (origine) {
    const amont = git('rev-parse', '--abbrev-ref', '--symbolic-full-name', `${b}@{upstream}`);
    if (!refExiste(`refs/remotes/origin/${b}`) || amont !== `origin/${b}`) {
      gitStrict(['push', '--quiet', '-u', 'origin', `${b}:${b}`], DELAI_RESEAU_MS);
      decrire(`copie de ${plan} : branche ${b} poussée, amont origin/${b}`);
    }
  }
  for (const rel of fichiersACopier(principal)) {
    const dst = join(dossier, rel);
    if (existsSync(dst)) continue;
    const src = join(principal, rel);
    if (!existsSync(src)) {
      decrire(`copie de ${plan} : ${rel} listé dans .claude/copie-plan.json mais absent du dossier principal — non copié`);
      continue;
    }
    try {
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(src, dst, { recursive: true });
    } catch (e) {
      throw new EchecEcriture('copie de plan', `${rel} non copié (${brefErreur(e)})`);
    }
    decrire(`copie de ${plan} : ${rel} copié du dossier principal`);
  }
  inscrirePlan({ copie: affiche(dossier) });
  return dossier;
}

/** Ce qui vit hors git dans le dossier principal et manque à la copie (sonde M7c) : premier niveau de `git status
 * --ignored`, sans ce que le workflow écrit lui-même. Au plus douze, puis le compte. */
function horsGitAbsents(copie) {
  const principal = racineDepot() ?? RACINE;
  const sortie = gitBrut('-C', principal, 'status', '--porcelain', '-z', '--ignored', '--untracked-files=normal');
  if (sortie === null) return ['(`git status` du dossier principal a échoué)'];
  const propres = ['.claude/n0/', '.claude/worktrees/', '.claude/vague/', FICHIER_VAGUE_REL, FICHIER_PLANS_REL, JOURNAL_MODELES];
  const absents = [];
  for (const e of sortie.split('\0').filter(Boolean)) {
    if (!e.startsWith('?? ') && !e.startsWith('!! ')) continue;
    const rel = e.slice(3);
    if (propres.some((p) => rel === p || (p.endsWith('/') && rel.startsWith(p)))) continue;
    if (!existsSync(join(copie, rel))) absents.push(rel);
  }
  absents.sort();
  return absents.length > 12 ? [...absents.slice(0, 12), `… et ${absents.length - 12} autre(s)`] : absents;
}

/** L'action `ouvrir-copie` : le plan s'exécute dans `dossier`. `aRecreer` : la branche existe, pas la copie (lecture
 * seule — `--appliquer` la recrée). */
function actionOuvrirCopie(dossier, { aRecreer = false } = {}) {
  return {
    action: 'ouvrir-copie',
    plan,
    dossier: affiche(dossier),
    branche: brancheDuPlan(plan),
    ...(aRecreer ? { aRecreer: true } : { manquants: horsGitAbsents(dossier) }),
    ...(estDepotSource() ? { depotSource: true } : {}),
  };
}

/** Suivi commun (P22/S3/T5) : `{ decision: 'ecrire'|'reporter', motif }`. `reporter` dans une copie de plan, et
 * dans tout dossier du dépôt tant qu'une copie de plan existe (`git worktree list`) — réponse de l'utilisateur au
 * cadrage de P22 : aucun plan n'écrit les fichiers de suivi communs avant sa clôture, sinon chaque clôture
 * fusionnerait en conflit sur `STATUS.md`. */
function suiviCommun() {
  const courante = brancheCourante();
  if (planDeLaBranche(courante)) {
    return { decision: 'reporter', motif: `copie de plan (branche ${courante}) : le suivi commun s'écrit à la clôture du plan, sur main` };
  }
  const copies = copiesDuDepot().filter((c) => planDeLaBranche(c.branche));
  if (copies.length > 0) {
    return { decision: 'reporter', motif: `copie de plan dans le dépôt (${copies.map((c) => `${c.branche} : ${affiche(c.chemin)}`).join(', ')}) : aucun plan n'écrit le suivi commun avant sa clôture` };
  }
  return { decision: 'ecrire', motif: 'aucune copie de plan dans le dépôt' };
}

/** La consigne du suivi reporté : pour l'annonce de `lancer` (`sessions`), ou pour le prompt d'une session de vague
 * parallèle — qui, elle, ne coche pas l'index (le moteur le fait à la collecte) : la phrase sur l'index n'y est pas. */
function consigneSuiviReporte(motif, { sessions = false } = {}) {
  const fichiers = '`TASKS.md`, ni `STATUS.md`, ni `VALIDATION.md`, ni `ROADMAP.md`, ni `PROJECT_BRIEF.md`, ni version, ni `CHANGELOG.md`';
  return sessions
    ? `Suivi commun reporté (${motif}) : les sessions n'écrivent ni ${fichiers} — ils s'écrivent à la clôture du plan ; l'index du plan et chaque \`S<k>.md\` s'écrivent normalement.`
    : `Suivi commun reporté (${motif}) : n'écris ni ${fichiers} — ils s'écrivent à la clôture du plan.`;
}

// ── Sortie ───────────────────────────────────────────────────────────────────────────────────────────
if (optSuiviCommun) {
  // Geste hors plan (P22/S3/T5) : lecture seule. `ecrire` ou `reporter`, avec son motif.
  const s = suiviCommun();
  process.stdout.write(json ? JSON.stringify({ suiviCommun: s.decision, motif: s.motif }, null, 2) + '\n' : `${s.decision} — ${s.motif}\n`);
  process.exit(0);
}

if (optRetirerCopies) {
  // Geste hors plan (P22/S1/T2) : le balayage seul, aucun commit. 0 : aucun dossier ne reste ; 1 : il en reste.
  const b = balayerCopies();
  const ecrire = (l) => process.stdout.write(`${l}\n`);
  if (b.lignes.length === 0) ecrire('aucun reste de copie de session à retirer');
  for (const l of b.lignes) ecrire(l);
  ecrire(`${b.retirees.length} dossier(s) retiré(s), ${b.restantes.length} dossier(s) restant(s)${b.restantes.length > 0 ? ` : ${b.restantes.join(', ')}` : ''}`);
  process.exit(b.restantes.length > 0 ? 1 : 0);
}

if (appliquer) {
  const r = appliquerPlan();
  if (r.erreur) {
    console.error(`prochaine-action: ${r.erreur}`);
    process.exit(2);
  }
  ecrireSortie(completerAction(r.action, r.sortie), r.appliques);
  process.exit(0);
}

// Copie de plan (P22/S3), avant toute décision : même aiguillage que sous `--appliquer`, sans rien créer. `--etat`
// (diagnostic) lit l'état du dossier courant quoi qu'il en soit.
const aiguillageLecture = etat ? null : aiguillageCopie();
if (aiguillageLecture?.action) {
  ecrireSortie(completerAction(aiguillageLecture, null), []);
  process.exit(0);
}
if (aiguillageLecture?.copieDuPlan) {
  const c = aiguillageLecture.copieDuPlan;
  ecrireSortie(completerAction(c.copie ? actionOuvrirCopie(c.copie) : actionOuvrirCopie(dossierCopieDePlan(), { aRecreer: true }), null), []);
  process.exit(0);
}

const assemblage = assembler();
if (assemblage.erreur) {
  console.error(`prochaine-action: ${assemblage.erreur}`);
  process.exit(2);
}
if (assemblage.partiel) {
  ecrireSortie(completerAction(assemblage.partiel, null), []);
  process.exit(0);
}

if (etat) {
  process.stdout.write(JSON.stringify(assemblage.sortie, null, 2) + '\n');
  process.exit(0);
}

ecrireSortie(completerAction(prochaineAction(assemblage.sortie), assemblage.sortie), []);
process.exit(0);

// Utilitaires communs aux hooks du workflow Templates.
// Aucune dépendance externe (pas de jq, pas de npm install).

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve } from 'node:path';
import { analyserIndex } from '../bin/lire-index.mjs';

const ICI = dirname(fileURLToPath(import.meta.url));

export function lirePlafonds() {
  return JSON.parse(readFileSync(join(ICI, 'plafonds.json'), 'utf8'));
}

/** Lit le JSON envoyé sur stdin par Claude Code. Renvoie {} si vide/illisible. */
export async function lireEntree() {
  const morceaux = [];
  for await (const m of process.stdin) morceaux.push(m);
  try {
    return JSON.parse(Buffer.concat(morceaux).toString('utf8') || '{}');
  } catch {
    return {};
  }
}

/** Répertoire du projet : celui fourni par le hook, sinon le cwd du process. */
export function repertoireProjet(entree) {
  return entree.cwd || entree.project_dir || process.cwd();
}

/** Sortie brute de git (non trimée) — indispensable pour --porcelain, dont la 1re colonne est un espace. */
export function gitBrut(cwd, ...args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 256 * 1024 * 1024, // défaut Node : 1 Mo, et `ENOBUFS` rend `null` (constat 2026-12-20)
    });
  } catch {
    return null;
  }
}

export function git(cwd, ...args) {
  const sortie = gitBrut(cwd, ...args);
  return sortie === null ? null : sortie.trim();
}

export function estUnDepot(cwd) {
  return git(cwd, 'rev-parse', '--is-inside-work-tree') === 'true';
}

/** Rafraîchit les refs de suivi, sous plafond de temps strict.
 *
 *  Sans `fetch`, `origin/main` vaut ce qu'en disait la dernière synchronisation : un clone laissé de
 *  côté se croit à jour indéfiniment. Mais le hook qui appelle ceci porte aussi l'injection de
 *  CLAUDE-BASE.md, et un remote injoignable ne doit jamais coûter les règles de la session — d'où le
 *  plafond de 6 s, tenu à l'intérieur des 15 s du hook (démarrage node + appels git locaux compris)
 *  pour n'obliger à retoucher aucun `settings.json` de projet. Échec (hors ligne, pas de remote,
 *  dépassement) : la comparaison qui suit portera sur une référence peut-être périmée, jamais sur
 *  une erreur. */
export function recupererAmont(cwd, plafondMs = 6000) {
  try {
    execFileSync('git', ['fetch', '--quiet'], {
      cwd,
      stdio: ['ignore', 'ignore', 'ignore'],
      windowsHide: true,
      timeout: plafondMs,
    });
    return true;
  } catch {
    return false;
  }
}

export function aUnRemote(cwd) {
  return Boolean(git(cwd, 'remote'));
}

/** Branche courante, ou `null` si HEAD est détachée. */
export function brancheCourante(cwd) {
  const branche = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');
  return branche && branche !== 'HEAD' ? branche : null;
}

/** Branche d'intégration du dépôt : celle que désigne `origin/HEAD`, `main` à défaut.
 *
 *  Lue, jamais supposée : un dépôt hérité peut encore intégrer sur `master`. Le repli sur `main`
 *  ne sert que si `origin/HEAD` n'a jamais été résolu localement. */
export function brancheParDefaut(cwd) {
  const ref = git(cwd, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  return ref ? ref.replace(/^origin\//, '') : 'main';
}

/** Position par rapport à la branche amont : `{amont, retard, avance}`.
 *
 *  `null` dès qu'il n'y a pas d'amont — dépôt sans remote, branche non suivie, HEAD détachée. Le
 *  contrôle est alors sans objet : quatre des dépôts d'ici n'ont aucun remote, et un silence y vaut
 *  mieux qu'un rappel qu'on ne peut pas satisfaire. */
export function etatAmont(cwd) {
  const amont = git(cwd, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  if (!amont) return null;
  // `--left-right --count` sur A...B : commits de A absents de B, puis de B absents de A.
  const comptes = git(cwd, 'rev-list', '--left-right', '--count', `${amont}...HEAD`);
  if (!comptes) return null;
  const [retard, avance] = comptes.split(/\s+/).map(Number);
  if (!Number.isFinite(retard) || !Number.isFinite(avance)) return null;
  return { amont, retard, avance };
}

/** Fichiers modifiés/ajoutés/supprimés dans l'arbre de travail (chemins relatifs, / comme séparateur). */
export function fichiersModifies(cwd) {
  const sortie = gitBrut(cwd, 'status', '--porcelain');
  if (!sortie) return [];
  return sortie
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.length > 3)
    // Format porcelain v1 : 2 caractères de statut, un espace, puis le chemin.
    .map((l) => l.slice(2).trim())
    .map((f) => (f.includes(' -> ') ? f.split(' -> ')[1] : f))
    .map((f) => f.replace(/^"|"$/g, '').replaceAll('\\', '/'));
}

/** Fichiers SUIVIS modifiés (staged ou non, modifiés/supprimés/renommés) — exclut les entrées `??`
 *  (nouveaux fichiers jamais suivis). Un fichier tout juste créé n'a jamais existé côté remote : ce
 *  n'est pas le manquement que vise la gate de push (C3, `WORKFLOW.md` §4b), seul un fichier déjà
 *  suivi et modifié sans être commité l'est. */
export function fichiersSuivisModifies(cwd) {
  const sortie = gitBrut(cwd, 'status', '--porcelain');
  if (!sortie) return [];
  return sortie
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.length > 3 && !l.startsWith('??'))
    .map((l) => l.slice(2).trim())
    .map((f) => (f.includes(' -> ') ? f.split(' -> ')[1] : f))
    .map((f) => f.replace(/^"|"$/g, '').replaceAll('\\', '/'));
}

export function nbLignes(chemin) {
  if (!existsSync(chemin)) return null;
  const contenu = readFileSync(chemin, 'utf8');
  if (contenu === '') return 0;
  const lignes = contenu.split('\n');
  // Un fichier bien formé se termine par \n : le dernier élément du split est alors la chaîne
  // vide APRÈS ce \n, pas une ligne. Le compter rendait le plafond effectif `plafond - 1`, et
  // /purge-contexte insatisfiable — la skill recompte avec wc -l, qui lui ne le compte pas.
  // Symptôme observé : 5 fichiers pile au plafond signalés en dépassement à chaque session.
  if (lignes[lignes.length - 1] === '') lignes.pop();
  return lignes.length;
}

/** Résout un motif de plafond à segments `<…>` (ex. `plans/P<n>/S<k>.echec.md`, un `<…>` par
 *  segment de chemin, jamais de `/` à l'intérieur) contre les fichiers RÉELS sous `cwd`. Jusqu'ici
 *  la seule clé motif de `plafonds.json` ne matchait jamais rien : `depassements()` faisait
 *  `join(cwd, fichier)` sur le motif LITTÉRAL (`_comment_echec` de `plafonds.json`, T2/P10/S1).
 *  Dossier absent ou illisible à un niveau → cette branche rend simplement aucun chemin, jamais une
 *  exception (même tolérance que le reste de ce fichier). */
function resoudreMotif(cwd, motif) {
  let chemins = [''];
  for (const segment of motif.split('/')) {
    const suivants = [];
    if (segment.includes('<')) {
      const regex = new RegExp(
        '^' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/<[^>]+>/g, '[^/]+') + '$'
      );
      for (const base of chemins) {
        let entrees;
        try {
          entrees = readdirSync(join(cwd, base));
        } catch {
          continue;
        }
        for (const entree of entrees) {
          if (regex.test(entree)) suivants.push(base ? `${base}/${entree}` : entree);
        }
      }
    } else {
      for (const base of chemins) suivants.push(base ? `${base}/${segment}` : segment);
    }
    chemins = suivants;
  }
  return chemins;
}

/** Fichiers de contexte dépassant leur plafond. Renvoie [{fichier, lignes, plafond}]. */
export function depassements(cwd) {
  const { plafonds } = lirePlafonds();
  const resultats = [];
  for (const [motif, plafond] of Object.entries(plafonds)) {
    const chemins = motif.includes('<') ? resoudreMotif(cwd, motif) : [motif];
    for (const chemin of chemins) {
      const n = nbLignes(join(cwd, chemin));
      if (n !== null && n > plafond) resultats.push({ fichier: chemin, lignes: n, plafond });
    }
  }
  return resultats;
}

/** true si le fichier appartient au contexte/suivi (par opposition au code applicatif). */
export function estFichierDeSuivi(chemin, fichiersDeSuivi) {
  const base = chemin.split('/').pop();
  return fichiersDeSuivi.includes(base) || chemin.startsWith('plans/');
}

/** Vrai si le cwd est un worktree LIÉ, et non l'arbre principal du dépôt. */
export function worktreeLie(cwd) {
  const propre = git(cwd, 'rev-parse', '--path-format=absolute', '--git-dir');
  const commun = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return Boolean(propre && commun && resolve(propre) !== resolve(commun));
}

/** Racine de l'arbre de travail principal du dépôt — même appelé depuis un worktree lié, même
 *  quand `.git` y est un FICHIER (gitdir déplacé, cas de ~20 projets depuis le 2026-09-15,
 *  `docs/decisions/2026-09-24-revue-finale-et-regime-pro.md` point 1). `null` si elle ne peut pas
 *  être établie avec certitude — jamais une racine devinée : ce sont les hooks qui traduisent
 *  ce `null` en refus par défaut (`racineIntrouvable`), pas cette fonction.
 *
 *  - Hors worktree lié (arbre principal, `.git` dossier OU fichier) : `--show-toplevel` suffit,
 *    et résout correctement le cas du gitdir déplacé (contrairement à `dirname(--git-common-dir)`,
 *    qui rendait `C:/Users/Kovu/.gitdirs` — la cause des 6 incidents « commit sous verrou »).
 *  - Worktree lié d'un dépôt classique (`--git-common-dir` se termine par `.git`, un dossier) :
 *    `dirname(commun)` reste juste, inchangé.
 *  - Worktree lié d'un dépôt à `.git` déplacé : sondé le 2026-09-24 (plans/P10/S1.md) — les
 *    gitdirs n'ont pas de `core.worktree`, et `git worktree list --porcelain` y rend en première
 *    entrée le gitdir lui-même, jamais l'arbre principal. Aucune détection fiable : `null`.
 *  - Pas un dépôt du tout : comportement historique inchangé (rend `cwd`) — un `cwd` qui n'est pas
 *    sous git n'est pas le cas ambigu que cette fonction refuse par défaut, seul un dépôt existant
 *    dont la racine ne peut pas être établie l'est. */
export function racineDepot(cwd) {
  if (!estUnDepot(cwd)) return cwd;
  if (!worktreeLie(cwd)) {
    return git(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel');
  }
  const commun = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!commun) return null;
  if (basename(commun) === '.git') return dirname(commun);
  return null;
}

/** Vrai si `racineDepot` ne peut pas établir la racine (worktree lié d'un dépôt à `.git`
 *  déplacé) : une racine inconnue ne peut rien garantir, donc refus par défaut de commit et de push
 *  (`pretooluse-git.mjs`, décision du 2026-09-24, point 1), hooks de fin et d'ouverture de session
 *  muets sur ce qui suppose un dépôt lisible. */
export function racineIntrouvable(cwd) {
  return racineDepot(cwd) === null;
}

// ── Copie de plan (P22) ───────────────────────────────────────────────────────────────────────────
// Un plan lancé pendant qu'un autre tourne s'exécute dans un worktree frère sur la branche
// `plan/P<n>` (`docs/decisions/2026-12-09-plans-en-parallele-une-copie-par-plan.md`). `racineDepot`
// y rend le dossier PRINCIPAL (sonde `docs/analyses/2026-12-09-sonde-copie-de-plan.md`, M1) : son sens
// ne change pas — il vaut pour les copies de SESSION (`.claude/worktrees/agent-*`). Ce qui concerne la
// copie elle-même passe par les fonctions ci-dessous.

/** Racine de l'arbre de travail du dossier COURANT (`--show-toplevel`), copie de plan comprise —
 *  contrairement à `racineDepot`, qui rend le dossier principal. `null` hors dépôt. */
export function racineArbre(cwd) {
  return git(cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel') || null;
}

/** `{ plan: 'P<n>', branche: 'plan/P<n>' }` si `cwd` est une copie de plan : un worktree LIÉ, de racine
 *  connue, sur la branche `plan/P<n>`. Un dépôt ordinaire qui se trouve sur une branche de ce nom n'en
 *  est pas une (c'est le dossier principal : l'avertissement de branche y reste juste). `null` sinon. */
export function copieDePlan(cwd) {
  if (!estUnDepot(cwd) || !worktreeLie(cwd) || racineDepot(cwd) === null) return null;
  const branche = brancheCourante(cwd);
  const m = /^plan\/(P\d+)$/.exec(branche ?? '');
  return m ? { plan: m[1], branche } : null;
}

/** Racine où lire/écrire le suivi du plan de CE dossier : la copie elle-même quand c'est une copie de
 *  plan, sinon `racineDepot` (copies de session et dossier principal inchangés). `null` si introuvable. */
export function racineDuPlan(cwd) {
  return copieDePlan(cwd) ? racineArbre(cwd) : racineDepot(cwd);
}

/** Branches de plan connues du dépôt : `Map<'P<n>', ref>` (locale d'abord, sinon `origin/plan/P<n>`). */
export function branchesDePlan(cwd) {
  const sortie = git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/heads/plan', 'refs/remotes/origin/plan') || '';
  const branches = new Map();
  for (const ref of sortie.split('\n').map((l) => l.trim())) {
    const m = /^refs\/(heads|remotes\/origin)\/plan\/(P\d+)$/.exec(ref);
    if (!m) continue;
    if (m[1] === 'heads' || !branches.has(m[2])) branches.set(m[2], ref);
  }
  return branches;
}

/** Copies de plan vivantes (`git worktree list --porcelain`, branche `plan/P<n>`, dossier présent) :
 *  `[{ plan, branche, dossier }]`. Jamais d'exception. */
export function copiesDePlan(cwd) {
  const sortie = gitBrut(cwd, 'worktree', 'list', '--porcelain');
  if (!sortie) return [];
  const copies = [];
  for (const bloc of sortie.split(/\r?\n\r?\n/)) {
    const dossier = /^worktree (.+)$/m.exec(bloc)?.[1]?.trim();
    const branche = /^branch refs\/heads\/(plan\/P\d+)$/m.exec(bloc)?.[1];
    if (!dossier || !branche || /^prunable/m.test(bloc) || !existsSync(dossier)) continue;
    copies.push({ plan: branche.slice('plan/'.length), branche, dossier });
  }
  return copies;
}

/** Le plan porte-t-il `Clos :` sur la branche d'intégration DISTANTE (`origin/main`) ? C'est ce qui dit
 *  qu'une copie de plan a fini son œuvre et n'attend plus que son retrait. `false` au moindre doute. */
export function planClosSurIntegration(cwd, plan) {
  const contenu = git(cwd, 'show', `origin/${brancheParDefaut(cwd)}:plans/${plan}/index.md`);
  return contenu ? Boolean(analyserIndex(contenu).aLigneClos) : false;
}

/** Position de HEAD par rapport à `origin/plan/P<n>` : même forme que `etatAmont`, mais sur la branche
 *  du plan et non sur l'amont configuré — une copie créée depuis `origin/main` garde celui-ci comme
 *  amont tant qu'aucun `push -u` n'a eu lieu (sonde M3.4). `null` si la ref distante n'existe pas. */
export function etatAmontPlan(cwd, branche) {
  const amont = `origin/${branche}`;
  if (git(cwd, 'rev-parse', '--verify', '-q', `refs/remotes/${amont}`) === null) return null;
  const comptes = git(cwd, 'rev-list', '--left-right', '--count', `${amont}...HEAD`);
  if (!comptes) return null;
  const [retard, avance] = comptes.split(/\s+/).map(Number);
  if (!Number.isFinite(retard) || !Number.isFinite(avance)) return null;
  return { amont, retard, avance };
}

/** Marqueur temporaire propre à une session (garde anti-boucle du Stop, repère HEAD du
 *  SessionStart). Même clé pour les deux hooks : c'est ce qui les relie d'un bout à l'autre. */
export function repereSession(entree, cwd, suffixe) {
  const dossier = join(tmpdir(), 'claude-hooks-templates');
  const cle = (entree.session_id || cwd).replace(/[^\w-]/g, '_');
  return { dossier, chemin: join(dossier, `${cle}.${suffixe}`) };
}

/** Sessions de plan ayant commité du CODE dans `depuis..HEAD` sans laisser trace de leur revue.
 *
 *  Le dépôt de la revue est inconditionnel (`Bloquant : 0` quand il n'y a rien à dire) : tant que le
 *  plan est ouvert, un `plans/P<n>/S<k>.revue.md` absent ne peut signifier qu'une chose — la revue
 *  n'a pas tourné. C'est le mode d'échec qui a emporté toutes les revues d'un plan entier
 *  (`docs/decisions/2026-09-07-revue-orpheline.md`), sans que rien ne le rende visible.
 *
 *  Mais le fichier est transitoire : le tri de clôture le verse dans `TASKS.md` puis le supprime
 *  (`/fin-de-tache`, Relecture). Une session qui clôt un plan voyait donc ses propres revues — faites,
 *  puis rangées dans les règles — signalées comme manquantes : sur disque, « consommée au tri » et
 *  « jamais lancée » sont le même vide. Désormais `.revue.md` est COMMITÉ (C3) : la preuve qu'une
 *  revue a existé n'est plus un repère `Revues:` déclaré à la main au tri, mais git lui-même —
 *  `git log --diff-filter=A -- plans/P<n>/S<k>.revue.md` retrouve le commit qui l'a ajoutée, que le
 *  fichier soit encore présent ou déjà supprimé par le tri. `--diff-filter=A` ne matche que la
 *  création : une suppression ultérieure ne referait jamais apparaître le faux positif que le
 *  repère `Revues:` existait pour éviter.
 *
 *  `debut` (ms, heure du repère) écarte les commits **tirés** par un `git pull` : ils entrent dans
 *  `depuis..HEAD` sans être de cette session (incident Templates 2026-10-06, deux fois). Une avance
 *  rapide garde leur date de commit d'origine, un `pull --rebase` ne redate que les commits locaux
 *  — ceux de la session. Reste compté : un commit fait par une autre session PENDANT celle-ci.
 *
 *  Fail-open partout : repère illisible, `git` en échec, aucun repère `Plan:` → tableau vide. Ce
 *  contrôle signale un manque, il n'invente jamais une session. */
export function revuesManquantes(cwd, depuis, debut = null) {
  if (!depuis) return [];
  const { fichiersDeSuivi } = lirePlafonds();

  // Commits de la session : ceux de `depuis..HEAD`, moins les tirés (date de commit antérieure au
  // repère, une minute de marge pour l'horloge).
  const commits = (git(cwd, 'log', '--format=%H %ct', `${depuis}..HEAD`) || '')
    .split('\n')
    .map((l) => l.trim().split(' '))
    .filter(([sha, ct]) => sha && (debut === null || Number(ct) * 1000 >= debut - 60000))
    .map(([sha]) => sha);
  if (commits.length === 0) return [];

  const changes = commits
    .flatMap((sha) => (git(cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha) || '').split('\n'))
    .map((f) => f.trim().replaceAll('\\', '/'))
    .filter(Boolean);
  // Une session dont les commits ne portent que du suivi (bilan, statuts) n'a pas produit de code :
  // rien à relire, pas de revue attendue.
  const code = changes.filter((f) => !estFichierDeSuivi(f, fichiersDeSuivi) && !f.startsWith('.claude/'));
  if (code.length === 0) return [];

  // Racine introuvable (worktree lié d'un dépôt à `.git` déplacé) : rien à signaler, jamais une
  // exception — ce contrôle appartient à l'arbre principal, pas à un worktree qui ne devrait de
  // toute façon pas exister sous une vague (`racineIntrouvable` fait déjà refuser commit/push).
  // Dans une copie de plan, la fiche d'échec d'une session de la copie y est écrite : on lit la copie,
  // pas le dossier principal (`racineDuPlan`). Les commits comptés sont déjà ceux de la branche
  // (`depuis..HEAD`, HEAD de la copie).
  const racine = racineDuPlan(cwd);
  if (racine === null) return [];

  const messages = commits.map((sha) => git(cwd, 'log', '-1', '--format=%B', sha) || '').join('\n');
  const refs = new Set();
  for (const m of messages.matchAll(/Plan:\s*(P\d+)\/(S[A-Za-z0-9_-]+)\//g)) refs.add(`${m[1]}/${m[2]}`);

  const toutes = toutesLesSessions(cwd);
  const manquantes = [];
  for (const ref of refs) {
    const [plan, session] = ref.split('/');
    const dossier = join(racine, 'plans', plan);
    // Un `.echec.md` dispense de revue : la session n'a pas livré, elle a passé la main.
    if (existsSync(join(dossier, `${session}.echec.md`))) continue;
    // Une session `low` n'est jamais relue (C7, relecteur-session.md « Sessions à sauter ») —
    // exemptée ici, au seul endroit qui décide quoi relire pour ce hook (T2, P10/S1), plutôt que
    // de réclamer une revue que personne ne relira.
    const entree = toutes.find((s) => s.plan === plan && s.session === session);
    if (entree && entree.effort === 'low') continue;
    const cheminRevue = `plans/${plan}/${session}.revue.md`;
    const ajoutee = git(cwd, 'log', '--diff-filter=A', '--format=%H', '--', cheminRevue);
    if (ajoutee) {
      const dernier = git(cwd, 'log', '-1', '--diff-filter=AM', '--format=%H', '--', cheminRevue);
      const contenu = dernier ? git(cwd, 'show', `${dernier}:${cheminRevue}`) : null;
      const couverture = /^Couverture\s*:\s*(.+)$/m.exec(contenu ?? '')?.[1].trim();
      if (/^Bloquant\s*:\s*\d+/m.test(contenu ?? '') && (!couverture || couverture === 'complète')) continue;
    }
    manquantes.push(ref);
  }
  return manquantes;
}

/** Famille de modèle (`opus`, `sonnet`, `haiku`, `fable`) depuis un identifiant ou un libellé.
 *
 *  Le hook reçoit un identifiant complet (`claude-sonnet-5-5`), le plan écrit un libellé (`Sonnet`) :
 *  seule la famille est comparable, et c'est la seule chose que la grille §2 distingue. `null` sur
 *  tout ce qui n'est reconnu — un modèle inconnu ne doit jamais produire de faux signal. */
export function familleModele(valeur) {
  const s = String(valeur || '').toLowerCase();
  return ['opus', 'sonnet', 'haiku', 'fable'].find((f) => s.includes(f)) ?? null;
}

/** Table BRUTE de toutes les sessions déclarées dans `plans/P<n>/index.md`, cochées ou non :
 *  `[{plan, session, modele, effort, statutBrut, statut, zone, clos}]`. Partagée par `sessionsOuvertes` (qui filtre
 *  sur `[ ]`) et `revuesManquantes` (qui a besoin de l'Effort d'une session quel que soit son
 *  statut — une session `low` reste exemptée de revue même une fois cochée, T2/P10/S1) : une seule
 *  lecture de la table, jamais deux parseurs à tenir synchronisés.
 *
 *  Lecture déléguée à `bin/lire-index.mjs`, le lecteur unique : une ligne qui n'a pas la forme du
 *  squelette (neuf colonnes, Session en tête) est ignorée ; `effort` normalisé par lui (emphase
 *  markdown retirée, minuscules) comme pour le moteur et le vérificateur.
 *
 *  Tolérant de bout en bout : racine introuvable, dossier absent, table mal formée, fichier
 *  illisible → tableau vide. Ce qui s'appuie dessus signale un écart, il n'invente jamais une
 *  session. */
function toutesLesSessions(cwd) {
  const racine = racineDuPlan(cwd);
  if (racine === null) return []; // racine introuvable : rien à signaler, jamais une exception
  const dossierPlans = join(racine, 'plans');
  if (!existsSync(dossierPlans)) return [];
  let entrees;
  try {
    entrees = readdirSync(dossierPlans);
  } catch {
    return [];
  }
  // Un plan qui s'exécute dans une copie coche son avancement SUR SA BRANCHE : l'index du dossier
  // lu ici n'en porte que l'état de la création. Pour ce plan-là, l'index fait foi sur la branche
  // `plan/P<x>` — sauf le plan de CE dossier (la copie lit son propre disque) et sauf une branche déjà
  // contenue dans HEAD (rien à y gagner : le disque a tout).
  const propre = copieDePlan(cwd)?.plan ?? null;
  const branches = branchesDePlan(cwd);
  const out = [];
  for (const plan of entrees) {
    if (!/^P\d+$/.test(plan)) continue;
    const index = join(dossierPlans, plan, 'index.md');
    if (!existsSync(index)) continue;
    let contenu = null;
    const ref = plan !== propre ? branches.get(plan) : null;
    if (ref && git(cwd, 'merge-base', '--is-ancestor', ref, 'HEAD') === null) {
      contenu = git(cwd, 'show', `${ref}:plans/${plan}/index.md`);
    }
    if (contenu === null) {
      try {
        contenu = readFileSync(index, 'utf8');
      } catch {
        continue;
      }
    }
    // Le lecteur unique (`bin/lire-index.mjs`, vendoré à côté de hooks/) : même table, mêmes colonnes
    // par position, même statut que le moteur et le vérificateur.
    const lu = analyserIndex(contenu);
    for (const l of lu.sessions) {
      out.push({
        plan,
        session: l.session,
        modele: l.modele,
        effort: l.effort,
        statutBrut: l.statutBrut,
        statut: l.statut,
        zone: l.zone,
        clos: lu.aLigneClos,
      });
    }
  }
  return out;
}

/** Sessions restant à faire dans les plans ouverts : `[{plan, session, modele, effort}]`.
 *
 *  Lues dans `plans/P<n>/index.md`, **seul porteur des statuts** (§4a) — jamais dans les `S<k>.md`,
 *  qui les dupliqueraient.
 *
 *  Tolérant de bout en bout : dossier absent, table mal formée, fichier illisible → tableau vide.
 *  Ce qui s'appuie dessus signale un écart, il n'invente jamais une session. */
export function sessionsOuvertes(cwd) {
  return toutesLesSessions(cwd)
    // `[ ]` = reste à faire. `[x]`, `[x]!` (revue à bloquant, §4a), `[~]`, l'en-tête et le
    // séparateur sont hors sujet. Un plan `Clos :` n'a plus rien à faire, abandons compris.
    .filter((s) => !s.clos && s.statut === 'a-faire')
    .map(({ plan, session, modele, effort }) => ({ plan, session, modele, effort }));
}

/** La prochaine session à lancer : première `[ ]`, dans l'ordre de la table, du plan ouvert le plus
 *  récent (numéro le plus haut). `null` si aucune. Comparer le modèle courant à TOUTES les sessions
 *  ouvertes taisait l'écart dès qu'un vieux plan dormant demandait la même famille (incident
 *  EBM-MSPv2 2026-10-05 : P7/S3 Opus lancée en Sonnet, P4/P5 en Sonnet ouverts). */
export function prochaineSession(cwd) {
  let ouvertes = sessionsOuvertes(cwd);
  // Dans une copie de plan, le plan courant est celui de la branche, pas le plus récent ; dans le
  // dossier principal, un plan qui a sa copie s'exécute ailleurs (autre conversation, autre modèle) :
  // l'écarter, sinon son modèle serait annoncé à une session qui travaille un autre plan.
  const copie = copieDePlan(cwd);
  if (copie) {
    ouvertes = ouvertes.filter((s) => s.plan === copie.plan);
  } else {
    const avecCopie = branchesDePlan(cwd);
    ouvertes = ouvertes.filter((s) => !avecCopie.has(s.plan));
  }
  if (ouvertes.length === 0) return null;
  const plus = Math.max(...ouvertes.map((s) => Number(s.plan.slice(1))));
  return ouvertes.find((s) => s.plan === `P${plus}`) ?? null;
}

// ── Voie express (P20/S9/T13) ────────────────────────────────────────────────────────────────────
// Un commit dont le message porte une ligne `Express : <cause en une ligne>` tient lieu de fichier
// de suivi (hook Stop) ; le hook git le REFUSE au moment du commit quand le diff indexé sort des
// bornes ci-dessous (décision du 2026-10-14, § Voie express). Seuils et listes : ceux de la décision.

export const LIMITES_EXPRESS = { lignes: 150, fichiers: 8 };

/** Cause d'une mention `Express : <cause>` dans un texte (message de commit, ou la commande qui le
 *  porte : `-m "Express : …"`, heredoc, here-string), ou `null`. La mention commence une ligne — ou un
 *  message cité (`-m "…"`) — : `fix: voir Express : x` n'en est pas une. */
export function causeExpress(texte) {
  const m = /(?:^|\n|["'])[ \t]*Express[ \t]*:[ \t]*(\S[^\n]*)/.exec(String(texte ?? ''));
  if (!m) return null;
  const cause = m[1].replace(/["'\s]+$/, '').trim();
  return cause || null;
}

const MANIFESTES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lock', 'bun.lockb', 'deno.json', 'deno.lock',
  'pyproject.toml', 'poetry.lock', 'pipfile', 'pipfile.lock', 'uv.lock', 'setup.py',
  'cargo.toml', 'cargo.lock', 'go.mod', 'go.sum', 'gemfile', 'gemfile.lock',
  'composer.json', 'composer.lock', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  'settings.gradle', 'settings.gradle.kts', 'gradle.lockfile', 'packages.config',
  'packages.lock.json', 'directory.packages.props', 'mix.exs', 'mix.lock',
  'pubspec.yaml', 'pubspec.lock', 'podfile', 'podfile.lock', 'package.swift', 'package.resolved',
]);

/** Manifeste ou lockfile de dépendances ? (par nom de fichier, quel que soit le dossier) */
export function estManifesteDependances(chemin) {
  const base = String(chemin).replaceAll('\\', '/').split('/').pop().toLowerCase();
  return MANIFESTES.has(base) || /^requirements[\w.-]*\.txt$/.test(base) || /\.(?:cs|fs|vb)proj$/.test(base);
}

/** Zones « modifiées » des sessions NON cochées des plans SANS `Clos :` — la réunion des colonnes
 *  « Zone modifiée » lues par le lecteur d'index (`lire-index.mjs`). Un chemin entre backticks par
 *  entrée ; `—` ou une zone sans backtick n'en donne aucune. Tolérant : tout échec → `[]`. */
export function zonesOuvertes(cwd) {
  const zones = new Set();
  for (const s of toutesLesSessions(cwd)) {
    if (s.clos || s.statut === 'fait' || s.statut === 'fait-bloquant') continue;
    for (const m of String(s.zone ?? '').matchAll(/`([^`]+)`/g)) {
      const z = m[1].trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/\*{1,2}$/, '/');
      if (z && !/[*?<>{}]/.test(z)) zones.add(z);
    }
  }
  return [...zones];
}

/** Le fichier est-il couvert par une zone (fichier exact, ou répertoire qui le contient) ? */
export function dansUneZone(fichier, zones) {
  const f = String(fichier).replaceAll('\\', '/').replace(/^\.\//, '');
  return zones.find((z) => (z.endsWith('/') ? f.startsWith(z) : f === z || f.startsWith(`${z}/`))) ?? null;
}

/** Cause express de la session : première mention `Express :` dans `depuis..HEAD` (repère HEAD du
 *  SessionStart), à défaut de repère dans le seul commit HEAD. Rend `{ cause, fichiers }` — les
 *  fichiers de TOUS les commits express — ou `null`. Ne lève jamais. */
export function commitsExpress(cwd, depuis) {
  const shas = (git(cwd, 'log', '--format=%H', depuis ? `${depuis}..HEAD` : '-1') || '')
    .split('\n').map((l) => l.trim()).filter(Boolean);
  let cause = null;
  const fichiers = new Set();
  for (const sha of shas) {
    const c = causeExpress((git(cwd, 'log', '-1', '--format=%B', sha) || '')
      .split('\n').filter((l) => /^\s*Express\s*:/.test(l)).join('\n'));
    if (!c) continue;
    cause ??= c;
    for (const f of (git(cwd, 'diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha) || '').split('\n')) {
      if (f.trim()) fichiers.add(f.trim().replaceAll('\\', '/'));
    }
  }
  return cause ? { cause, fichiers: [...fichiers] } : null;
}

/** Session lancée par une tâche planifiée ? Le transcript porte, en tête, un enregistrement
 *  `queue-operation` / `enqueue` dont `content` commence par `<scheduled-task name=` — pas forcément
 *  en ligne 1 (l'ordre du fichier ne suit pas les horodatages). On lit une tête bornée (64 Kio) et on
 *  s'arrête au premier enregistrement `user` / `assistant`. Fichier absent, illisible ou champ absent →
 *  `false` : un faux positif retirerait la garde à une session interactive, un faux négatif ne coûte
 *  qu'un tour. Ne lève jamais. */
export function estSessionPlanifiee(transcriptPath) {
  let fd = null;
  try {
    if (typeof transcriptPath !== 'string' || transcriptPath === '' || !existsSync(transcriptPath)) return false;
    fd = openSync(transcriptPath, 'r');
    const tampon = Buffer.alloc(65536);
    const lu = readSync(fd, tampon, 0, tampon.length, 0);
    for (const ligne of tampon.subarray(0, lu).toString('utf8').split('\n')) {
      let e;
      try { e = JSON.parse(ligne); } catch { continue; }
      if (!e || typeof e !== 'object') continue;
      if (e.type === 'user' || e.type === 'assistant') return false;
      if (e.type === 'queue-operation' && e.operation === 'enqueue' &&
          typeof e.content === 'string' && e.content.startsWith('<scheduled-task name=')) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* rien */ } }
  }
}

export function repondre(objet) {
  process.stdout.write(JSON.stringify(objet));
  process.exit(0);
}

export function riendafaire() {
  process.exit(0);
}

/** Compare deux versions `x.y.z` NUMÉRIQUEMENT — `true` si `a` est strictement postérieure à `b`.
 *
 *  Jamais une comparaison lexicale (`"0.9.0" > "0.38.1"` en ordre de chaînes, puisque `'9' > '3'`) :
 *  c'est exactement le piège qui ferait manquer un retard réel sur un projet resté en 0.9.x pendant
 *  qu'une 0.38.x est publiée. Segments manquants traités comme `0` (`1.2` face à `1.2.0`). */
export function versionSuperieure(a, b) {
  const pa = String(a ?? '').split('.').map(Number);
  const pb = String(b ?? '').split('.').map(Number);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const na = Number.isFinite(pa[i]) ? pa[i] : 0;
    const nb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (na !== nb) return na > nb;
  }
  return false;
}

/** Dernière version taguée du dépôt public source du workflow (C4), lue depuis le manifeste
 *  vendoré du projet (`.claude/workflow/manifest.json`, champ `source` : un slug
 *  `propriétaire/dépôt`, l'URL interrogée étant `https://github.com/<slug>`).
 *
 *  Cache 24 h sous le VRAI gitdir (`{ version, lu }`, via `--git-path`, jamais
 *  `join(racine, '.git', …)` : quand `.git` est un FICHIER — gitdir déplacé, ~20 projets depuis le
 *  2026-09-15 — ce chemin littéral n'existe pas, le cache ne s'écrivait ni ne se relisait jamais, et
 *  `git ls-remote` retentait le réseau à CHAQUE SessionStart, T2/P10/S1) : un `git ls-remote` sur un
 *  dépôt public coûte un aller-retour réseau à chaque fois sans ce cache. Plafond de 3 s sur
 *  l'appel réseau — un réseau lent ou injoignable ne doit jamais coûter le hook au-delà de ce délai.
 *  Échec (hors ligne, dépôt introuvable, délai dépassé, pas de manifeste) → `null`, cache JAMAIS
 *  écrit : un état transitoire ne doit pas geler `null` pendant 24 h la prochaine fois que le
 *  réseau revient. */
export function derniereVersionPubliee(cwd) {
  const racine = racineDepot(cwd);
  if (racine === null) return null; // racine introuvable : jamais de réseau, jamais une exception
  const cheminCache = git(racine, 'rev-parse', '--path-format=absolute', '--git-path', 'workflow-version.json');
  if (!cheminCache) return null; // `git` en échec (pas un dépôt) : jamais de cache, jamais une exception
  const maintenant = Date.now();
  const TTL_MS = 24 * 60 * 60 * 1000;

  if (existsSync(cheminCache)) {
    try {
      const { version, lu } = JSON.parse(readFileSync(cheminCache, 'utf8'));
      if (typeof lu === 'number' && maintenant - lu < TTL_MS) return version ?? null;
    } catch { /* cache illisible : on retente le réseau ci-dessous, jamais d'exception */ }
  }

  const cheminManifeste = join(racine, '.claude', 'workflow', 'manifest.json');
  if (!existsSync(cheminManifeste)) return null;
  let source;
  try {
    source = JSON.parse(readFileSync(cheminManifeste, 'utf8')).source;
  } catch {
    return null;
  }
  if (!source) return null;

  let sortie;
  try {
    sortie = execFileSync(
      'git', ['ls-remote', '--tags', '--sort=-v:refname', `https://github.com/${source}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 3000 },
    );
  } catch {
    return null; // hors ligne, dépôt introuvable, délai dépassé : jamais écrire le cache sur un échec
  }

  const premiere = (sortie || '').split('\n').find((l) => l.trim());
  const ref = premiere ? (premiere.split('\t')[1] || '') : '';
  const version = /refs\/tags\/v?([\d.]+)/.exec(ref)?.[1] ?? null;
  if (!version) return null;

  try {
    mkdirSync(dirname(cheminCache), { recursive: true });
    writeFileSync(cheminCache, JSON.stringify({ version, lu: maintenant }));
  } catch { /* écriture cache best-effort : un échec n'empêche pas de rendre la version déjà lue */ }

  return version;
}

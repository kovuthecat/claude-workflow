// Hook Stop — garde-fou de fin de session.
// Quatre vérifications mécaniques (cf. WORKFLOW.md §7, C3) :
//   1. du code a été modifié mais aucun fichier de suivi ne l'a été → /fin-de-tache non déroulée ;
//      Exception — voie express : un commit de la session portant `Express : <cause>` dispense de suivi
//      les fichiers qu'il a livrés (P20/S9/T13) ; ses bornes sont refusées au commit, pas ici ;
//   2. une session de plan a commité du code sans laisser trace de sa revue — aucun commit n'a
//      ajouté S<k>.revue.md (git seul juge, plus de repère `Revues:`) → revue jamais lancée ;
//   3. gate de push (C3) : commits d'avance sur l'amont, fichier suivi modifié non commité, ou
//      branche sans amont absente du remote → travail non poussé ;
//   4. un fichier de contexte dépasse son plafond de lignes → archivage dû.
// Ne bloque qu'UNE fois par session : si la seconde tentative d'arrêt arrive, on laisse passer
// (l'exécutant a pu avoir une raison légitime — on ne veut pas d'une boucle infinie). Les rappels
// qui suivent ne sont émis que si la liste des manquements a CHANGÉ depuis le dernier arrêt : un
// orchestrateur enchaîne des dizaines de tours, et le même rappel à chacun n'informait plus
// personne, il polluait.
//
// Racine du dépôt introuvable (worktree lié d'un dépôt à `.git` déplacé, `racineIntrouvable`) : les
// vérifications 1 à 3 n'ont pas d'objet — commit et push y sont refusés par défaut
// (`pretooluse-git.mjs`). Seuls les plafonds restent.
//
// Copie de plan (P22) : la gate de push juge `origin/plan/P<n>` (pas l'amont configuré) et nomme la branche ;
// elle se tait une fois la branche poussée — y compris après une clôture qui la pousse vers `main` aussi.
//
// Exemptions de la gate de push (C3) : pas de remote · racine introuvable · remote injoignable (hors
// ligne, signalé en avertissement non bloquant, jamais un blocage).
//
// Session planifiée (lancée par une tâche planifiée — `estSessionPlanifiee`) : mêmes vérifications,
// mais jamais `decision: block`, seulement un rappel non bloquant. Personne n'y lit le blocage : il
// relance la session pour un tour de plus, après son verdict (P13, P14 ; faussait le nombre de tours
// mesuré, docs/decisions/2026-10-06-suite-des-preuves-mods.md, leçon 5). Revers : une session
// planifiée reprise ensuite à la main n'a plus que ce rappel.

import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import {
  lireEntree, repertoireProjet, estUnDepot, fichiersModifies, fichiersSuivisModifies,
  depassements, estFichierDeSuivi, lirePlafonds, repondre, riendafaire,
  racineIntrouvable, repereSession, revuesManquantes, estSessionPlanifiee,
  git, etatAmont, aUnRemote, brancheCourante, commitsExpress, copieDePlan, etatAmontPlan,
} from './lib.mjs';

const entree = await lireEntree();
const cwd = repertoireProjet(entree);

if (!estUnDepot(cwd)) riendafaire();

const sansRacine = racineIntrouvable(cwd);
const planifiee = estSessionPlanifiee(entree.transcript_path);
const problemes = [];
// Avertissements non bloquants : jamais de blocage dessus (réseau injoignable — exemption C3),
// seulement un signal. Ne peut être peuplé que racine connue (le contrôle de push est suspendu sans elle).
const avertissements = [];

if (!sansRacine) {
  const { fichiersDeSuivi } = lirePlafonds();
  // `.claude/` n'est ni du code ni du suivi (settings, launch.json) : hors comptage.
  const modifies = fichiersModifies(cwd).filter((f) => !f.startsWith('.claude/'));
  const code = modifies.filter((f) => !estFichierDeSuivi(f, fichiersDeSuivi));
  const suivi = modifies.filter((f) => estFichierDeSuivi(f, fichiersDeSuivi));

  // Repère HEAD de la session (SessionStart) : sert à la voie express (règle 1) et au contrôle des
  // revues (règle 2).
  let repereHead = null;
  let debutSession = null;
  try {
    const { chemin } = repereSession(entree, cwd, 'head');
    if (existsSync(chemin)) {
      repereHead = readFileSync(chemin, 'utf8').trim();
      debutSession = statSync(chemin).mtimeMs;
    }
  } catch { /* repère illisible : contrôle désactivé, jamais de faux positif */ }

  // Voie express (P20/S9/T13) : un commit de la session portant `Express : <cause>` tient lieu de
  // fichier de suivi pour les fichiers qu'il a livrés (ce qui en reste modifié : formatage après coup,
  // retouche). Un autre fichier de code modifié, lui, reste à consigner. Les bornes de la voie
  // (150 lignes, 8 fichiers, dépendances, zone de plan ouvert) sont refusées AU COMMIT, par
  // `pretooluse-git.mjs` ; ici on n'accepte que la mention.
  const express = commitsExpress(cwd, repereHead);
  const codeSansExpress = express ? code.filter((f) => !express.fichiers.includes(f)) : code;

  if (codeSansExpress.length > 0 && suivi.length === 0) {
    const apercu = codeSansExpress.slice(0, 5).join(', ') + (codeSansExpress.length > 5 ? `, … (${codeSansExpress.length} au total)` : '');
    problemes.push(
      `**Fin de session non consignée.** ${codeSansExpress.length} fichier(s) modifié(s) (${apercu}) ` +
      `sans qu'aucun fichier de suivi (statut dans plans/, STATUS.md, VALIDATION.md) ne soit touché. ` +
      `Déroule la skill /fin-de-tache avant de rendre la main.`
    );
  }

  // Revue de session : le dépôt du `.revue.md` est inconditionnel (`Bloquant : 0` quand il n'y a rien
  // à dire), donc un fichier absent que rien ne justifie ne veut dire qu'une chose — la revue n'a pas
  // tourné. Le mode d'échec est silencieux par construction : la revue lancée en arrière-plan en
  // dernier geste tourne vraiment, mais son retour arrive dans un tour que plus personne ne lit
  // (docs/decisions/2026-09-07-revue-orpheline.md). Sans ce contrôle, un plan entier se clôt sans
  // qu'aucune relecture n'ait été déposée. Le tri de clôture verse la revue dans TASKS.md puis supprime le
  // fichier : ce n'est pas une absence, git retrouve le commit qui l'avait ajouté (aucun repère `Revues:`).
  for (const ref of revuesManquantes(cwd, repereHead, debutSession)) {
    problemes.push(
      `**Revue de session absente ou incomplète — ${ref}.** Des commits de cette session portent du code sous ` +
      `\`Plan: ${ref}/\`, mais git ne trouve aucune revue terminée dans \`plans/${ref}.revue.md\`. ` +
      `Si la revue n'a pas tourné : lance l'agent \`relecteur-session\` AU PREMIER PLAN ` +
      `(/fin-de-tache, « Relecture de session ») — il dépose le fichier ; le parent le committe. Si ` +
      `cette session n'a pas l'outil Agent (sous-agent orchestré) : dis-le en une ligne, ` +
      `l'orchestrateur la lance après collecte (/orchestrer-plan, action \`relire\`).`
    );
  }

  // Gate de push (C3, WORKFLOW.md §4b) : fin de tour qui rend la main ⇒ arbre propre et poussé.
  // Sans remote, le contrôle est sans objet (exemption C3) — un dépôt purement local n'a rien où
  // pousser.
  if (aUnRemote(cwd)) {
    // Copie de plan (P22) : le push se juge sur la branche du plan, `origin/plan/P<n>`, jamais sur
    // l'amont configuré — une copie créée depuis `origin/main` le garde pour amont tant qu'aucun
    // `push -u` n'a eu lieu, et `git push --dry-run` y échoue (faux « remote injoignable », sonde M3.4).
    const copie = copieDePlan(cwd);
    const amont = copie ? etatAmontPlan(cwd, copie.branche) : etatAmont(cwd);
    const modifiesSuivis = fichiersSuivisModifies(cwd);

    if (amont === null) {
      // Branche sans amont configuré (`wip/…`, branche de preuve, branche cloud) : le seul contrôle
      // possible est direct sur le remote, pas sur une comparaison locale qui n'existe pas.
      const branche = brancheCourante(cwd);
      if (branche) {
        const distante = git(cwd, 'ls-remote', '--heads', 'origin', branche);
        if (distante === null) {
          avertissements.push(
            `Impossible de vérifier si la branche \`${branche}\` est poussée (remote injoignable) — ` +
            `à revérifier une fois la connexion revenue.`
          );
        } else if (distante === '') {
          problemes.push(
            `**Branche \`${branche}\` non poussée.** Aucune branche \`${branche}\` sur \`origin\` ` +
            `— \`WORKFLOW.md\` §4b : pousse-la avant de rendre la main ` +
            `(\`git push -u origin ${branche}\`).`
          );
        } else {
          // La branche EXISTE côté remote — mais sans amont configuré, rien ne dit qu'elle y est
          // encore À JOUR : un premier `git push` sans `-u`, puis un commit de plus jamais repoussé,
          // laissait ce contrôle muet pour toujours (revue de session, plans/P6/S3.revue.md).
          const shaDistant = distante.split(/\s+/)[0];
          const shaLocal = git(cwd, 'rev-parse', 'HEAD');
          if (shaLocal && shaDistant && shaLocal !== shaDistant) {
            problemes.push(
              `**Branche \`${branche}\` non à jour sur \`origin\`.** HEAD local (\`${shaLocal.slice(0, 8)}\`) ` +
              `diffère du dernier commit poussé (\`${shaDistant.slice(0, 8)}\`) — \`WORKFLOW.md\` §4b : ` +
              `pousse avant de rendre la main (\`git push origin ${branche}\`).`
            );
          }
        }
      }
    } else if (amont.avance > 0 || modifiesSuivis.length > 0) {
      // Hors ligne : un `push --dry-run` qui échoue sur le réseau ne doit jamais coûter un blocage
      // plein — il signale seulement (exemption C3).
      const dryRun = copie
        ? git(cwd, 'push', '--dry-run', 'origin', copie.branche)
        : git(cwd, 'push', '--dry-run');
      if (dryRun === null) {
        avertissements.push(
          `Push impossible à vérifier (remote injoignable) — ${amont.avance} commit(s) d'avance ` +
          `sur \`${amont.amont}\` et/ou fichier(s) suivi(s) modifié(s) ; à repousser une fois la ` +
          `connexion revenue.`
        );
      } else {
        const detail = [];
        if (amont.avance > 0) detail.push(`${amont.avance} commit(s) d'avance sur \`${amont.amont}\``);
        if (modifiesSuivis.length > 0) {
          const apercu = modifiesSuivis.slice(0, 5).join(', ') +
            (modifiesSuivis.length > 5 ? `, … (${modifiesSuivis.length} au total)` : '');
          detail.push(`fichier(s) suivi(s) modifié(s) non commité(s) : ${apercu}`);
        }
        problemes.push(
          copie
            ? `**Travail non poussé sur la branche \`${copie.branche}\`.** ${detail.join(' ; ')} — ` +
              `\`WORKFLOW.md\` §4b : fin de tour qui rend la main ⇒ arbre propre et poussé. ` +
              `${amont.retard > 0 ? `Intègre d'abord \`${amont.amont}\` (\`git merge\`, jamais de rebase : il ` +
                'périmerait les preuves N0), puis ' : ''}` +
              `\`git push origin ${copie.branche}\` avant de rendre la main.`
            : `**Travail non poussé.** ${detail.join(' ; ')} — \`WORKFLOW.md\` §4b : fin de tour qui ` +
              `rend la main ⇒ arbre propre et poussé. \`git pull --rebase\` puis \`git push\` avant de ` +
              `rendre la main.`
        );
      }
    }
  }
}

for (const d of depassements(cwd)) {
  problemes.push(
    `**${d.fichier} : ${d.lignes} lignes (plafond ${d.plafond}).** ` +
    `Déroule /purge-contexte sur ce fichier — un fichier de contexte trop long est relu à chaque session.`
  );
}

if (problemes.length === 0 && avertissements.length === 0) riendafaire();

// Suffixe commun : les avertissements (ex. push injoignable hors ligne, exemption C3) ne bloquent
// jamais — ils s'ajoutent au message, quel qu'il soit, sans jamais entrer dans l'empreinte du
// marqueur anti-boucle (une connexion qui va et vient ne doit pas produire un rappel à chaque tour).
const suffixeAvertissements = avertissements.length > 0
  ? `\n\nAvertissement(s) non bloquant(s) :\n- ${avertissements.join('\n- ')}`
  : '';

if (problemes.length === 0) {
  // Seuls des avertissements non bloquants : jamais de marqueur, jamais de blocage.
  repondre({ systemMessage: `⚠ ${avertissements.join('\n⚠ ')}` });
}

// Marqueur de session : sa présence dit « déjà bloqué une fois », son contenu dit sur quoi. Même
// liste qu'au dernier arrêt → silence ; liste différente → un rappel, et le marqueur suit.
const { dossier: marqueurs, chemin: marqueur } = repereSession(entree, cwd, 'stop');
const empreinte = problemes.join('\n');
let dejaSignale = null;
try {
  if (existsSync(marqueur)) dejaSignale = readFileSync(marqueur, 'utf8');
} catch { /* marqueur illisible : on le réécrit ci-dessous */ }
// Écrit le marqueur ; renvoie si ça a réussi. Un répertoire orphelin au même chemin (crash, conflit)
// ferait échouer `writeFileSync` À CHAQUE appel si on ne l'efface pas : `dejaSignale` resterait
// `null` pour toujours et le hook bloquerait la même session à l'identique, indéfiniment
// (cf. plans/P5/S3.echec.md) — on efface l'obstacle et on retente une fois avant d'abandonner.
const memoriser = () => {
  try {
    mkdirSync(marqueurs, { recursive: true });
    writeFileSync(marqueur, empreinte);
    return true;
  } catch {
    try {
      rmSync(marqueur, { recursive: true, force: true });
      writeFileSync(marqueur, empreinte);
      return true;
    } catch {
      return false; // toujours inscriptible : voir le garde-fou juste avant le blocage plein, plus bas
    }
  }
};

// Racine introuvable : seuls les plafonds parviennent ici — rappel non bloquant, une fois. La
// condition est mécanique : ne pas la laisser à la charge du modèle, qui devrait sinon plaider
// « c'est volontaire » en prose contre ce hook.
if (sansRacine) {
  if (dejaSignale === empreinte) riendafaire();
  memoriser();
  repondre({
    systemMessage:
      `⚠ Racine du dépôt introuvable — rappel NON bloquant :\n- ${problemes.join('\n- ')}\n` +
      `À traiter depuis l'arbre principal, via /fin-de-tache puis /purge-contexte.${suffixeAvertissements}`,
  });
}

// Session planifiée : aucun chemin ne rend `block`. Même marqueur anti-répétition que les rappels.
if (planifiee) {
  if (dejaSignale === empreinte) riendafaire();
  memoriser();
  repondre({
    systemMessage: `⚠ Session planifiée — rappel non bloquant :\n- ${problemes.join('\n- ')}${suffixeAvertissements}`,
  });
}

// Garde anti-boucle : un seul blocage par session, puis un rappel seulement quand ça change.
if (dejaSignale !== null) {
  if (dejaSignale === empreinte) riendafaire();
  memoriser();
  repondre({
    systemMessage: `⚠ Contexte encore non conforme (rappel non bloquant) :\n- ${problemes.join('\n- ')}${suffixeAvertissements}`,
  });
}
// Marqueur toujours inscriptible malgré la réparation ci-dessus (droits, disque en lecture seule…) :
// aucun état ne peut être persisté, donc rien ne bornerait un blocage plein qui se répéterait à
// l'identique. On dégrade alors CET appel en rappel non bloquant plutôt que de retenter le blocage
// plein — seul un marqueur qui s'écrit avec succès autorise le blocage plein ci-dessous.
if (!memoriser()) {
  repondre({
    systemMessage:
      `⚠ Contexte non conforme (marqueur de session non inscriptible — rappel non bloquant) :\n- ${problemes.join('\n- ')}${suffixeAvertissements}`,
  });
}

repondre({
  decision: 'block',
  reason:
    `Avant de rendre la main :\n- ${problemes.join('\n- ')}\n\n` +
    `Si c'est volontaire (session d'exploration), dis-le explicitement ` +
    `et arrête-toi — ce garde-fou ne se redéclenchera pas.${suffixeAvertissements}`,
});

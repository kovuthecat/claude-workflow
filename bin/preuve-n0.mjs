// Empreinte des entrées Git de N0. Les fichiers de suivi ne sont pas des entrées du build.
// Aucun cache fondé sur HEAD : le contenu, les modes et les nouveaux fichiers sont pris en compte.
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync, readlinkSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// `.claude/journal-modeles.jsonl` : écrit par le hook PostModelSwitch du workflow lui-même, jamais
// commité ; compté, il périmait toute preuve au commit (`valider-n0` en boucle, P12 2026-10-05).
// `.claude/worktrees/` (copies des sessions d'une vague, chacune un dépôt) et les registres du moteur
// (`.claude/vague-en-cours.json`, `.claude/plan-en-cours.json`, `.claude/vague/`) : non suivis, jamais commités ;
// comptés, ils rendaient l'empreinte impossible (« entrée non prise en charge ») ou périmaient la preuve tant
// qu'une session de la vague tournait (nova-os, EBM-MSPv2, atelier-crochet, atelier-cao, 2026-11-26 → 12-18).
const suivi = (p) => p.startsWith('plans/') || p.startsWith('.claude/n0/') ||
  p.startsWith('.claude/worktrees/') || p.startsWith('.claude/vague/') ||
  p === '.claude/vague-en-cours.json' || p === '.claude/plan-en-cours.json' ||
  /^(STATUS|TASKS|DECISIONS|CHANGELOG|ROADMAP)\.md$/.test(p) ||
  p === '.claude/journal-modeles.jsonl';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 50 * 1024 * 1024 });
const sha = (s) => createHash('sha256').update(s).digest('hex');

export function empreinte(cwd, ref = null) {
  const fichiers = [];
  if (ref) {
    for (const ligne of git(cwd, 'ls-tree', '-rz', ref).split('\0').filter(Boolean)) {
      const [, mode, type, objet, chemin] = /^(\d+) (\w+) (\w+)\t([\s\S]+)$/.exec(ligne);
      if (suivi(chemin)) continue;
      if (type !== 'blob') throw new Error(`entrée Git non prise en charge : ${chemin}`);
      fichiers.push([chemin, mode, objet]);
    }
  } else {
    const chemins = [...new Set(git(cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean))].filter(p => !suivi(p));
    const modes = new Map(git(cwd, 'ls-files', '--stage', '-z').split('\0').filter(Boolean).map(l => {
      const [, mode, chemin] = /^(\d+) \w+ \d+\t([\s\S]+)$/.exec(l); return [chemin, mode];
    }));
    const fileMode = git(cwd, 'config', '--get', 'core.filemode').trim() !== 'false';
    const format = git(cwd, 'rev-parse', '--show-object-format').trim();
    const ordinaires = [];
    for (const chemin of chemins) {
      let stat;
      try { stat = lstatSync(join(cwd, chemin)); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error(`entrée non prise en charge : ${chemin}`);
      if (stat.isSymbolicLink()) {
        const contenu = Buffer.from(readlinkSync(join(cwd, chemin)));
        fichiers.push([chemin, '120000', createHash(format).update(`blob ${contenu.length}\0`).update(contenu).digest('hex')]);
      } else ordinaires.push([chemin, !fileMode && modes.has(chemin) ? modes.get(chemin) : stat.mode & 0o111 ? '100755' : '100644']);
    }
    // Git applique lui-même attributs/clean filters/CRLF et son format d'objet (SHA-1 ou SHA-256).
    if (ordinaires.length) {
      const objets = execFileSync('git', ['hash-object', '--stdin-paths'], { cwd, encoding: 'utf8',
        input: ordinaires.map(([p]) => JSON.stringify(p)).join('\n') + '\n',
        stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 50 * 1024 * 1024 }).trim().split('\n');
      ordinaires.forEach(([p, mode], i) => fichiers.push([p, mode, objets[i]]));
    }
  }
  fichiers.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return sha(JSON.stringify(fichiers));
}

// Fichiers non suivis et non ignorés que l'empreinte de l'arbre compte : à committer avec la tâche,
// sinon la preuve ne correspondra jamais au commit.
export function nonSuivis(cwd) {
  return git(cwd, 'ls-files', '-z', '--others', '--exclude-standard').split('\0').filter(Boolean).filter(p => !suivi(p)).sort();
}

export function verifierPreuve(cwd, session) {
  const chemin = `plans/${session}.n0.json`;
  // Historique partiel (clone `--depth`, T3 P19/S3) : le dernier commit de tâche et le commit de la
  // preuve peuvent être hors de portée — ni « valide » ni « invalide », jamais un verdict deviné.
  // Pas de fetch ici : compléter l'historique est l'affaire du moteur, pas de la vérification.
  let partiel = false;
  try { partiel = git(cwd, 'rev-parse', '--is-shallow-repository').trim() === 'true'; } catch { /* pas un dépôt : traité plus bas */ }
  if (partiel) {
    return { ok: null, partiel: true, motif: 'historique partiel : preuve N0 non vérifiable — lancer `git fetch --unshallow`' };
  }
  try {
    if (!existsSync(join(cwd, chemin))) return { ok: false, motif: 'preuve N0 absente' };
    const preuve = JSON.parse(readFileSync(join(cwd, chemin), 'utf8'));
    if (preuve.schema !== 1 || preuve.session !== session || preuve.portee !== 'complete' || preuve.resultat !== 'PASS' ||
        !Array.isArray(preuve.commandes) || preuve.commandes.length === 0 || preuve.commandes.some(c => c.code !== 0)) {
      return { ok: false, motif: 'preuve N0 invalide, partielle ou en échec' };
    }
    const commit = git(cwd, 'log', '-1', '--format=%H', '--', chemin).trim();
    if (!commit || git(cwd, 'rev-parse', `${commit}:${chemin}`).trim() !== git(cwd, 'hash-object', '--', chemin).trim()) {
      return { ok: false, motif: 'preuve N0 non commitée' };
    }
    // Le dernier commit de tâche doit précéder ou contenir la preuve, jamais la suivre.
    const dernier = git(cwd, 'log', '-1', '--format=%H', '--fixed-strings', `--grep=Plan: ${session}/`).trim();
    if (!dernier) return { ok: false, motif: 'aucun commit de tâche pour cette preuve' };
    git(cwd, 'merge-base', '--is-ancestor', dernier, commit);
    if (empreinte(cwd, commit) !== preuve.empreinte) {
      // Nommer les fichiers comptés à N0 mais jamais commités : sans eux, ce motif fait boucler valider-n0.
      const auCommit = new Set(git(cwd, 'ls-tree', '-rz', '--name-only', commit).split('\0').filter(Boolean));
      const absents = (Array.isArray(preuve.nonSuivis) ? preuve.nonSuivis : []).filter(p => !auCommit.has(p));
      if (absents.length) {
        return { ok: false, motif: `preuve N0 calculée avec des fichiers absents du commit : ${absents.join(', ')} — les committer, les ignorer ou les retirer, puis relancer N0` };
      }
      return { ok: false, motif: 'preuve N0 périmée au commit validé' };
    }
    const config = JSON.parse(git(cwd, 'show', `${commit}:.claude/n0.json`));
    if (JSON.stringify(config.commandes.map(c => ({ nom: c.nom, cmd: c.cmd }))) !==
        JSON.stringify(preuve.commandes.map(c => ({ nom: c.nom, cmd: c.cmd })))) {
      return { ok: false, motif: 'commandes N0 incomplètes' };
    }
    return { ok: true, commit };
  } catch {
    return { ok: false, motif: 'preuve N0 illisible ou postérieurement invalidée par un commit de tâche' };
  }
}

---
name: verif-visuelle
description: Vérification visuelle d'un écran — navigateur in-app si disponible, sinon checklist manuelle. À utiliser après une tâche qui change l'UI, avant de consigner dans VALIDATION.md.
---

# Vérification visuelle

Trois niveaux (cf. `${CLAUDE_PLUGIN_ROOT}/WORKFLOW.md` §6) :

| Niveau | Qui | Bloquant | Contenu |
| --- | --- | --- | --- |
| **N0** | Claude, toujours | oui | `build` + `typecheck` (+ tests unitaires si logique pure) |
| **N1** | Claude si navigateur dispo | non | erreurs console, contenu présent, requêtes 4xx/5xx, responsive |
| **N2** | l'utilisateur | non | jugement esthétique / UX / ton — rien d'autre |

Cette skill couvre **N1**. Elle ne fait jamais de N2 : Claude n'évalue pas si c'est beau.

## Étape 0 — Déterminer l'environnement

Regarde si les outils `preview_start` / `read_page` / `read_console_messages` sont disponibles
dans ta session. Outils présents = **listés**, y compris comme outils différés (nom seul) : les
charger par `ToolSearch` avant de conclure qu'ils manquent.

- **Disponibles → Claude Code Desktop** : dérouler le mode A.
- **Absents → tout le reste** (VSCode, terminal, session cloud `claude.ai/code`, appli mobile) :
  dérouler le mode B. Ne pas tenter de contourner (pas de
  Playwright, pas de capture par script) — le navigateur in-app est le seul outil visuel autorisé
  à Claude.
- **Présents, mais `preview_start` refuse « Dev servers can't be started from unattended sessions »**
  (tâche planifiée, arbre lancé à distance) : mode B d'office, sans second essai — personne n'est là
  pour approuver la commande. Une ligne au bilan : « `N1 S<k> : à faire — <écran>` ».

Si le bandeau de la session indique `Environnement : Desktop` et que les outils sont absents, la
session a été lancée au mauvais endroit : signale-le au bilan, poursuis en mode B.

**En copie isolée** (dossier `.claude/worktrees/…`) : `preview_start` lit le `launch.json` de la copie
principale et sert **son** code, pas celui de la copie (nova-os, 4 cas, 2026-11-27 → 12-04). Avant de juger
un écran, vérifier que la page sert le code de la session (`fetch` d'un fichier qu'elle a modifié, la ligne
ajoutée y figure) ; sinon mode B, ligne « `N1 S<k> : à faire — <écran>` » — jamais un N1 joué sur l'ancien écran.

**En sous-agent orchestré, `navigate` vers `localhost` peut être refusé** (« navigation to … was
denied or failed » — constaté deux fois le 2026-09-10/11, cause non documentée) alors que
`preview_start` ouvre l'onglet sans problème. **Avant de conclure au refus**, vérifier que le
serveur écoute : `preview_logs` montre son bandeau « ready », `read_network_requests` ne montre pas
`net::ERR_CONNECTION_REFUSED`. Sinon ce n'est pas le navigateur, c'est le serveur (environnement,
§9a — torrent-uploader 2026-09-17 : Vite bloqué par un dossier synchronisé). **Session orchestrée,
navigation refusée → mode B, une ligne N1 au bilan, et on continue** : un seul essai, puis basculer
en mode B et écrire dans le bilan de session (`/fin-de-tache` point 3) la ligne « `N1 S<k> : à faire
— <écran>` ». Une session orchestrée qui conclut `PASS` avec cette ligne l'ajoute aussi à son
`MOTIF` final (« N1 S<k> : à faire — <écran> ») — c'est ce que le rapport final de `/orchestrer-plan` relaie.

## Mode A — Navigateur in-app (Desktop)

1. **Ouvrir la preview** : `preview_start` avec le `name` de `.claude/launch.json`. Si le fichier
   n'existe pas, le créer à partir de la commande dev du `CLAUDE.md` du projet :

   ```json
   {
     "version": "0.0.1",
     "configurations": [
       { "name": "dev", "runtimeExecutable": "npm", "runtimeArgs": ["run", "dev"], "port": 5173 }
     ]
   }
   ```

   **Refus « No server named … »** dont la liste de serveurs ne contient pas l'entrée du projet
   (serveurs d'autres projets) : la session est ouverte sur le mauvais dossier, Desktop lit le
   `launch.json` du **dossier ouvert**, pas celui du projet. Le dire en une ligne et **proposer à
   l'utilisateur** l'entrée à ajouter au `launch.json` du dossier ouvert (nom, commande, port tirés du
   `launch.json` du projet) — ne jamais écrire soi-même dans un `launch.json` hors du projet. Un seul
   essai : sans réponse, mode B, une ligne N1 au bilan comme pour les autres refus
   (shibari-player 2026-10-24, extension-firefox 2026-11-04).

2. **Fixer la taille, puis naviguer** : `resize_window { width: 1280, height: 800 }`, puis
   `navigate` vers l'écran concerné par la tâche. Volet du navigateur masqué (sous-agent, session
   liée, Remote Control), la taille par défaut est nulle : `read_page` rend « Viewport: 0x0 » sur une
   page pourtant chargée (incident `2026-10-18-read-page-vide-volet-masque`). L'app efface la taille
   à chaque fin de tour : la reposer à chaque tour qui relève.
3. **Relever** — dans cet ordre, en s'arrêtant au premier échec bloquant :
   - `read_console_messages` (`onlyErrors: true`) → **aucune erreur**.
   - `read_page` → les textes/éléments attendus de la tâche sont **présents** (c'est ce qui attrape
     les écrans blancs et les composants qui ne montent pas). **« Viewport: 0x0 » n'est pas un écran
     blanc** : c'est une mesure impossible. Reposer la taille et relire une fois. Si c'est encore
     0x0, juger la présence sur `get_page_text`, en le notant au bilan.
   - `read_network_requests` → **aucun 4xx/5xx** sur les appels de l'écran.
   - `resize_window` mobile (375×812) puis retour à 1280×800 → **pas de débordement horizontal**,
     à ne faire que si la tâche touchait la mise en page. En fin de relevé, `resize_window
     { preset: "desktop" }` rend la taille du volet.
4. **Interagir** seulement si la tâche portait sur une interaction : `computer` (clic/saisie) ou
   `form_input`, puis `read_page` pour confirmer l'effet.
5. **Capture** (`computer` `screenshot`) **uniquement** si un constat visuel doit être montré à
   l'utilisateur — une capture coûte cher en tokens, elle n'est pas le mode de vérification par défaut.

**Si un défaut N1 est trouvé** : lire le code, corriger, relancer l'étape 3. Un défaut N1 se
corrige dans la session, il ne se consigne **pas** dans `VALIDATION.md`.

**Si tout passe** : le noter dans le rapport de fin de tâche (« N1 OK : <écran>, console propre,
<élément> présent »). Ne rien écrire dans `VALIDATION.md`.

**Point N2 à faire trancher** : plutôt que de décrire l'élément en mots, dire à l'utilisateur qu'il
peut le **désigner** — `Ctrl/Cmd+Shift+B` ouvre le panneau Browser, `Ctrl/Cmd+Shift+S` arme la
sélection, il clique l'élément et dit quoi changer. Ça ne déplace pas la frontière : le jugement
reste le sien, seule la désignation devient exacte. Pour une revue **d'ensemble** à un jalon
(parcours, ergonomie, accessibilité), c'est `/revue-d-usage` : cette skill-ci reste un N1 d'écran
après une tâche.

## Mode B — Pas de navigateur (VSCode, terminal, cloud, mobile)

Ne rien vérifier soi-même. Produire, dans la réponse, un bloc prêt à dérouler :

```
### Vérification visuelle à faire (N1 + N2) — <écran concerné>
Lancer : <commande dev exacte du CLAUDE.md du projet>
Ouvrir : <URL locale + route>

N1 (ce qui doit être vrai) :
- [ ] aucune erreur dans la console
- [ ] <élément/texte attendu de la tâche> visible
- [ ] <appel réseau clé> répond 200
N2 (jugement) :
- [ ] <ce qui relève du goût / de l'UX>
```

Puis **consigner uniquement la partie N2 dans `VALIDATION.md`** (bloc par écran, cf. l'en-tête du
fichier). La partie N1 reste dans la réponse : soit l'utilisateur la déroule tout de suite, soit un navigateur in-app est ouvert (Claude Code Desktop) et l'écran est rejoué.

> Une session dont la validation N1 est structurante (nouvel écran, refonte de mise en page) déclare
> `Environnement : Desktop (navigateur requis)` dans le bandeau de sa fiche.

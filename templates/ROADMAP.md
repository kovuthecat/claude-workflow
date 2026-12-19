# ROADMAP.md

**Où va le projet, jalon par jalon, et où en est chaque étape.** Le *pourquoi* et le périmètre vivent
dans `PROJECT_BRIEF.md`, le backlog détaillé dans `TASKS.md`, l'avancement d'un plan dans son
`index.md` : ce fichier ne les recopie pas, il les relie.

> **Créée** par `/nouveau-projet` (questions 1, 4 et 6 de l'interview). **Mise à jour**, dans le
> commit même de chaque geste, à trois moments et à eux seuls :
> - **fin de `/cadrer`** : l'issue de la session s'y inscrit (item ajouté, `cadré`, reporté, écarté) ;
> - **fin de `/nouveau-plan`** : les items que le plan couvre passent à `planifié → P<n>` ;
> - **clôture de plan** : les items livrés passent à `[x]`, `livré P<n> (date)`.
>
> Une ligne par item : `- [ ] <ce que l'utilisateur pourra faire> — <état>`. États :
> `à cadrer` · `cadré → docs/decisions/<fichier>.md` · `planifié → P<n>` · `[x] livré P<n> (YYYY-MM-DD)`.
> Un jalon entièrement livré se replie en une ligne (`- [x] MVP — livré P1-P4, 2026-03-02`) : le
> détail est dans git.

> **Dernière mise à jour :** YYYY-MM-DD · <geste : nouveau-projet | cadrer | nouveau-plan P<n> | clôture P<n>>

## Vision

Direction générale du projet, en 2 ou 3 lignes.

## MVP

- [ ] <item> — à cadrer

## Version 1

- [ ] <item> — à cadrer

## Idées reportées

Jamais promises. Chacune porte le **signal qui la rouvrira** (`/cadrer`, issue « Idée reportée »).

- <idée> — rouvrir si : <signal>

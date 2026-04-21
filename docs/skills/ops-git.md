---
name: ops-git
description: Git workflow. Utilise ce skill quand on parle de git, commits, branches, merge, ou pull.
---

# Git ImmOS

## Avant chaque session
git pull origin mvp2

## Commits
- 1 tâche = 1 commit
- Format : "type: description"
  - feat: nouvelle feature
  - fix: correction de bug
  - refactor: restructuration sans changement de logique
  - docs: documentation
  - chore: maintenance

## Branches
- Branche active : mvp2 (toujours)
- Ne JAMAIS push sur main

## Conflit
Si merge conflict → résoudre manuellement, ne pas écraser le travail de l'autre

## Travail parallèle Claude Code / OpenClaw
- Claude Code : public/ uniquement
- OpenClaw : src/ uniquement
- UN SEUL push à la fois

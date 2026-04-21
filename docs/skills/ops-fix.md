---
name: ops-fix
description: Appliquer un fix après diagnostic. Utilise ce skill quand on te demande de fixer, corriger, appliquer un fix, résoudre un bug déjà diagnostiqué.
---

# Fix ImmOS

## Prérequis
Un diagnostic a été fait (format QUOI/OÙ/FLUX/CAUSE/FIX).
Si pas de diagnostic → refuse et demande d'abord un diagnostic.

## Procédure
1. Applique UNIQUEMENT le fix proposé dans le diagnostic
2. Vérifie que le fichier modifié fait < 400 lignes
3. npm start → vérifie health 200
4. Met à jour le CONTEXT.md du module modifié (1 ligne de changelog)
5. Commit descriptif : "fix: [description courte]"

## Règles
- UN fix = UN fichier = UN commit
- Si le fix touche 2+ fichiers → découpe en 2 tâches
- Après le fix, supprime les console.log temporaires du diagnostic

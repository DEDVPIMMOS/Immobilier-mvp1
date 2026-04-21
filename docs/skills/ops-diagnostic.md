---
name: ops-diagnostic
description: Procédure de diagnostic de bug. Utilise ce skill dès qu'on te demande de diagnostiquer, debugger, trouver un bug, comprendre pourquoi quelque chose ne marche pas, ou analyser un problème.
---

# Diagnostic ImmOS

## Procédure obligatoire
1. NE MODIFIE AUCUN FICHIER
2. Identifie le module concerné via docs/ROUTING.md
3. Lis le CONTEXT.md du module
4. Trace le flux de données étape par étape
5. Identifie le point exact de rupture
6. Propose le fix SANS l'appliquer

## Format de sortie obligatoire
QUOI : [description du bug en 1 phrase]
OÙ : [fichier:ligne]
FLUX : [étape1 → étape2 → 💥 étape3 → ...]
CAUSE : [pourquoi ça casse]
FIX : [code exact à appliquer, mais ne l'applique pas]

## Anti-patterns
- Ne combine JAMAIS diagnostic et fix dans la même tâche
- Ne lis pas tous les fichiers du module — trace le flux et lis uniquement les fichiers traversés
- Ne devine pas — si tu n'es pas sûr, ajoute un console.log temporaire et demande les logs

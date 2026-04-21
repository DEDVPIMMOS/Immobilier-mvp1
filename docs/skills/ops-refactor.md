---
name: ops-refactor
description: Refactoring et découpage de fichiers. Utilise ce skill quand on te demande de découper un fichier trop gros, déplacer du code, réorganiser, ou restructurer.
---

# Refactoring ImmOS

## Quand découper
Un fichier dépasse 400 lignes → il DOIT être découpé.

## Procédure
1. Lister les blocs logiques du fichier (fonctions + plages de lignes)
2. Identifier les blocs extractibles (helpers, sous-routeurs, pipelines)
3. Proposer le plan de découpage SANS l'appliquer
4. Après validation → extraire dans des fichiers séparés
5. Remplacer par require() dans le fichier original
6. Ré-exporter depuis le fichier original (rétrocompatibilité)
7. npm start → health 200
8. Mettre à jour CONTEXT.md du module

## Règles
- AUCUN changement de logique — juste du déplacement
- Chaque nouveau fichier < 200 lignes
- Le fichier original < 400 lignes après découpage
- Les signatures de fonctions ne changent PAS
- Les imports existants dans les autres modules continuent de fonctionner
- UN commit : "refactor: [description]"

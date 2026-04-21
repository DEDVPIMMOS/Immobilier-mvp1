# Simplify

Analyse le fichier actuellement ouvert et simplifie-le :

1. Supprime le code mort (fonctions jamais appelées, variables inutilisées)
2. Fusionne les fonctions qui font la même chose
3. Remplace les conditions complexes par des versions lisibles
4. Réduis la duplication : extrait les patterns répétitifs
5. Simplifie les noms de variables si trop vagues (ex: `data` → `propertyList`)

Ne change pas le comportement. Montre ce qui a changé et pourquoi.

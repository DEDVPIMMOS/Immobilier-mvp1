# Skill — Travailler dans le module Scoring

## getAdjustedScore(dossier)
In: { intention_score, statut, derniere_activite }
Out: { score_brut, score_ajuste, jours_inactif, plancher, degradation }

## Dégradation temporelle
7j inactif → -1 | 14j → -2 | 21j → -3 (max)

## Planchers par statut
offre/compromis → min 7 | négociation → min 5 | chaud → min 3 | sinon → min 1

## Règle absolue
score_ajuste n'est JAMAIS écrit en base. Calcul à la volée uniquement.
Le score_brut (intention_score) reste intact.

## Score agent (boutons WhatsApp)
Coup de coeur → 9 | Intéressé → 6 | Poli/Perdu → 3
Détection source : si score ∈ {9, 6, 3} → "Score agent", sinon → "Score IA"

## Modifier les seuils
Fichier unique : score.js. Modifier PLANCHER_PAR_STATUT ou les conditions if/else.
Aucun autre fichier à toucher — les consommateurs appellent les fonctions exportées.

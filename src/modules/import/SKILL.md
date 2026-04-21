# Skill — Travailler dans le module Import

## Pipeline migration CRM
1. Upload CSV (PapaParse CDN côté frontend, détection séparateur + encoding)
2. Détection auto type : biens (adresse+prix) / acquéreurs (nom+email) / visites (date+bien)
3. Mapping colonnes auto + correction manuelle dropdown
4. Import batch : biens → acquéreurs → visites → dossiers_ab
5. Enrichissement IA : Groq analyse chaque dossier (500ms entre appels)

## Score initial post-import
1 visite → 4 | 2 visites → 6 | 3+ → 7
Dernière visite > 30j → -2 | Commentaire "offre"/"compromis" → 9

## Doublons
Biens : erreur 23505 (unique constraint) → skip
Acquéreurs : nom vide → skip
Visites : match fuzzy bien par normalizeAddr + acquéreur par normalizeName

## Enrichissement IA (POST /api/mvp2/dossier/:id/enrich-import)
Groq retourne : points_forts, points_faibles, freins, profil_acheteur, prochain_move, synthese
→ Update dossier_ab + crée action relance si score >= 4

## Helpers
normalizeAddr(s) / normalizeName(s) : lowercase, trim, collapse spaces
clamp(v, lo, hi) : borner valeur numérique

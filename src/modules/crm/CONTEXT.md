# CRM — Prospects + scoring LOCAM

## Role
Gere la table prospects.
Scoring eligibilite LOCAM base sur les signaux detectes dans les transcripts.
Pas de matchmaker, pas de biens, pas de dossiers.

## Table prospects

| Colonne        | Type        | Notes                       |
|----------------|-------------|-----------------------------|
| id             | uuid        | PK                          |
| nom_entreprise | text        |                             |
| siret          | text        |                             |
| telephone      | text        |                             |
| secteur        | text        | Deduit du transcript        |
| ca_estime      | integer     | Mentionne dans l'appel      |
| anciennete_ans | integer     |                             |
| locam_eligible | boolean     | null = inconnu              |
| created_at     | timestamptz |                             |

## Criteres LOCAM eligibilite

Eligible : CA > 500k + SIRET actif +2 ans + pas micro-entrepreneur
Non eligible : micro-entrepreneur, activite < 2 ans
Incertain : donnees non evoquees dans l'appel

## Regles Supabase

- .maybeSingle() jamais .single()
- PATCH avec allowlist de colonnes (pas de mise a jour libre)
- Export CSV disponible sur /api/crm/prospects/export

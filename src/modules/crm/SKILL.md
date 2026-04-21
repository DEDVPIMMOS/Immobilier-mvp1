# Skill — Travailler dans le module CRM

## Quel fichier modifier
| Je veux... | Fichier |
|------------|---------|
| Modifier la liste acquéreurs | acquereurs-list.js |
| Modifier le profil acquéreur | acquereurs.js |
| Prochain move / critères / score history | acquereurs-analytics.js |
| Modifier les biens | biens.js |
| Modifier les dossiers AB | dossiers-ab.js |
| Update situation (vocal/texte) | dossier-situation.js |
| CR suivi J+12 | dossier-cr-suivi.js |
| Actions de relance | actions.js |
| Matchmaker externe (vectoriel) | matchmaker.js |
| Matchmaker interne (portefeuille) | matchmaker-interne.js |
| Préférences agent | preferences.js |

## Pattern query Supabase
- SELECT un : .maybeSingle() au lieu de .single()
- Liste : .order('created_at', { ascending: false }).range(offset, offset + limit - 1)
- JOIN : .select('*, acquereurs!inner(*), biens!inner(*)')
- Score : toujours retourner intention_score (brut) ET score_ajuste + jours_inactif
- Fallback : vue enrichie → table brute → erreur

## Validation obligatoire sur PATCH
- intention_score : 0-10 | prix : >= 0 | typeof check sur strings
- Rate limit IA : 2/min/agent (relance), 5/min/agent (bien LLM)

## Négociation (dossier-nego.js)
POST /dossier/:id/nego {type, montant, note, deadline} → update dossier + timeline + score auto
GET /dossier/:id/nego → historique + progression + écart restant
Types : offre → contre_offre_vendeur → contre_offre_acquereur → accord | refus
Score auto : offre/contre-offre=8, accord=10, refus=3
Fallback gracieux si colonnes nego_ pas encore en base (migration 010)

## Matchmaker interne — calcul de score
Budget (40pts) + Critères nb_pieces/surface/secteur (30pts) + Historique points_forts/dealbreakers (20pts) + Fraîcheur (10pts)
Score déterministe (pas d'appel LLM). Groq 8b optionnel si score > 70% pour recommandation 2 phrases.

## Pièges connus
- biens.statut n'existe PAS en base → dérivé depuis dossiers_ab
- dossier_ab (sans s) vs dossiers_ab (avec s) → TOUJOURS dossiers_ab
- CSV export : UTF-8 BOM '\uFEFF' obligatoire pour Excel

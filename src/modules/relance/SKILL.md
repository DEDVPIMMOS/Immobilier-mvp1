# Skill — Travailler dans le module Relance

## Pipeline frein-first (5 étapes)
1. Collecter contexte (acquéreur + bien + dossier_ab + bullets + timeline)
2. Groq 8b → JSON { frein_principal, frein_source, angle_resolution, recherches_tavily }
3. Tavily → données pour LEVER le frein (timeout 5s, max 4 requêtes)
4. Si mode=pivoter → match_biens_externes RPC (vectoriel)
5. Groq 70b → rédiger relance (80-150 mots)

## Structure relance obligatoire
1. Accroche (prénom si dispo)
2. Reconnaître le frein ("Je comprends que [frein] vous préoccupe")
3. Données Tavily ("je me suis renseigné...")
4. UN point fort du bien (pas plus)
5. CTA doux

## Mots interdits
"n'hésitez pas", "nous sommes ravis", verbatim client (effet surveillance)

## Rate limit : 2/min/agent (Map en mémoire, code 429)

## Fallback
Si aucun frein détecté → relance classique + log warning "no_frein_detected"
Si Tavily échoue → solution humaine ("Je peux me renseigner auprès de...")
Si embedding manquant → skip pivoter, fallback lever_frein

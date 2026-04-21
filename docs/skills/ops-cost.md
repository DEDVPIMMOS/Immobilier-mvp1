---
name: ops-cost
description: Tracking et optimisation des coûts API. Utilise ce skill quand on parle de coûts, tokens, facturation, budget API, ou optimisation des appels LLM.
---

# Coûts API ImmOS

## Coût par action
| Action | APIs appelées | Coût estimé |
|--------|--------------|-------------|
| 1 CR vocal | 1 Deepgram + 1 Groq 70b | ~0.01-0.02 $ |
| 1 relance | 1 Groq 8b + 1-4 Tavily + 1 Groq 70b | ~0.005-0.01 $ |
| 1 enrichissement import | 1 Groq 70b | ~0.005 $ |
| 1 message WhatsApp | API Meta gratuite | 0 $ |

## Monitoring
GET /api/health/costs → usage depuis dernier déploiement
Tracking automatique dans groqFetch (tokens), transcription (seconds), Tavily (calls)

## Optimisation
- Groq 8b pour la planification (pas 70b)
- Tavily timeout 5s (déjà en place)
- MAX_TOKENS 8000 (pas plus que nécessaire)
- Rate limit sur tous les endpoints IA (2-5/min/agent)

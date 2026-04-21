# Skill — Travailler dans le module Analytics

## Fichier unique : analytics.js (302 lignes)

## Ajouter un endpoint stats
1. Ajouter route dans analytics.js
2. Pattern : router.get('/api/mvp2/[route]', async (req, res) => { ... })
3. Filtrer par req.agentId si présent
4. Groq : rate limit 5/min/agent, sanitizeForPrompt sur inputs
5. JSON parse : extractFirstJSON() avec fallback

## Endpoints existants
search (max 20), analyze-response (Groq), tags, activity (max 50),
jobs (paginé max 50), stats, weekly-summary (7j vs 7-14j),
analytics (scores + conversion + top biens), priorites,
predictions/:id (Groq), recommendations/:id

## Patterns
- Promise.all pour queries parallèles
- Dates : .toISOString().split('T')[0] pour comparaison jour
- Tendances : (current - previous) / previous * 100
- Catch vides remplacés par console.warn

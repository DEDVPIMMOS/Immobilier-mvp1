# Skill — Travailler dans le module Auth

## Dev : AUTH_DISABLED=true → req.agentId = null (tout fonctionne sans auth)
## Prod : JWT via Authorization: Bearer <token>

## Ajouter un endpoint protégé
1. Importer { requireAuth, mustHaveAgent } depuis middleware/auth
2. router.get('/route', requireAuth, mustHaveAgent, handler)
3. req.agentId disponible après middleware

## Magic links
- generateMagicToken(agentId) → token string
- verifyMagicToken(token) → { agentId } ou null
- URL : APP_URL/magic-login?token=xxx

## Admin
- Protégé par header X-Admin-Secret (valeur = ADMIN_SECRET env var)
- Rate limit : 5 tentatives/IP/15min
- Logs : emails anonymisés (jo***@gmail.com)

## Backfill (admin.js)
- backfill-job/:jobId → enrichit structured_output via Groq + upsert acquéreur
- backfill-dossiers-ab → crée dossiers_ab manquants depuis jobs existants
- seed-action / seed-acquereur → données de test

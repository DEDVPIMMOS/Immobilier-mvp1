# Déploiement — ImmOS

## ⚡ Auto-déploiement (Railway)

```
Push sur main → Railway détecte → Build & déploiement auto en ~2 min
```

**Aucune action manuelle requise.**

### Environment variables (Railway)

Railway lit depuis `.env` local lors du build, puis injecte les secrets de production.

Secrets configurés :
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `GROQ_API_KEY`
- `DEEPGRAM_API_KEY`
- `ASSEMBLYAI_API_KEY`
- `JWT_SECRET`
- `ADMIN_SECRET`
- `AUTH_DISABLED`

### Logs

```bash
# Voir logs Railway en direct
railway logs

# Ou via dashboard : https://railway.app
```

---

## 🔍 Vérifications avant commit

**Obligatoire** : Ne push que du code testé.

```bash
# 1. Tests
npm test

# 2. Syntaxe JS
node -c server.js

# 3. Vérifier .env ne sera pas commit
git status | grep ".env"  # Ne doit rien afficher

# 4. Vérifier dépendances
npm audit  # Attention aux vulnérabilités
```

---

## 🚀 Rollback d'urgence

Si bug critique après push :

### Option A : Revert commit (safest)
```bash
git revert <commit-hash>
git push origin main
# Railway redéploie automatiquement
```

### Option B : Hotfix rapide
```bash
git fix/issue-xyz
git commit -m "fix: description urgente"
git push origin main
```

### Option C : Pause manuelle (Railway)
- Arrêter le service dans Railway dashboard
- Faire hotfix localement
- Push quand prêt

---

## 🔐 Sécurité

### Secrets JAMAIS en git

`.env` est dans `.gitignore` — ✅ Sûr.

Vérifier avant chaque commit :
```bash
git diff --cached | grep -i "key\|secret\|token"  # Ne doit rien afficher
```

### Rate limits

Groq & Deepgram ont des limites :
- **Groq** : ~1M tokens/min
- **Deepgram** : ~100 req/min (plan gratuit)
- **AssemblyAI** : Async (pas de limite stricte)

Surveillance : logs Railway.

---

## 📊 Monitoring

### Métriques importantes

| Métrique | Seuil alerte |
|----------|-------------|
| Uptime | < 99% |
| Response time | > 5s |
| Error rate | > 5% |
| Job processing | > 10 min pour 45 min audio |

### Health check

```bash
# Vérifier service est up
curl https://immobilier-mvp2-production-production.up.railway.app/health

# Expected response
{
  "status": "ok",
  "database": "connected",
  "services": { "supabase": true, "groq": true }
}
```

---

## 🐛 Debugging en production

### Accès logs

```bash
# Railway CLI
railway logs --tail

# Ou dashboard : railway.app → Logs
```

### Erreur courante : Supabase RLS

Si `401 Unauthorized` :
1. Vérifier JWT token valide
2. Vérifier RLS policy permet agent_id
3. Vérifier JWT_SECRET identique local/prod

### Erreur courante : Timeout Groq

Si génération CR timeout :
1. Vérifier GROQ_API_KEY valide
2. Vérifier pas rate-limited (error 429)
3. Fallback à AssemblyAI si Deepgram échoue

---

## 📋 Checklist pre-deploy

- [ ] Tests passingent (npm test)
- [ ] Pas de .env en commit (git status)
- [ ] Pas de console.log sensibles
- [ ] Messages commit clairs en français
- [ ] Feature branchée depuis main récent

---

**Cf.** `CONTRIBUTING.md` pour conventions

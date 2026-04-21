# 📋 PLAN DEMAIN - 6h pour +2 jours d'avance

**Date** : 26 février 2026  
**Durée** : 6 heures (3 sessions de 2h)  
**Objectif** : Passer de "proto fonctionnel" à "MVP2 complet testable"

---

## 📊 Vue d'ensemble des 3 sessions

| Session | Durée | Étapes | Objectif |
|---------|-------|--------|----------|
| **1. DB + Routes** | 2h | SQL feedbacks + Extraire routes MVP2 | Backend modulaire + feedback tracking |
| **2. PROMPT V2 + Tests** | 2h | Migrer PROMPT 1 V2 + Tests upload | Pipeline complète fonctionnelle |
| **3. Frontend + Polish** | 2h | Nettoyer UI + Optimisations finales | MVP2 prêt démo |

---

## 🔴 SESSION 1 - DB + ROUTES (2h)

### Étape 1.1 : Exécuter migration feedbacks (10 min)

**Fichier** : `/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/docs/ADD_FEEDBACKS_TABLE.sql`

**Action** : 
1. Ouvrir Supabase SQL Editor
2. Copier TOUT le contenu de `ADD_FEEDBACKS_TABLE.sql`
3. Coller dans l'éditeur
4. Cliquer RUN
5. **Checkpoint** : Pas d'erreur, table `feedbacks` créée

**SQL qui s'exécute** :
```sql
CREATE TABLE feedbacks (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    job_id UUID REFERENCES jobs(id) ON DELETE CASCADE,
    agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
    type TEXT NOT NULL,
    severity TEXT DEFAULT 'medium',
    message TEXT,
    details JSONB,
    resolved BOOLEAN DEFAULT FALSE,
    resolution_notes TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);
```

---

### Étape 1.2 : Créer fichier routes/mvp2.js (60 min)

**Objectif** : Extraire 23 routes `/api/mvp2/*` dans un fichier Express Router séparé

**Étapes détaillées** :

#### 1.2.1 : Créer le fichier router
```bash
mkdir -p /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/routes
touch /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/routes/mvp2.js
```

#### 1.2.2 : Copier template de base dans routes/mvp2.js
```javascript
const express = require('express');
const router = express.Router();

// Middlewares auth (importés depuis server.js via exports)
// À importer : requireAuth, mustHaveAgent

// ====== ROUTES MVP2 ======

// GET /api/mvp2/diagnostic
router.get('/diagnostic', async (req, res) => {
  // CODE ICI (copié depuis server.js ligne 1895-1980)
});

// GET /api/mvp2/jobs
router.get('/jobs', async (req, res) => {
  // CODE ICI (copié depuis server.js ligne 1982-2050)
});

// ... (23 routes total)

module.exports = router;
```

#### 1.2.3 : Identifier les 23 routes à extraire

**Sources dans server.js** (à copier ligne par ligne) :
1. GET /api/mvp2/diagnostic (ligne ~1895)
2. GET /api/mvp2/jobs (ligne ~1982)
3. GET /api/mvp2/job/:jobId (ligne ~2050)
4. GET /api/mvp2/acquereurs (ligne ~2080)
5. GET /api/mvp2/acquereurs/export (ligne ~2100)
6. GET /api/mvp2/acquereurs/:id (ligne ~2140)
7. GET /api/mvp2/biens (ligne ~2190)
8. GET /api/mvp2/bien/:id (ligne ~2340)
9. GET /api/mvp2/bien/:id/cr-j7 (ligne ~2300)
10. GET /api/mvp2/actions (ligne ~2370)
11. GET /api/mvp2/actions/:id (ligne ~2400)
12. POST /api/mvp2/actions (ligne ~2430)
13. PATCH /api/mvp2/actions/:id (ligne ~2500)
14. + 9 autres routes (GET/POST)
15-23. Autres routes dossiers_ab, priorities, predictions, recommendations, etc

**Checkpoint** : Trouver tous les `app.get('/api/mvp2'` et `app.post('/api/mvp2'` dans server.js

**Commande pour lister les routes** :
```bash
grep -n "app\.\(get\|post\|put\|delete\|patch\)('/api/mvp2" /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/server.js
```

#### 1.2.4 : Extraire le code

**Pour chaque route** :
1. Copier le bloc entier (y compris la fonction async complète)
2. Remplacer `app.get(...)` par `router.get(...)`
3. Remplacer `app.post(...)` par `router.post(...)`
4. Garder EXACTEMENT la même logique

**Exemple (diagnostic)** :
```javascript
// GET /diagnostic → GET /api/mvp2/diagnostic
router.get('/diagnostic', requireAuth, mustHaveAgent, async (req, res) => {
  // CODE COPIÉ EXACTEMENT COMME DANS SERVER.JS
});
```

#### 1.2.5 : Vérifier dépendances

Ajouter en haut de routes/mvp2.js :
```javascript
const express = require('express');
const router = express.Router();

// Fonctions utilitaires (à importer depuis server.js ou redéfinir)
// - supabase (instance globale)
// - requireAuth, mustHaveAgent (middlewares)
// - utilitaires : calculatePriorite, calculateNextDate, updateJob, etc
```

#### 1.2.6 : Modifier server.js pour importer le router

**Ligne à trouver** : Après `app.use(express.json())` (vers ligne ~120)

**Ajouter** :
```javascript
// Import routes MVP2
const mvp2Routes = require('./routes/mvp2');
app.use('/api/mvp2', mvp2Routes);
```

**PUIS SUPPRIMER** toutes les routes `/api/mvp2/*` de server.js (pour éviter doublons)

#### 1.2.7 : Exporter les variables globales

**Problème** : routes/mvp2.js ne peut pas accéder à `supabase`, `requireAuth`, etc

**Solution 1** (Simple) : Passer via `req.app.locals`

En haut de server.js :
```javascript
app.locals.supabase = supabase;
app.locals.requireAuth = requireAuth; 
app.locals.mustHaveAgent = mustHaveAgent;
app.locals.updateJob = updateJob;
// ... autres utils
```

En haut de routes/mvp2.js :
```javascript
module.exports = (app) => {
  const router = express.Router();
  const { supabase, requireAuth, mustHaveAgent } = app.locals;
  // routes ici
  return router;
};
```

Puis dans server.js :
```javascript
app.use('/api/mvp2', require('./routes/mvp2')(app));
```

**Checkpoint** : `npm start` compile sans erreurs

---

### Étape 1.3 : Tester les routes (30 min)

```bash
# Test diagnostic
curl http://localhost:3000/api/mvp2/diagnostic -H "Authorization: Bearer test"

# Test jobs
curl http://localhost:3000/api/mvp2/jobs -H "Authorization: Bearer test"

# Test biens (avec enrichissement)
curl http://localhost:3000/api/mvp2/biens -H "Authorization: Bearer test" | jq '.[0]'
```

**Checkpoint** : Toutes les routes retournent des données (même si vides)

---

## 🟡 SESSION 2 - PROMPT V2 + TESTS (2h)

### Étape 2.1 : Analyser PROMPT 1 V2 dans niv (30 min)

**Objectif** : Voir si PROMPT_V2 existe ailleurs et le comparer avec VERSION ACTUELLE

**Commandes** :
```bash
# Chercher PROMPT_V2 dans niv worktree
find /Users/joachim/.cursor/worktrees/immoilier_mvp_1/niv -name "*.js" -o -name "*.md" | xargs grep -l "PROMPT.*V2\|ANALYSE_PROMPT" 2>/dev/null | head -5

# Chercher dans pea também
find /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea -name "*.js" | xargs grep "STRUCTURED_SYSTEM\|PROMPT" | head -3
```

**Résultat attendu** :
- Si PROMPT V2 existe : copier et comparer
- Si pas trouvé : continuer avec STRUCTURED_SYSTEM actuel

**Checkpoint** : Documenter les différences (si existe)

---

### Étape 2.2 : Tester pipeline upload end-to-end (1h)

**Si un fichier audio test existe** : `/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/storage/audio/test*.wav`

**Sinon** : Créer un test synthétique

#### Option A : Utiliser un fichier réel
```bash
# Lister les fichiers audio existants
ls -lah /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/storage/audio/

# Si vide : créer un test audio court (5s silence)
ffmpeg -f lavfi -i anullsrc=r=16000:cl=mono -t 5 -q:a 9 -acodec libmp3lame /tmp/test_audio.mp3
```

#### Option B : Tester via HTTP POST

```bash
# 1. Langage les dossiers
cd /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea

# 2. Ouvrir http://localhost:3000/upload dans navigateur
# OU via curl (avec fichier réel) :

curl -X POST http://localhost:3000/upload \
  -F "mode=dictee" \
  -F "file=@/tmp/test.mp3" \
  -F 'meta={"nom_acquereur":"Test","adresse":"5 rue Test"}' \
  -H "Authorization: Bearer test"
```

**Output attendu** :
```json
{
  "job_id": "xxx",
  "status": "PROCESSING"
}
```

#### Monitorer le job
```bash
# Attendre 30s puis checker
sleep 30
curl http://localhost:3000/api/mvp2/job/JOB_ID_ICI \
  -H "Authorization: Bearer test" | jq '.status, .output_vendor'
```

**Checkpoint** : 
- Job passe en DONE
- `output_vendor` et `output_internal` sont remplis
- `structured_output` contient les champs attendus
- `verification_requise` est bool (true/false selon hallucination)

---

### Étape 2.3 : Tester route feedback (30 min)

```bash
# 1. Lister un job existant
curl http://localhost:3000/api/mvp2/jobs \
  -H "Authorization: Bearer test" | jq '.[0].id'

# 2. Soumettre un feedback
curl -X POST http://localhost:3000/api/feedback \
  -H "Content-Type: application/json" \
  -d '{
    "job_id":"JOB_ID_ICI",
    "type":"hallucination",
    "severity":"medium",
    "message":"Trop de champs remplis pour audio court"
  }' | jq

# 3. Vérifier en DB (Supabase)
#    SELECT * FROM feedbacks WHERE job_id = 'JOB_ID_ICI';
```

**Checkpoint** : Feedback créé en DB, API retourne 200 OK

---

## 🟢 SESSION 3 - FRONTEND + POLISH (2h)

### Étape 3.1 : Vérifier biens.html fonctionnelle (20 min)

```bash
# Ouvrir dans navigateur
http://localhost:3000/biens.html

# Vérifier :
# - Charge la liste des biens
# - Affiche adresse, nb_visites_30j, top_acquereur
# - Badges statut
# - Pas d'erreurs console (F12)
```

**Si erreurs** :
- Checker CORS headers
- Vérifier route `/api/mvp2/biens` retourne data
- Fixer chemins des images/assets

---

### Étape 3.2 : Nettoyer et optimiser (60 min)

#### 3.2.1 : Audit console
```bash
# Voir les logs serveur pour erreurs/warnings
# Dans terminal : npm start

# Chercher des ⚠️ ou ❌ warnings
grep -i "error\|warn\|deprecated" /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/server.js | wc -l
```

#### 3.2.2 : Nettoyer index.html (si existe)

```bash
# Vérifier que page d'accueil est clean
cat /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/public/index.html | head -20
```

**À ajouter si manquant** :
- Navigation vers biens.html
- Lien vers /upload
- Lien vers /dashboard

#### 3.2.3 : Optimiser package.json

```bash
# Vérifier dépendances
cat /Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/package.json | grep "dependencies"

# S'assurer que nodemon est en devDependencies
npm list nodemon --depth=0
```

#### 3.2.4 : Ajouter .env.example

Créer `/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/.env.example` :
```bash
# Supabase
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_ANON_KEY=xxx
SUPABASE_SERVICE_ROLE_KEY=xxx

# LLM
LLM_BASE_URL=api.groq.com/openai/v1
LLM_API_KEY=xxx
LLM_MODEL=llama-3.3-70b-versatile

# Transcription
DEEPGRAM_API_KEY=xxx
ASSEMBLYAI_API_KEY=xxx
GROQ_API_KEY=xxx

# Optional
RESEND_API_KEY=xxx
WEBHOOK_URL=xxx
AUTH_DISABLED=true
```

---

### Étape 3.3 : Documentation finale (40 min)

Créer `/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/README_MVP2.md` :

```markdown
# Immoilier MVP2 - Système Audio CR Visite

## Architecture

```
pea/
├── server.js (3200+ lignes)
│   ├── LLM config (callLLMChat universel)
│   ├── Transcription (Deepgram → AssemblyAI → Groq)
│   ├── Pipeline audio → CR
│   └── Routes publiques
├── routes/
│   └── mvp2.js (23 routes protégées par auth)
├── public/
│   ├── index.html (landing)
│   ├── upload.html (upload audio + meta)
│   ├── biens.html (liste enrichie)
│   └── dashboard/ (vues)
├── docs/
│   ├── MIGRATION_MVP2_MINIMAL_FINAL.sql
│   ├── ADD_FEEDBACKS_TABLE.sql
│   └── PLAN_DEMAIN.md (ce fichier)
└── storage/audio (fichiers WAV)

```

## Démarrage

```bash
cd pea
npm install
npm start  # port 3000
npm run dev  # avec nodemon
```

## Routes MVP2 principales

| Route | Méthode | Description |
|-------|---------|-------------|
| /api/mvp2/diagnostic | GET | État complet (debug) |
| /api/mvp2/jobs | GET | Tous les jobs filtrés par agent |
| /api/mvp2/biens | GET | Biens enrichis (visites, top acquereur) |
| /api/mvp2/acquereurs | GET | Liste acquéreurs |
| /api/mvp2/actions | GET | Actions de suivi |
| POST /api/feedback | Soumettre feedback hallucination/erreur |

## Vérification hallucination

- Chaque job généré inclut : `verification_requise`, `hallucination_ratio`, `hallucination_details`
- Si `verification_requise = true` → feedback requis avant utilisation
- Route `/api/feedback` pour logger les hallucinations confirmées

## Tests

```bash
# Test upload
curl -X POST http://localhost:3000/upload \
  -F "mode=dictee" \
  -F "file=@audio.mp3"

# Test routes
curl http://localhost:3000/api/mvp2/biens \
  -H "Authorization: Bearer test"

# Test feedback
curl -X POST http://localhost:3000/api/feedback \
  -H "Content-Type: application/json" \
  -d '{"job_id":"xxx","type":"hallucination"}'
```

```

**Checkpoint** : Document créé, lisible et complet

---

## 📋 CHECKSUMS (validation finale)

Après SESSION 3, vérifier :

- [ ] 23 routes extraites dans `routes/mvp2.js`
- [ ] `npm start` lance sans erreurs
- [ ] Route `/api/mvp2/diagnostic` retourne 200 OK
- [ ] Table `feedbacks` créée en DB
- [ ] Fichier `biens.html` affiche les données enrichies
- [ ] `.env.example` créé
- [ ] `README_MVP2.md` documenté
- [ ] Pas de warnings dans console/logs

---

## 🎯 RÉSULTAT FINAL

Après 6 heures :

✅ Backend robuste (routes modulaires)  
✅ BD complète (feedbacks, dossiers_ab, v_dossiers_ab)  
✅ Hallucination detection fonctionnelle  
✅ Frontend de base (biens.html)  
✅ Tout documenté et testable  

**Prêt pour** : Déploiement test / Présentation client / Phase 2 (frontend dashboard complète)

---

## 🆘 EN CAS DE BLOCAGE

| Problème | Solution |
|----------|----------|
| Routes `/api/mvp2/*` non trouvées | Vérifier import dans server.js ligne ~120 |
| Table `feedbacks` erreur | Exécuter ADD_FEEDBACKS_TABLE.sql en Supabase |
| `npm start` EADDRINUSE | `pkill -f "node server.js"` puis relancer |
| `verification_requise` undefined | Vérifier `detectHallucination()` appelée après generateStructuredReports |
| biens.html vide | Checker `/api/mvp2/biens` retourne des données |

---

**Bonne chance demain ! 🚀**

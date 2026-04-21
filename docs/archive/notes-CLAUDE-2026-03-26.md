# CLAUDE.md — Immoilier MVP2

## Projet
CRM immobilier IA. Upload audio de visite → transcription → CR Vendeur/Interne auto-générés → suivi acquéreurs/biens/actions.

- **Stack** : Node.js/Express + Supabase (PostgreSQL) + Vanilla HTML/JS
- **Repo** : `github.com/Awtznator/Immobilier-mvp1`, branche `mvp2`
- **Port** : 3000

## Commandes

```bash
# Démarrer le serveur
cd "/Users/joachim/immoilier mvp 1" && node server.js

# Redémarrer (kill + relaunch)
cd "/Users/joachim/immoilier mvp 1" && kill $(lsof -ti:3000) 2>/dev/null; node server.js

# Sync worktree → serveur local (après édition dans worktree)
cp "/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/public/"*.html "/Users/joachim/immoilier mvp 1/public/"
cp "/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/server.js" "/Users/joachim/immoilier mvp 1/server.js"

# Sync serveur local → worktree (après édition locale)
cp "/Users/joachim/immoilier mvp 1/public/"*.html "/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/public/"
cp "/Users/joachim/immoilier mvp 1/server.js" "/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea/server.js"

# Git push (toujours depuis le worktree)
cd "/Users/joachim/.cursor/worktrees/immoilier_mvp_1/pea" && git add -A && git commit -m "message" && git push origin mvp2

# Tester un endpoint
curl -s http://localhost:3000/api/mvp2/biens | head -c 500
curl -X POST http://localhost:3000/api/mvp2/bien -H "Content-Type: application/json" -d '{"adresse":"test"}'
```

## Architecture fichiers

```
server.js                    # ~5100 lignes — Express, tous les endpoints, pipelines IA
public/
  dashboard-frontend.html    # Dashboard principal : 3 onglets (Actions/Acquéreurs/Biens)
  upload.html                # Upload audio visite (dictée ou import fichier)
  dossier-ab.html            # Fiche acquéreur détaillée (timeline, CRs, notes)
  job.html                   # Résultat transcription (CR Vendeur/Interne, édition, partage)
  biens.html                 # Liste des biens avec modal création
  actions.html               # Todo list des actions (Fait/Reporter/Perdu)
  bien.html                  # Fiche d'un bien individuel
  matchmaker.html             # Matching acquéreur-bien
  login.html / register.html # Auth (désactivée en local)
.env                         # Clés API (JAMAIS commit — voir .env.example)
ffmpeg                       # Binaire ffmpeg local (pas Homebrew)
```

## Endpoints API principaux

| Méthode | Route | Description |
|---------|-------|-------------|
| GET | `/api/mvp2/biens` | Liste biens + nb_visites_30j + top_acquereur |
| POST | `/api/mvp2/bien` | Créer un bien (adresse required, unique) |
| GET | `/api/mvp2/acquereurs` | Liste acquéreurs (page, limit) |
| GET | `/api/mvp2/acquereurs/search?q=` | Recherche acquéreurs |
| GET | `/api/mvp2/dossier/:id` | Dossier AB complet (profil, CRs, timeline) |
| POST | `/api/mvp2/action` | Créer une action (acquereur_id, type_action, note) |
| GET | `/api/mvp2/actions` | Liste actions à faire |
| POST | `/api/mvp2/upload` | Upload audio (multipart FormData) |
| GET | `/api/job/:id` | Status/résultat d'un job de transcription |

## Règles pour Claude Code

### Workflow obligatoire
1. **LIRE le fichier en entier** avant toute modification
2. **Modifier dans le dossier serveur** (`/Users/joachim/immoilier mvp 1/`)
3. **Copier vers le worktree** après modification
4. **Commiter depuis le worktree** uniquement
5. **Ne JAMAIS commit le .env**

### Code style
- Vanilla JS ES5-compat dans les fichiers HTML (pas de `const/let` côté client sauf dans dashboard-frontend.html qui utilise ES6)
- `var` + `function(){}` dans upload.html, biens.html, actions.html, dossier-ab.html
- Template literals OK dans dashboard-frontend.html et server.js
- Toujours échapper les données utilisateur avec `esc()` ou `escHtml()` avant innerHTML
- Pas de framework CSS — tout en vanilla inline ou `<style>`

### Charte graphique TOIT||
- Fond : `#0f1923` (sombre bleu-nuit)
- Cards : `rgba(235,230,220,0.04)` avec `backdrop-filter: blur(20px)`
- Accent : `#D4AF37` (or)
- Texte : `#EBE6DC` (crème)
- Texte secondaire : `rgba(235,230,220,0.6)`
- Borders : `rgba(235,230,220,0.12)`
- Vert succès : `#10B981`
- Orange warning : `#F59E0B`
- Rouge erreur : `#EF4444`
- Font titre : `Playfair Display`
- Font body : `Inter`
- Border radius cards : `24px`, boutons `20px`, inputs `12px`

### Auth
- `AUTH_DISABLED=true` en local → `req.agentId = null`
- En prod : JWT via `Authorization: Bearer <token>`
- Toujours passer `headers['Authorization'] = 'Bearer ' + localStorage.getItem('auth_token')` dans les fetch côté client

### Supabase
- Tables principales : `biens`, `acquereurs`, `dossiers_ab`, `jobs`, `timeline_events`, `actions`
- Contrainte unique sur `biens.adresse` → code 23505 si doublon
- `agent_id` sur toutes les tables (multi-tenant, nullable en local)

## Bugs connus à fixer

### CRITIQUES (bloquent des fonctionnalités)
1. **server.js ~ligne 999** : `regenCount` undefined → devrait être `regenCountForTarget`
2. **server.js ~ligne 1458** : `dataToUpdate` hors scope dans `ensureInitialAction()` → utiliser `job.output_vendor`
3. **server.js ~ligne 1583** : `CHUNK_DURATION_SEC` jamais déclaré → ajouter `const CHUNK_DURATION_SEC = 600;`

### MODÉRÉS
4. Adresse "146 boulevard vincent auriol" en double (casse différente) — donnée sale à nettoyer en SQL
5. Badge statut biens toujours "Froid" (pas de colonne `statut` dans table `biens` côté Supabase)
6. `top_acquereur` parfois string parfois object → standardiser côté serveur

## Collaborateur
- Ton associé travaille aussi sur la branche `mvp2`
- **Toujours `git pull origin mvp2`** avant de commencer à éditer
- Ses fichiers : upload.html, actions.html, biens.html
- Fichiers Joachim : server.js, dashboard-frontend.html

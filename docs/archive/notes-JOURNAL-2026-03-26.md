# JOURNAL — Immoilier / TOIT Immobilier

> Copilote technique : Claude Code (Anthropic)
> Fondateur : Joachim
> Repo GitHub : Awtznator/Immobilier-mvp1 (branche `main` = ce qui est déployé sur Railway)
> Worktree actif : `pea` (branch `mvp2`) — c'est d'ici que tout est édité et pushé

---

## HISTORIQUE DU PROJET

### Ce qu'on a construit

Immoilier est un SaaS IA pour agents immobiliers français.
L'agent enregistre une visite (audio ou dictée), l'app transcrit, analyse avec l'IA,
et génère deux comptes-rendus : un pour le propriétaire (vendeur), un pour le manager (interne).
En plus du CR, elle crée automatiquement une fiche acquéreur avec score d'intention,
budget, objections, et planifie les relances.

---

### Architecture technique

```
server.js          ← Cerveau de l'app. ~3000 lignes. Gère TOUT :
                     upload audio, transcription, LLM, pipeline, routes API, auth.

public/
  upload.html      ← Formulaire de visite. 7 champs requis + audio (import ou dictée micro).
                     Draft sauvegardé en localStorage. Redirect vers /job/:id après upload.
  job.html         ← Affichage du CR généré. Polling toutes les 3s jusqu'à status=DONE.
                     2 onglets : CR vendeur / CR manager. Bouton copier. Régénération (max 2x).
  dashboard-frontend.html  ← SPA principale (hash routing). Onglets : Accueil / Actions /
                             Acquéreurs / Biens. Point d'entrée : /mvp2.
  dashboard.html   ← Ancienne page acquéreurs simple. Appelle /api/mvp2/acquereurs.
                     Garde en place pour compatibilité.
  actions.html     ← Liste des actions de suivi du jour. Date picker + modal "Marquer fait".
  biens.html       ← Liste des biens avec nb visites 30j et meilleur acquéreur.
  dossier-ab.html  ← Détail d'un dossier acquéreur/bien. Timeline, actions suggérées.
  login.html       ← Formulaire de connexion agent (JWT).
  register.html    ← Formulaire d'inscription agent.

services/
  auth.js          ← hashPassword, verifyPassword, generateToken, verifyToken (JWT).
  email.js         ← Envoi email via Resend (CR vendeur).
  sms.js           ← Envoi SMS via Twilio (relances acquéreurs).
  magic-link.js    ← Génération/vérification tokens magic link (connexion sans mot de passe).

validation/
  mvp2-schemas.js  ← Schémas Zod pour valider les corps des requêtes API MVP2.

routes/
  mvp2.js          ← Router Express annexe (routes supplémentaires MVP2, monté séparément).

Dockerfile         ← Alpine Linux + apk ffmpeg + npm ci --omit=dev. Build Railway ~90s.
CLAUDE.md          ← Contexte projet pour Claude Code (palette, conventions, règles).
tasks/lessons.md   ← Leçons apprises en cours de dev (pièges à ne pas répéter).
PLAN_DEMAIN.md     ← Plan de session du 26 fév 2026 (partiellement exécuté).
```

---

### Stack technique

| Composant | Technologie | Pourquoi |
|-----------|-------------|----------|
| Backend | Node.js + Express | Simple, rapide à déployer |
| Base de données | Supabase (PostgreSQL) | BDD + stockage audio + auth |
| LLM (analyse) | Groq — llama-3.3-70b | Gratuit, rapide, FR correct |
| Transcription principale | Deepgram | Rapide, bonne qualité FR |
| Transcription fallback | AssemblyAI | Plus lent (~20min) mais plus précis |
| Audio conversion | ffmpeg (Alpine) | Convertit n'importe quel format en WAV 16kHz |
| Déploiement | Railway | Simple, CI/CD depuis GitHub main |
| Frontend | Vanilla HTML/CSS/JS | Pas de framework, léger, rapide |
| Design system | TOIT : #2A3A4F / #D4AF37 / #EBE6DC + Playfair Display |

---

### Tables Supabase principales

| Table | Rôle |
|-------|------|
| `jobs` | Chaque upload crée un job. Contient audio_url, transcription, CR vendeur, CR manager, structured_output (JSON IA), statut. |
| `acquereurs` | Fiche acquéreur créée/mise à jour après chaque job DONE. Contient score, budget, objections, points forts, date relance. |
| `biens` | Un bien = une adresse. Créé automatiquement à l'upload si adresse inconnue. |
| `dossiers_ab` | Lien entre un acquéreur et un bien. Créé par SQL backfill. |
| `actions_suivi` | Actions de relance planifiées. Liées à un acquéreur + bien + job. |
| `timeline_events` | Historique événements sur un dossier (visite, relance, offre...). |
| `agents` | Comptes agents. Chaque job/acquéreur est lié à un agent_id. |
| `v_dossiers_ab` | VUE SQL — joint dossiers_ab + jobs pour afficher nom/email acquéreur depuis input_meta_json. |

---

### Pipeline complète (quand un agent uploade une visite)

```
1. POST /api/upload
   → Multer reçoit l'audio
   → Insertion job en DB (status: UPLOADED)
   → setImmediate → convertToWav()

2. convertToWav()
   → ffmpeg : audio quelconque → WAV 16kHz mono
   → Upload WAV sur Supabase Storage
   → runTranscriptionPipeline()

3. runTranscriptionPipeline()
   → Si mode=dictee : analyzeDictation() → LLM léger → checkpoints + bullets
   → Si mode=visite : Deepgram → transcription texte → cleanTranscript()
     → Si Deepgram échoue : AssemblyAI (polling jusqu'à 50min)

4. generateStructuredReports()
   → LLM Groq avec STRUCTURED_SYSTEM prompt
   → Retourne JSON structuré : cr_vendeur, cr_manager, profil_social,
     analyse_decision, contraintes, accroches_relance, action_immediate

5. parseStructuredOutput()
   → Valide et normalise le JSON LLM
   → Protège contre hallucinations (champs manquants, types incorrects)

6. Sauvegarde job (status: DONE)
   → output_vendor, output_internal, structured_output en DB

7. linkBienToJob()
   → Cherche le bien par adresse, le crée si nouveau
   → Met à jour jobs.bien_id

8. upsertAcquereurFromJob()
   → Cherche l'acquéreur par email, le crée ou met à jour
   → Merge dealbreakers, objections, points_forts sur plusieurs visites
   → Met à jour jobs.acquereur_id

9. ensureInitialAction()
   → Crée une action de relance dans actions_suivi si aucune n'existe
```

---

### Authentification

- En **production** : JWT (jsonwebtoken). L'agent se connecte via `/login.html`, reçoit un token, stocké en localStorage.
- En **dev/Railway demo** : `AUTH_DISABLED=true` → tous les filtres `agent_id` sont désactivés, toutes les données sont visibles.
- `requireAuth` : middleware qui vérifie le token ou bypass si AUTH_DISABLED.
- `mustHaveAgent` : middleware qui exige un agent_id ou bypass si AUTH_DISABLED.

---

### Décisions techniques importantes

1. **ffmpeg via Alpine (`apk add ffmpeg`)** et non npm `ffmpeg-static` — la dépendance npm télécharge 60MB à chaque build Railway, causant des builds de 18 minutes. La version Alpine est en cache Docker → builds ~90 secondes.

2. **v_dossiers_ab = VUE, pas TABLE** — la vue joint `dossiers_ab` + `jobs` pour enrichir avec les noms depuis `input_meta_json`. La table `acquereurs` peut avoir `nom=null` si créée hors du flow normal. Le backend enrichit automatiquement depuis v_dossiers_ab quand nom est null.

3. **Hash routing SPA** dans dashboard-frontend.html : pas de navigation HTTP, tout en JavaScript. URL : `/mvp2#/acquereurs`, `/mvp2#/acquereur/:id`, etc.

4. **Dual transcription** : Deepgram en priorité (rapide), AssemblyAI en fallback si Deepgram échoue. AssemblyAI peut prendre jusqu'à 50 minutes.

5. **STRUCTURED_SYSTEM prompt** : Le LLM produit un JSON strict avec 6 blocs. Le parsing est ultra-défensif (normalizeSource, validation de chaque champ) pour éviter que des hallucinations cassent l'app.

---

### Bugs connus et points fragiles

| # | Bug / Fragilité | Statut |
|---|----------------|--------|
| 1 | `dossiers_ab` peut être vide → dashboard acquéreurs vide | SQL backfill à exécuter une fois dans Supabase |
| 2 | `acquereurs.nom` = null pour certains comptes créés hors du flow | Corrigé côté API : enrichissement via v_dossiers_ab |
| 3 | `actions.html` retourne 404 sur Railway (version old déployée) | Redeploy Railway déclenché le 04/03/2026 |
| 4 | `/api/mvp2/acquereur/:id` retournait adresse "—" dans historique | Corrigé : jointure biens pour bien_adresse |
| 5 | AssemblyAI peut timeout après 50 minutes sur un long audio | Erreur explicite retournée à l'utilisateur |
| 6 | `acquereur_contact` peut être un téléphone au lieu d'un email | La fonction upsert n'indexe que sur email, les numéros de tél passent comme "email" |
| 7 | `dossier-ab.html` utilise des emojis (📍📧) | Acceptable pour MVP, à remplacer par SVG pour version commerciale |

---

## ENTRÉES QUOTIDIENNES

---

## 04/03/2026

- **Fait :**
  - Audit complet de toute l'app (8 problèmes identifiés)
  - Fix `historique_visites` : jointure biens pour afficher les adresses (plus de "—")
  - Fix liste acquéreurs : table 5 colonnes → cards mobiles (nom + score + date relance)
  - Fix FAB "Nouvelle visite" : bouton doré fixé en bas du dashboard SPA
  - Fix actions : badge "En retard" rouge si date_prevue < aujourd'hui + formatDate lisible
  - Fix section dupliquée : "Dossiers AB" supprimé du profil acquéreur (identique à Historique)
  - Fix couleurs : `actions.html` et `biens.html` alignées sur `#2A3A4F` (spec CLAUDE.md)
  - Fix `/api/mvp2/acquereurs` : enrichissement automatique depuis `v_dossiers_ab` quand nom=null → les vrais noms s'affichent (drippyr3d, Thomas Dupont…)
  - Fix prompt IA (A2) : ajout `accroches_relance` + `priorites_acheteur` au schéma JSON → le LLM produit maintenant ces champs
  - Profil acquéreur enrichi (A1) : sections Budget + Signaux (vert/amber/rouge)
  - Accueil enrichi (A3) : liste chauds par nom + badge confiance + compteurs solide/fragile
  - Redéploiement Railway forcé (build bloqué sur ancienne version)
  - Création JOURNAL.md et commentaires server.js

- **Bloqué sur :**
  - Railway build en cours au moment de la rédaction (vérifier dans 2-3 minutes)
  - `dossiers_ab` toujours vide → dossier-ab.html retourne 404 (nécessite SQL manuel)

- **Prochaine étape :**
  - Exécuter le SQL backfill `dossiers_ab` dans Supabase (2 min)
  - Ajouter bouton "Voir dossier acquéreur" dans job.html après un CR prêt
  - Afficher le CR vendeur directement dans la fiche acquéreur
  - Restructurer l'accueil : liste des 3 acquéreurs les plus urgents au lieu de KPIs froids

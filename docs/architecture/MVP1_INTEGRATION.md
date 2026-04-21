# MVP1 — Documentation technique pour intégration MVP2

**Objectif** : documenter le MVP1 tel qu’il existe (reverse-engineered) pour permettre au MVP2 (dashboard Actions / Acquéreurs / Biens, dossiers AB, actions_suivi, CR J+7) de s’appuyer dessus sans inventer.

---

## A) Architecture réelle MVP1

### Stack exacte

| Couche | Technologie | Où ça tourne |
|--------|-------------|--------------|
| **Front** | HTML/JS vanilla (`public/upload.html`, `public/job.html`) | Même processus que le backend |
| **Backend** | Node.js + Express (`server.js`) | `npm start` (port 3000), déployable sur Railway |
| **Worker** | Aucun worker séparé | Traitement synchrone dans le même processus (setImmediate après upload) |
| **DB** | Supabase (PostgreSQL) | Cloud Supabase |
| **Storage** | Supabase Storage (bucket `audio`) + disque local (`storage/audio/`) | Bucket public, URL publiques |

**APIs externes** : Deepgram (transcription), AssemblyAI (fallback), Groq (LLM uniquement).

### Flux upload → DONE

```
1. POST /api/upload (multer)
   → Fichier sauvegardé : storage/audio/{uuid}_original.{ext}
   → Si Supabase : upload bucket "audio" + insert jobs (status=UPLOADED)
   → setImmediate(convertToWav)

2. convertToWav (FFmpeg)
   → WAV mono 16 kHz : storage/audio/{uuid}.wav
   → Si Supabase : upload WAV dans bucket audio
   → setImmediate(runTranscriptionPipeline)

3. runTranscriptionPipeline
   → updateJob TRANSCRIBING → Deepgram ou AssemblyAI → transcript_raw
   → updateJob CLEANING → transcript_clean (= replace whitespace)
   → updateJob WRITING → Groq LLM → output_vendor, output_internal, structured_output
   → updateJob DONE + upsertAcquereurFromJob
```

**Statuts** : `UPLOADED` → `TRANSCRIBING` → `CLEANING` → `WRITING` → `DONE` (ou `FAILED`).  
Le code référence aussi `QUEUED`, `DIARIZING` mais ne les utilise pas.

### Où sont les fichiers ?

| Type | Local (sans Supabase) | Supabase |
|------|------------------------|----------|
| Original | `storage/audio/{uuid}_original.{ext}` | bucket `audio`, clé `{uuid}_original.{ext}` |
| WAV | `storage/audio/{uuid}.wav` | bucket `audio`, clé `{uuid}.wav` |
| URL exposée | `/files/audio/{name}` (express.static) | `getPublicUrl()` → URL publique Supabase |

**Bucket** : `audio`, **public**. Pas de signed URL pour lecture.

### Qui écrit les statuts ?

- `updateJob(jobId, data)` : utilisé par tout le pipeline.
- Écrit par : `server.js` uniquement (aucun trigger/function côté DB).

---

## B) Schéma Supabase réel

Voir `docs/schema_dump.sql` pour le SQL complet.

**Tables utilisées** : `jobs`, `acquereurs`. `agencies`, `users` définies dans le schema mais non utilisées par le flux actuel.

### Colonnes jobs remplies en DONE

| Colonne | Type | Exemple / valeur |
|---------|------|------------------|
| id | UUID | `550e8400-e29b-41d4-a716-446655440000` |
| status | TEXT | `DONE` |
| audio_url | TEXT | `https://...supabase.co/.../audio/uuid_original.m4a` |
| audio_duration_sec | REAL | `1842.5` |
| input_meta_json | JSONB | `{"nom_proprietaire":"Martin","adresse":"12 rue de la Paix","nom_acquereur":"Thomas et Julie","acquereur_email":"thomas@mail.com",...}` |
| transcript_raw | TEXT | transcription brute |
| transcript_clean | TEXT | transcription nettoyée |
| output_vendor | TEXT | CR vendeur |
| output_internal | TEXT | CR interne |
| structured_output | JSONB | voir ci-dessous |
| profil_social | JSONB | dénormalisé depuis structured_output |
| agent_status | TEXT | `GENERATED` \| `VALIDATED` \| `MODIFIED` \| `SENT` |
| output_vendor_edited | TEXT | null ou texte modifié |
| output_internal_edited | TEXT | idem |
| version_history | JSONB | `[{at,action,...}]` |
| send_log | JSONB | `{last_send, vendor, internal}` |
| error_message | TEXT | null si DONE |
| created_at | TIMESTAMPTZ | `2025-02-07T...` |

**agency_id, user_id** : non renseignés (null).

### structured_output (JSONB) — structure réelle

```json
{
  "visite_id": "uuid",
  "audio_quality": "bonne|moyenne|mauvaise",
  "acquereur_email": "thomas@mail.com",
  "bien_adresse": "12 rue de la Paix",
  "wav_file_url": "https://.../uuid.wav",
  "profil_acheteur": { "type", "situation", "profession_ou_activite", ... },
  "analyse_decision": { "intention_score", "confidence_level", "priorites_acheteur", "mode_decision" },
  "contraintes": { "dealbreakers", "objections_negociables", "tolerances" },
  "accroches_relance": { "points_forts", "verbatim_decisif", "emotion_dominante" },
  "action_immediate": { "type", "delai", "argumentaire", "objet_email_suggere" },
  "profil_social": { ... }
}
```

### input_meta_json — champs réellement envoyés

| Clé | Source formulaire | Exemple |
|-----|-------------------|---------|
| nom_proprietaire | nom_proprietaire | "Martin" |
| adresse | adresse | "12 rue de la Paix, 75012 Paris" |
| nom_acquereur | nom_acquereur | "Thomas et Julie Bernard" |
| acquereur_email | acquereur_contact | "thomas@mail.com" ou "0612345678" |
| type | type | "visite" |
| email_proprietaire | email_proprietaire | "proprio@mail.com" |
| situation_familiale | situation_familiale | "Couple, 2 enfants..." |
| agent_signature | agent_signature | "Damien Lepinay" |
| configuration_visite | fixe | "agent_client" |
| style_agent | fixe | "professionnel" |

### Index, triggers, views

- **Index** : `idx_jobs_created_at`, `idx_jobs_status`, `idx_jobs_agency`, `idx_acquereurs_*`
- **Triggers** : aucun
- **Views** : aucune
- **RLS** : à vérifier dans Supabase (probablement désactivé ou permissif pour anon)

---

## C) Contrats de données pour MVP2

### 1. Liste des acquéreurs

- **Table** : `acquereurs`
- **Clé de regroupement** : `email` OU `telephone` (un des deux requis pour upsert)
- **Tri** : `updated_at DESC`, `intention_score DESC`, `date_prochaine_relance ASC`
- **Filtre** : `statut_suivi`, `agency_id` (null pour l’instant)

**Attention** : un acquéreur n’est créé que si `acquereur_contact` (→ `acquereur_email`) est rempli à l’upload. Sinon, pas de ligne.

### 2. Jobs liés à un acquéreur

- **Clé de jointure actuelle** : `acquereurs.derniere_visite_id` = `jobs.id` (seule la dernière visite)
- **Pour toutes les visites** : pas de liaison directe. Il faut soit :
  - ajouter une colonne `acquereur_id` sur `jobs` (migration), soit
  - déduire via `jobs.structured_output.acquereur_email` ou `jobs.input_meta_json.acquereur_email` + jointure sur `acquereurs.email`/`telephone`.

**Recommandation** : ajouter `jobs.acquereur_id UUID REFERENCES acquereurs(id)` et le renseigner dans `upsertAcquereurFromJob` pour une jointure stable.

### 3. Biens

- **Actuellement** : aucun stockage dédié.
- **Donnée disponible** : `input_meta_json.adresse` et `structured_output.bien_adresse` (recopié depuis meta).
- **Proposition** : table `biens(adresse)`, `jobs.bien_id` après migration. Créer le bien si nécessaire à partir de `meta.adresse` lors du passage en DONE.

### 4. Dossiers Acquéreur–Bien (dossiers_ab)

- **Actuellement** : aucune vue ni table.
- **Construction minimale** : vue ou requête qui joint `jobs` ↔ `acquereurs` (via email/tel) ↔ `biens` (via adresse ou `bien_id` après migration).
- **Clé naturelle** : couple (acquereur_id, bien_id) pour les visites.

### 5. actions_suivi

- **Actuellement** : aucune table.
- **Donnée source** : `structured_output.action_immediate` (type, delai, argumentaire, objet_email_suggere) + `acquereurs.date_prochaine_relance`, `acquereurs.action_suggeree`.
- **Proposition** : table `actions_suivi` avec colonnes (acquereur_id, bien_id, job_id, type, delai, date_prevue, priorite, statut, ...).

---

## D) Integration checklist

### Ce que MVP2 peut faire dès maintenant (sans modifier MVP1)

- Lire `acquereurs` (tri/filtre par score, date relance).
- Lire `jobs` DONE avec `structured_output`, `input_meta_json`.
- Construire une liste « visites par acquéreur » via `acquereurs.derniere_visite_id` ou via match `acquereur_email` / `acquereur_telephone` sur `jobs.structured_output` et `input_meta_json`.
- Extraire les actions suggérées depuis `structured_output.action_immediate` et `acquereurs.date_prochaine_relance`.

### Ce que MVP1 doit ajouter pour un MVP2 propre

1. **Table `biens`** : id, adresse, (agency_id si multi-tenant).
2. **Colonne `jobs.bien_id`** : FK vers biens, renseignée au DONE à partir de `input_meta_json.adresse`.
3. **Colonne `jobs.acquereur_id`** : FK vers acquereurs, renseignée dans `upsertAcquereurFromJob`.
4. **Appel `linkBienToJob`** : après DONE, créer/rechercher bien par adresse, mettre à jour `jobs.bien_id`.
5. **Champ `nom` sur acquereurs** : renseigné depuis `input_meta_json.nom_acquereur` dans l’upsert (optionnel mais utile).

### Risques

| Risque | Impact | Mitigation |
|--------|--------|------------|
| `acquereur_contact` vide | Pas d’acquéreur créé | Inciter à remplir le champ, ou accepter des dossiers « sans acquéreur » |
| `input_meta_json` non fiable | Adresse/bien manquants | Validation côté formulaire, fallback sur structured_output |
| Doublons adresses | Multiples biens pour même adresse | Normalisation (trim, lowercase partiel) dans linkBienToJob |
| Pas de `agency_id`/`user_id` | Multi-tenant impossible | Les renseigner dès qu’auth sera en place |

---

## Plan de migration minimal (5 actions)

Voir `docs/MIGRATION_MVP2_MINIMAL.sql`.

| # | SQL | Code Node (server.js) | Statut |
|---|-----|------------------------|--------|
| 1 | Créer table `biens` | — | ✅ (si exécuté) |
| 2 | Ajouter `jobs.bien_id`, `jobs.acquereur_id` | — | ✅ (si exécuté) |
| 3 | — | `upsertAcquereurFromJob` : nom, acquereur_id | ✅ Fait |
| 4 | — | `linkBienToJob` + appel après DONE | ✅ Fait |
| 5 | Vue `dossiers_ab`, table `actions_suivi` | — | ✅ (trigger + vue dashboard_priorites existants) |

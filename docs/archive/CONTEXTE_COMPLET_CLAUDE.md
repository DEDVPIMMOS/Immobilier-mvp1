# CONTEXTE COMPLET — Immoilier MVP1 (pour Claude / autre IA)

**Date** : Février 2025  
**Objectif** : Document unique pour replonger une IA (Claude, Kimi, etc.) dans le projet sans perdre d’informations.

---

## 1. IDENTITÉ DU PROJET

**Nom** : Immoilier MVP1 (ou "immoilier mvp 1")  
**Type** : Application web Node.js/Express pour agences immobilières  
**Fonction** : L’agent enregistre une visite (30–40 min) ou une dictée rapide (60–90 sec), uploade l’audio, le système transcrit, analyse et produit 2 comptes-rendus (vendeur + interne).

**Chemin workspace** : `/Users/joachim/immoilier mvp 1`

---

## 2. STACK TECHNIQUE EXACTE

| Couche | Technologie | Fichiers |
|--------|-------------|----------|
| **Backend** | Node.js + Express | `server.js` (~1450 lignes) |
| **Frontend** | HTML/JS vanilla, pas de framework | `public/upload.html`, `public/job.html` |
| **DB** | Supabase (PostgreSQL) | Tables : `jobs`, `acquereurs`, `biens`, `actions_suivi` |
| **Storage** | Supabase Storage (bucket `audio`) + disque local `storage/audio/` | |
| **Worker** | Aucun worker séparé | Traitement synchrone via `setImmediate` après upload |
| **Transcription visite longue** | Deepgram (priorité) → AssemblyAI (fallback) | |
| **Transcription dictée** | Groq Whisper | |
| **LLM** | Groq (llama-3.3-70b-versatile) | Tout le texte généré passe par Groq, pas OpenAI |
| **Audio** | FFmpeg (fluent-ffmpeg, ffmpeg-static) | Conversion en WAV mono 16 kHz |
| **Déploiement** | Railway (ou local `npm start`, port 3000) | |

**Variables d’environnement** (dans `.env` ou Railway) :
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`
- `GROQ_API_KEY` (obligatoire pour LLM + dictée)
- `DEEPGRAM_API_KEY` (visite longue)
- `ASSEMBLYAI_API_KEY` (fallback visite longue)

---

## 3. FLUX PRINCIPAUX

### 3.1 Mode Visite complète (30–40 min)

```
1. POST /api/upload (multer) → Fichier stocké storage/audio/{uuid}_original.{ext}
2. Supabase : insert jobs (status=UPLOADED) + upload bucket "audio"
3. setImmediate(convertToWav) → WAV mono 16 kHz
4. setImmediate(runTranscriptionPipeline)
   - Deepgram (ou AssemblyAI) → transcript_raw, transcript_clean
   - Groq LLM → output_vendor, output_internal, structured_output
   - updateJob DONE
   - linkBienToJob (créer/rechercher bien par adresse, jobs.bien_id)
   - upsertAcquereurFromJob (créer/màj acquéreur si acquereur_contact rempli, jobs.acquereur_id)
5. Redirection vers /job/:id
```

**Statuts** : `UPLOADED` → `TRANSCRIBING` → `CLEANING` → `WRITING` → `DONE` (ou `FAILED`)

### 3.2 Mode Dictée rapide (60–90 sec)

**Option A : Via formulaire complet (crée un job)**

1. Toggle "Mode Dictée Rapide" dans upload.html
2. L’agent enregistre directement au micro (MediaRecorder), ou importe un fichier
3. S’il enregistre : bouton "🔴 Appuyez pour parler" → MediaRecorder → envoi Blob vers `/api/upload-dictation`
4. `/api/upload-dictation` : transcription Groq Whisper + analyse LLM (`analyzeDictation`) → retourne `{ analysis, transcript, checklist }`
5. Bouton "Utiliser pour remplir le formulaire" : pré-remplit `situation_familiale`, injecte l’audio Blob dans l’input file
6. L’agent complète nom proprio, adresse, etc. et envoie via "Traiter la dictée" → POST /api/upload avec `mode=dictee`, `type=dictee`
7. Le pipeline (convertToWav → runTranscriptionPipeline) détecte `meta.mode === 'dictee'` :
   - transcription Groq Whisper
   - extraction `extractDicteeCheckpoints` (checkpoints + bullets)
   - output_vendor = output_internal = bullets (liste à puces)
   - linkBienToJob, upsertAcquereurFromJob
   - DONE

**Option B : Dictée inline (pas de job, juste analyse)**

- Enregistrement direct micro → POST /api/upload-dictation
- Affiche le résultat (points_forts, points_faibles, budget, timing, next_step)
- "Utiliser pour remplir" remplit le formulaire et injecte l’audio pour soumission ultérieure

---

## 4. FICHIERS CLÉS

| Fichier | Rôle |
|---------|------|
| `server.js` | Backend complet : routes, multer, Supabase, conversion WAV, transcription (Deepgram/AssemblyAI/Groq), LLM, linkBienToJob, upsertAcquereurFromJob |
| `public/upload.html` | Page upload : formulaire, zone drop audio, toggle Mode Visite / Dictée, section dictée avec enregistrement direct micro (MediaRecorder), timer 90s, checklist, bouton "Utiliser pour remplir" |
| `public/job.html` | Page résultat : onglets Vendeur / Interne, copier, éditer, valider, reformuler, simuler envoi |
| `docs/MVP1_INTEGRATION.md` | Documentation technique pour MVP2 |
| `docs/GUIDE_MIGRATION_MVP2.md` | Guide pas à pas migration DB (biens, jobs.bien_id, acquereur_id, actions_suivi, vues) |
| `docs/schema_dump.sql` | Schéma Supabase (jobs, acquereurs, agencies, users) |
| `docs/MIGRATION_MVP2_MINIMAL.sql` | SQL migrations MVP2 (biens, actions_suivi, vues dossiers_ab) |

---

## 5. SCHÉMA BASE DE DONNÉES (Supabase)

### Table `jobs`

- `id`, `status`, `audio_url`, `audio_duration_sec`
- `input_meta_json` : `{ nom_proprietaire, adresse, nom_acquereur, acquereur_email (acquereur_contact), type, agent_signature, situation_familiale, mode }`
- `transcript_raw`, `transcript_clean`
- `output_vendor`, `output_internal`, `output_vendor_edited`, `output_internal_edited`
- `structured_output` (JSONB) : profil_acheteur, analyse_decision, contraintes, accroches_relance, action_immediate, bien_adresse, acquereur_email
- `agent_status` : GENERATED | VALIDATED | MODIFIED | SENT
- `bien_id`, `acquereur_id` (ajoutés migration MVP2)

### Table `acquereurs`

- `id`, `email`, `telephone`, `nom`
- `intention_score`, `confidence_level`, `derniere_visite_id`, `nombre_visites`
- `date_prochaine_relance`, `action_suggeree`
- Créé/màj par `upsertAcquereurFromJob` si `acquereur_contact` (→ acquereur_email) rempli

### Table `biens`

- `id`, `adresse` (créée migration MVP2)
- Renseignée par `linkBienToJob` à partir de `meta.adresse` au DONE

---

## 6. ROUTES API

| Méthode | Route | Rôle |
|---------|-------|------|
| GET | `/`, `/upload` | Page upload |
| GET | `/job/:id` | Page résultat job |
| GET | `/api/health` | État clés API (supabase, groq, deepgram, assemblyai) |
| POST | `/api/upload` | Upload audio (multer), création job, lance pipeline |
| POST | `/api/upload-dictation` | Dictée inline : transcription Groq Whisper + analyse LLM, retourne `{ analysis, transcript, checklist }` |
| GET | `/api/job?job_id=xxx` | Détail job (status, outputs, structured_output) |
| POST | `/api/job/:id/validate` | Marquer validé |
| POST | `/api/job/:id/regenerate` | Reformuler (vendor|internal|both, instructions) |
| POST | `/api/job/:id/send` | Simuler envoi (recipient: vendor|internal|both) |
| POST | `/api/job/:id/save-edited` | Sauvegarder éditions manuelles |

---

## 7. MODE DICTÉE — DÉTAILS TECHNIQUES

### Enregistrement direct micro (upload.html)

- `MediaRecorder` + `navigator.mediaDevices.getUserMedia({ audio: true })`
- Format : WebM (Chrome/Firefox) ou MP4 (Safari) — détection via `MediaRecorder.isTypeSupported('audio/webm')`
- Timer : 0–90 sec, arrêt automatique à 90 s
- Bouton : 1er clic = démarrer, 2e clic = arrêter
- Checklist visible pendant l’enregistrement (points forts, points faibles, budget, timing, next step)
- Envoi : FormData avec `audio` (Blob), `mode=dictation_direct`
- Après analyse : `window.lastDictation`, `window.lastDictationBlob`, `window.lastDictationExt`
- "Utiliser pour remplir" : pré-remplit `situation_familiale`, injecte le Blob dans l’input file via DataTransfer

### Backend /api/upload-dictation

- Accepte : webm, m4a, mp3, wav (Groq Whisper)
- `transcribeWithGroqWhisper(tempPath)` — cf. `GROQ_WHISPER_MIME`
- `analyzeDictation(transcript)` → JSON : points_forts, points_faibles, verbatim, budget, timing, concurrence, next_step

---

## 8. FONCTIONS IMPORTANTES (server.js)

| Fonction | Rôle |
|----------|------|
| `convertToWav(inputPath, outputPath, jobId, originalPathForTranscription)` | FFmpeg → WAV, puis runTranscriptionPipeline |
| `runTranscriptionPipeline(jobId, wavPath, wavFileUrl, duration_sec, originalPathForTranscription)` | Si meta.mode === 'dictee' : Groq Whisper + extractDicteeCheckpoints → DONE. Sinon : Deepgram/AssemblyAI → Groq LLM → DONE |
| `transcribeWithDeepgram(audioPath)` | Transcription sync (visite longue) |
| `transcribeWithAssemblyAI(wavPath, originalPathForTranscription)` | Upload + polling (fallback) |
| `transcribeWithGroqWhisper(audioPath)` | Dictée + mode dictee job |
| `analyzeDictation(transcript)` | Analyse JSON pour dictée inline |
| `extractDicteeCheckpoints(transcript, meta)` | Checkpoints + bullets pour mode dictee job |
| `generateStructuredReports(transcriptClean, metaLine, meta)` | LLM → compte_rendu_vendeur, compte_rendu_interne, structured_output |
| `linkBienToJob(jobId, meta)` | Crée/trouve bien par adresse, update jobs.bien_id |
| `upsertAcquereurFromJob(jobId, structuredOutput, meta)` | Crée/màj acquéreur, update jobs.acquereur_id |
| `updateJob(jobId, data)` | Mise à jour Supabase ou mémoire |

---

## 9. BUGS / POINTS D’ATTENTION CONNUS

1. **Ligne ~1315 server.js** : `parts` utilisé avant définition — devrait être `const parts = [];` avant les `if (meta.nom_proprietaire) parts.push(...)`
2. **Safari/iPhone** : MediaRecorder produit souvent du MP4 — le code gère déjà ce fallback
3. **Micro** : `getUserMedia` nécessite HTTPS ou localhost
4. **Chunk longue visite** : Au-delà de ~45 min, AssemblyAI peut être lent (polling 5s, max 50 min)

---

## 10. MIGRATION MVP2 (préparée)

- Table `biens` : créée
- Colonnes `jobs.bien_id`, `jobs.acquereur_id` : ajoutées
- Table `actions_suivi` : pour dashboard relances
- Vue `dossiers_ab` : jointure acquéreur + bien + dernier job
- `linkBienToJob` et `upsertAcquereurFromJob` : déjà appelés après DONE

Voir `docs/GUIDE_MIGRATION_MVP2.md` pour exécuter les migrations SQL dans Supabase.

---

## 11. COMMANDES UTILES

```bash
cd "/Users/joachim/immoilier mvp 1"
npm start          # Démarre sur port 3000
```

Test : `http://localhost:3000/upload` → Mode Visite ou Dictée → Upload / Enregistrement micro → Générer le compte-rendu

---

## 12. STYLE / UI

- **Thème** : fond `#2A3A4F` (toit-bg), texte `#EBE6DC`, accent `#D4AF37`
- **Police** : Playfair Display (titres), -apple-system (corps)
- **Composants** : cards glass, bordure dashed pour section dictée, bouton sticky en bas

---

*Ce document doit être fourni à Claude (ou autre IA) en début de conversation pour une continuité optimale.*

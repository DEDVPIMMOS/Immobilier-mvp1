# Architecture — MVP "Compte-rendu de visite"

## 0) Principe produit

Un agent enregistre une visite (30–40 min), uploade l’audio sur une page web. Le système :

- transcrit en local (Whisper)
- nettoie le texte
- (option) découpe par "qui parle"
- produit 2 documents : **compte-rendu vendeur** (prêt à envoyer) et **compte-rendu interne agence** (suivi + actions + relances).

---

## 1) Briques du système

| Composant | Rôle |
|-----------|------|
| **Front** | 3 écrans : Upload, Progression/Statut, Résultat (copier / éditer / export PDF). Glisser-déposer, champs optionnels (adresse, type visite/estimation/appel). |
| **Backend API** | Reçoit l’audio, crée le job, met en file, expose upload / statut / résultats / users. |
| **Stockage** | Bucket (S3 / Supabase Storage / disque) : audio brut, transcription brute, nettoyée, outputs vendeur + interne. |
| **Base de données** | jobs, users, agencies, (templates). |
| **Worker** | Process séparé : conversion audio → Whisper → nettoyage → (diarisation) → génération CR → sauvegarde → mise à jour statut. |
| **File d’attente** | Queue (Redis+BullMQ / RQ/Celery) pour traiter les jobs un par un. |
| **Monitoring** | Logs par job, erreurs + étape, temps par étape. |

---

## 2) Stack recommandée

- **Front** : Next.js ou React simple
- **Backend** : Node (Express) ou Python (FastAPI)
- **DB** : Postgres (Supabase)
- **Storage** : Supabase Storage
- **Queue** : Redis + BullMQ (Node) ou RQ/Celery (Python)
- **Worker transcription** : Python (Whisper) — backend Node peut piloter worker Python via queue
- **Whisper** : faster-whisper ou whisper.cpp
- **Génération texte** : LLM API (OpenAI/Mistral) ou local si GPU
- **Déploiement** : VPS + machine dédiée worker si besoin

---

## 3) Modèle de données (DB)

### users
- id, email, password_hash (ou auth Supabase), agency_id, role (admin/agent), created_at

### agencies
- id, name, settings_json (templates, règles), created_at

### jobs
- id, agency_id, user_id, created_at
- **status** : UPLOADED / QUEUED / TRANSCRIBING / CLEANING / DIARIZING / WRITING / DONE / FAILED
- audio_url, audio_duration_sec
- input_meta_json (adresse, type visite, etc.)
- transcript_raw_url, transcript_clean_url, diarization_json_url (option)
- output_vendor_url, output_internal_url
- error_step, error_message, timings_json

### templates (option)
- id, agency_id, name, type (vendor/internal), prompt_text, active (bool)

---

## 4) Pipeline (workflow)

| Étape | Statut | Action |
|-------|--------|--------|
| **A — Upload** | UPLOADED → QUEUED | Front POST /jobs + meta → backend crée job → upload audio (signed URL ou direct) → POST /jobs/:id/confirm-upload → push queue |
| **B — Worker** | QUEUED | Récupère job |
| **B1 — Audio** | — | FFmpeg : mono 16 kHz WAV/FLAC. Si échec → FAILED, error_step = AUDIO_CONVERT |
| **C — Whisper** | TRANSCRIBING | Transcription locale, sortie raw + segments avec timecodes |
| **D — Nettoyage** | CLEANING | Ponctuation, répétitions, bruit, corrections légères → transcript_clean (ne jamais écraser raw) |
| **E — Diarisation** | DIARIZING (option) | Pyannote ou heuristique → JSON segments [start, end, speaker_label] |
| **F — Génération** | WRITING | LLM : transcript_clean + meta → CR vendeur + CR interne (consignes strictes, "non mentionné" si inconnu) |
| **G — Fin** | DONE | Stockage outputs, mise à jour output_*_url. Front GET /jobs/:id |

### Contenu des comptes-rendus

- **Vendeur** : résumé visite, points positifs/objections, niveau d’intérêt, next steps, ton commercial, pas de jugement.
- **Interne** : objections, statut chaud/tiède/froid, actions + délais, tags (travaux/prix/financement…), risques si mentionnés.

---

## 5) UX (côté agent)

1. **Upload** : fichier + "nom du bien" (option) + lancer.
2. **Progression** : statut (transcription / rédaction…), refresh 5–10 s, "je ferme, je reviens plus tard".
3. **Résultats** : onglets Vendeur / Interne, copier, zone éditable, export PDF, (option) "marquer comme envoyé".

---

## 6) Sécurité & légal

- **Confidentialité** : HTTPS, accès par login, multi-tenant (agence = ses jobs uniquement).
- **Rétention** : réglage "supprimer l’audio après X jours" — MVP défaut 7 jours.
- **Consentement** : phrase type pour enregistrement en visite.

---

## 7) Performance & coût

- Whisper local : coût = machine + temps CPU/GPU. 40 min audio → ~10–25 min sur CPU selon config.
- Queue obligatoire, 1 worker au début.

---

## 8) TO-DO technique (ordre)

### Phase 1 — Base système
1. Créer DB (agencies, users, jobs)
2. Auth simple (Supabase auth ou login maison)
3. Page upload (front)
4. Backend : create job + upload audio + confirm
5. Storage audio
6. Queue
7. Worker : convert audio → Whisper → save raw/clean → générer CR → DONE

### Phase 2 — Qualité output
- Nettoyage transcript
- Templates (prompts) par agence
- Export PDF

### Phase 3 — Intelligence
- Diarisation (option)
- Règles "pas d’invention"
- Tags + actions + relance recommandée

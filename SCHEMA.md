# Schéma Supabase — ImmOS
> Généré le 2026-03-23 depuis l'OpenAPI Supabase (project ref: fiideudnmdeuwlmyhiut)

---

## Index des tables

| Table | Type | Rôle |
|---|---|---|
| `agencies` | Table | Agences immobilières |
| `agents` | Table | Auth agents (email/password) |
| `users` | Table | Auth users liés à une agence |
| `agent_profiles` | Table | Profil étendu agent |
| `biens` | Table | Biens immobiliers |
| `acquereurs` | Table | Acquéreurs CRM |
| `jobs` | Table | Jobs transcription/analyse IA |
| `dossiers_ab` | Table | Dossier Acquéreur × Bien — **utilisé par le code** |
| `dossier_ab` | Table | Idem sans 's' — **référencé par `timeline_events`** ⚠️ |
| `dossiers_ab_enrichis` | Table/Vue | Version enrichie avec CRs et scores |
| `actions_suivi` | Table | Actions de suivi CRM |
| `timeline_events` | Table | Timeline dossier AB |
| `feedbacks` | Table | Feedbacks sur les jobs |
| `tags` | Table | Tags libres |
| `acquereur_tags` | Table | Association acquéreur ↔ tag |
| `v_dossiers_ab` | Vue | Vue consolidée dossiers AB |
| `dashboard_priorites` | Vue | Vue dashboard acquéreurs prioritaires |

---

## `agencies`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `name` | text | NOT NULL | |
| `settings_json` | jsonb | nullable | |
| `created_at` | timestamptz | NOT NULL | |

---

## `agents`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `email` | text | NOT NULL | UNIQUE |
| `password_hash` | text | NOT NULL | |
| `nom` | text | nullable | |
| `telephone` | text | nullable | |
| `agence_nom` | text | nullable | |
| `created_at` | timestamptz | nullable | |

---

## `users`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `email` | text | NOT NULL | |
| `agency_id` | uuid | nullable | FK → `agencies.id` |
| `role` | text | NOT NULL | |
| `created_at` | timestamptz | NOT NULL | |

---

## `agent_profiles`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `user_id` | uuid | nullable | FK → `users.id` |
| `agency_id` | uuid | nullable | FK → `agencies.id` |
| `nom_complet` | text | nullable | |
| `genre` | text | nullable | |
| `signature_email` | text | nullable | |
| `style_redaction` | text | nullable | |
| `phrase_accroche` | text | nullable | |
| `created_at` | timestamp | nullable | |
| `updated_at` | timestamp | nullable | |

---

## `biens`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `adresse` | text | NOT NULL | UNIQUE (erreur 23505 si doublon) |
| `agency_id` | uuid | nullable | FK → `agencies.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `created_at` | timestamptz | NOT NULL | |
| `updated_at` | timestamptz | NOT NULL | |

> ⚠️ Pas de colonne `statut` — le badge Chaud/Froid/Tiède ne peut pas être stocké ici.

---

## `acquereurs`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `agency_id` | uuid | nullable | FK → `agencies.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `nom` | text | nullable | |
| `email` | text | nullable | |
| `telephone` | text | nullable | |
| `type_acheteur` | text | nullable | ex: résidence principale, investisseur |
| `situation_logement` | text | nullable | |
| `verbatim_prix` | text | nullable | |
| `prix_ideal` | integer | nullable | |
| `prix_max` | integer | nullable | |
| `intention_score` | integer | nullable | 0–10 |
| `confidence_level` | text | nullable | fragile / moyenne / elevee |
| `statut_suivi` | text | nullable | |
| `dealbreakers` | jsonb | nullable | |
| `objections` | jsonb | nullable | |
| `points_forts` | jsonb | nullable | |
| `priorites` | jsonb | nullable | |
| `profil_social` | jsonb | nullable | |
| `action_suggeree` | text | nullable | |
| `date_prochaine_relance` | timestamptz | nullable | |
| `nombre_visites` | integer | nullable | |
| `derniere_visite_id` | uuid | nullable | FK → `jobs.id` |
| `created_at` | timestamptz | NOT NULL | |
| `updated_at` | timestamptz | NOT NULL | |

---

## `jobs`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `agency_id` | uuid | nullable | FK → `agencies.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `user_id` | uuid | nullable | FK → `users.id` |
| `bien_id` | uuid | nullable | FK → `biens.id` |
| `acquereur_id` | uuid | nullable | FK → `acquereurs.id` |
| `status` | text | NOT NULL | PENDING / TRANSCRIBING / WRITING / DONE / FAILED |
| `audio_url` | text | nullable | |
| `audio_duration_sec` | real | nullable | |
| `input_meta_json` | jsonb | nullable | Données formulaire upload (nom_acquereur, adresse, etc.) |
| `transcript_raw` | text | nullable | Transcription brute Whisper (avec timecodes) |
| `transcript_clean` | text | nullable | Transcription nettoyée |
| `diarization_json` | jsonb | nullable | |
| `output_vendor` | text | nullable | **CR Vendeur / Message propriétaire** |
| `output_internal` | text | nullable | **CR Manager / Notes internes** |
| `output_vendor_edited` | text | nullable | Version éditée manuellement du CR vendeur |
| `output_internal_edited` | text | nullable | Version éditée manuellement du CR interne |
| `structured_output` | jsonb | nullable | JSON complet : profil_acheteur, analyse_decision, contraintes, accroches_relance, action_immediate, segments_dialogue, attribution_speakers, synthese_par_speaker |
| `profil_social` | jsonb | nullable | |
| `agent_status` | text | nullable | |
| `version_history` | jsonb | nullable | |
| `send_log` | jsonb | nullable | |
| `timings_json` | jsonb | nullable | |
| `error_step` | text | nullable | |
| `error_message` | text | nullable | |
| `created_at` | timestamptz | NOT NULL | |
| `updated_at` | timestamp | nullable | |

---

## `dossiers_ab` ← utilisé par le code serveur

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `acquereur_id` | uuid | nullable | FK → `acquereurs.id` |
| `bien_id` | uuid | nullable | FK → `biens.id` |
| `dernier_job_id` | uuid | nullable | FK → `jobs.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `date_derniere_visite` | timestamp | nullable | |
| `nb_visites` | integer | nullable | |
| `statut` | text | nullable | |
| `intention_score` | integer | nullable | |
| `nego_prix_initial` | integer | nullable | Prix vendeur initial (migration 010) |
| `nego_offres` | jsonb | DEFAULT '[]' | Array [{type, montant, date, note}] |
| `nego_statut` | text | nullable | offre/contre_offre_vendeur/contre_offre_acquereur/accord/refus |
| `nego_ecart` | integer | nullable | Différence restante dernière offre acq - vendeur |
| `nego_deadline` | timestamptz | nullable | Date limite réponse |

---

## `dossier_ab` ← référencé par `timeline_events.dossier_ab_id`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `acquereur_id` | uuid | NOT NULL | FK → `acquereurs.id` |
| `bien_id` | uuid | NOT NULL | FK → `biens.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `dernier_job_id` | uuid | nullable | FK → `jobs.id` |
| `intention_score` | integer | nullable | |
| `statut` | text | nullable | |
| `created_at` | timestamptz | nullable | |
| `updated_at` | timestamptz | nullable | |

> ⚠️ **Confusion critique** : `dossiers_ab` (avec s) ≠ `dossier_ab` (sans s).
> Le code utilise `dossiers_ab` mais `timeline_events.dossier_ab_id` pointe vers `dossier_ab`.
> Résultat : la timeline n'est jamais liée correctement aux dossiers lus par l'app.

---

## `dossiers_ab_enrichis`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | nullable | PK |
| `acquereur_id` | uuid | nullable | FK → `acquereurs.id` |
| `bien_id` | uuid | nullable | FK → `biens.id` |
| `dernier_job_id` | uuid | nullable | FK → `jobs.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `date_derniere_visite` | timestamp | nullable | |
| `nb_visites` | integer | nullable | |
| `statut` | text | nullable | |
| `acquereur_nom` | text | nullable | |
| `acquereur_email` | text | nullable | |
| `acquereur_telephone` | text | nullable | |
| `intention_score` | integer | nullable | |
| `confidence_level` | text | nullable | |
| `statut_suivi` | text | nullable | |
| `prix_ideal` | integer | nullable | |
| `prix_max` | integer | nullable | |
| `verbatim_prix` | text | nullable | |
| `dealbreakers` | jsonb | nullable | |
| `acquereur_points_forts` | jsonb | nullable | |
| `acquereur_objections` | jsonb | nullable | |
| `action_suggeree` | text | nullable | |
| `date_prochaine_relance` | timestamptz | nullable | |
| `temperature` | text | nullable | Froid / Tiède / Chaud |
| `bien_adresse` | text | nullable | |
| `output_vendor` | text | nullable | CR vendeur dédupliqué depuis le dernier job |
| `output_internal` | text | nullable | **CR Manager dédupliqué depuis le dernier job** |
| `structured_output` | jsonb | nullable | |
| `derniere_visite_at` | timestamptz | nullable | |
| `points_forts` | jsonb | nullable | |
| `points_faibles` | jsonb | nullable | |
| `objections` | jsonb | nullable | |

---

## `actions_suivi`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `job_id` | uuid | nullable | FK → `jobs.id` |
| `acquereur_id` | uuid | nullable | FK → `acquereurs.id` |
| `bien_id` | uuid | nullable | FK → `biens.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `type` | text | NOT NULL | |
| `type_action` | text | nullable | relance / cr_vendeur / contre_visite / offre / compromis |
| `statut` | text | nullable | a_faire / fait / reporte / perdu |
| `resultat` | text | nullable | |
| `note` | text | nullable | |
| `priorite` | text | nullable | |
| `delai` | text | nullable | ex: J+7 |
| `argumentaire` | text | nullable | |
| `objet_email_suggere` | text | nullable | |
| `date_prevue` | timestamptz | nullable | |
| `created_at` | timestamptz | NOT NULL | |

---

## `timeline_events`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `dossier_ab_id` | uuid | nullable | FK → `dossier_ab.id` (sans 's' !) |
| `job_id` | uuid | nullable | FK → `jobs.id` |
| `acquereur_id` | uuid | nullable | FK → `acquereurs.id` |
| `bien_id` | uuid | nullable | FK → `biens.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `action_id` | uuid | nullable | (pas de FK déclarée) |
| `type` | text | NOT NULL | |
| `type_event` | text | nullable | visite / relance / contre_visite / offre / compromis |
| `date` | timestamptz | nullable | |
| `date_event` | timestamptz | nullable | |
| `resultat` | text | nullable | |
| `note` | text | nullable | |
| `source` | text | nullable | |
| `contenu` | text | nullable | |
| `montant` | numeric | nullable | |
| `ia_analyse` | jsonb | nullable | |
| `created_at` | timestamptz | nullable | |

---

## `feedbacks`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `job_id` | uuid | nullable | FK → `jobs.id` |
| `agent_id` | uuid | nullable | FK → `agents.id` |
| `type` | text | NOT NULL | |
| `severity` | text | nullable | |
| `message` | text | nullable | |
| `details` | jsonb | nullable | |
| `resolved` | boolean | nullable | |
| `resolution_notes` | text | nullable | |
| `created_at` | timestamp | nullable | |
| `updated_at` | timestamp | nullable | |

---

## `tags`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `id` | uuid | NOT NULL | PK |
| `label` | text | NOT NULL | |
| `couleur` | text | nullable | |

---

## `acquereur_tags`

| Colonne | Type | Null | Notes |
|---|---|---|---|
| `acquereur_id` | uuid | NOT NULL | PK + FK → `acquereurs.id` |
| `tag_id` | uuid | NOT NULL | PK + FK → `tags.id` |
| `created_at` | timestamptz | nullable | |

---

## Vue `v_dossiers_ab`

| Colonne | Source | Notes |
|---|---|---|
| `id` | `dossiers_ab.id` | |
| `acquereur_id` | `dossiers_ab.acquereur_id` | |
| `bien_id` | `dossiers_ab.bien_id` | |
| `dernier_job_id` | `dossiers_ab.dernier_job_id` | |
| `date_derniere_visite` | `dossiers_ab` | |
| `nb_visites` | `dossiers_ab` | |
| `statut` | `dossiers_ab` | |
| `acquereur_nom` | `acquereurs.nom` | JOIN |
| `acquereur_email` | `acquereurs.email` | JOIN |
| `intention_score` | `dossiers_ab` | |
| `temperature` | calculé | Froid/Tiède/Chaud selon score |
| `bien_adresse` | `biens.adresse` | JOIN |
| `cr_vendeur` | `jobs.output_vendor` | via dernier_job_id |
| `cr_interne` | `jobs.output_internal` | via dernier_job_id |
| `date_dernier_job` | `jobs.created_at` | |
| `agent_id` | `dossiers_ab.agent_id` | |

---

## Vue `dashboard_priorites`

| Colonne | Notes |
|---|---|
| `acquereur_id` | PK |
| `acquereur_nom` | |
| `email` | |
| `intention_score` | |
| `derniere_visite_id` | FK → `jobs.id` |
| `bien_id` | FK → `biens.id` |
| `adresse` | |
| `date_visite` | |
| `phrase_cle` | |
| `priorite_visuelle` | |

---

## Diagramme des relations

```
agencies ──< agents
agencies ──< users ──< agent_profiles
agencies ──< biens
agencies ──< acquereurs
agencies ──< jobs

agents ──< biens
agents ──< acquereurs ──< acquereur_tags >── tags
agents ──< jobs ──< feedbacks
agents ──< dossiers_ab   (code)
agents ──< dossier_ab    (timeline_events)
agents ──< actions_suivi
agents ──< timeline_events

biens ──< jobs
biens ──< dossiers_ab
biens ──< dossier_ab ──< timeline_events
biens ──< actions_suivi

acquereurs ──< jobs
acquereurs ──< dossiers_ab   ← code serveur lit ici
acquereurs ──< dossier_ab    ← timeline_events pointe ici ⚠️
acquereurs ──< actions_suivi
acquereurs ──< timeline_events

jobs >── dossiers_ab (dernier_job_id)
jobs >── dossier_ab  (dernier_job_id)
jobs ──< actions_suivi
jobs ──< timeline_events
```

---

## Colonnes inutilisées (nettoyage futur)

> Ces colonnes existent dans le schéma mais ne sont jamais lues par le code.
> À supprimer ou documenter lors d'un nettoyage futur.

| Table | Colonne | Notes |
|-------|---------|-------|
| `biens` | `prix`, `surface`, `nb_pieces`, `description` | Créées par POST /api/mvp2/bien mais jamais lues dans les SELECT |
| `jobs` | `diarization_json` | Prévu pour diarisation speaker, jamais implémenté |
| `jobs` | `timings_json` | Prévu pour métriques de performance pipeline |
| `timeline_events` | `montant` | Prévu pour montant d'offre, jamais utilisé |
| `timeline_events` | `ia_analyse` | Prévu pour stockage analyse IA, jamais utilisé |
| `actions_suivi` | `type` | Doublon avec `type_action` — le code utilise uniquement `type_action` |

## Points d'attention critiques

| # | Problème | Impact | Statut |
|---|---|---|---|
| 1 | **`dossiers_ab` vs `dossier_ab`** — deux tables distinctes | Timeline jamais liée | Migration 009 prête, code fixé |
| 2 | ~~**`output_internal` NULL** en mode dictée~~ | ~~CR Manager vides~~ | **FIXÉ** |
| 3 | **Pas de colonne `statut`** dans `biens` | Dérivé depuis dossiers_ab (code fixé) | **FIXÉ côté code** |
| 4 | **`dossiers_ab_enrichis`** utilisée en fallback dans acquereurs.js | OK | **FIXÉ** |
| 5 | **`timeline_events.action_id`** n'a pas de FK déclarée | Intégrité référentielle non garantie | Ouvert |

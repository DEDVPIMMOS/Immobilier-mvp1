# MVP1 Perfect — Checklist & Guide

**Objectif** : Rendre MVP1 parfait avec Cursor. À suivre step-by-step au retour.

---

## ✅ Critères à valider

| Check | Critère |
|-------|---------|
| ✅ | Upload audio 30-40 min → transcription OK |
| ✅ | 2 CR générés : Vendeur (4-5 lignes, chaleureux, positif) + Manager (factuel, structuré) |
| ✅ | Profil social intégré naturellement dans CR vendeur |
| ✅ | Pas de "chouette", "super", "génial" dans CR vendeur |
| ✅ | CR manager = liste structurée avec objections/prix |
| ✅ | Édition + sauvegarde fonctionne |
| ✅ | audio_duration_sec rempli (pas NULL) |
| ✅ | RLS résolu (page job s'affiche) |

---

## Étape 1 : Fichiers à ouvrir

- `server.js` (backend)
- `public/job.html` (affichage résultat)
- `public/upload.html` (formulaire upload)

---

## Étape 2 : Vérifier le prompt LLM (Section 6 conforme)

**Où** : `server.js`, chercher `STRUCTURED_SYSTEM` ou le prompt Groq.

Le prompt doit contenir exactement ces règles :

### RÈGLES ABSOLUES CR PROPRIÉTAIRE (VENDEUR)
- EXACTEMENT 4-5 lignes, MAXIMUM 8 lignes absolus
- Ton : Professionnel chaleureux, JAMAIS familier
- **INTERDIT** : "chouette", "super", "génial", "youhou", "top", "cool", "parfait"
- **INTERDIT** : Objections, négativité, prix, hésitations
- **OBLIGATOIRE** : Profil social intégré NATURELLEMENT (pas de liste "Profil :")
- Structure cible :
  - L1: "Bonjour [Nom Proprio],"
  - L2: Présentation couple/famille + métiers + enfants intégrés dans phrase fluide
  - L3: Ce qui leur a plu (émotion positive business)
  - L4: Validation sérieuse (sont prêts à avancer)
  - L5: "Bien cordialement, [Signature]"

### RÈGLES CR MANAGER (INTERNE)
- Factuel, calibré, précis (OPPOSÉ du vendeur)
- Structure obligatoire :
  - Profil : [Métier] + [Composition famille]
  - POINTS FORTS : [Liste]
  - POINTS DE FRICTION : [Objections, prix, hésitations]
  - SIGNAL D'ACHAT : [Chaud/Tiède/Froid + pourquoi]
  - ACTION RECOMMANDÉE : [Relance J+X avec argumentaire]

### Format JSON attendu
```json
{
  "cr_vendeur": "string 4-5 lignes",
  "cr_manager": "string structuré",
  "profil_social": {...},
  "analyse_decision": {...},
  "contraintes": {...},
  "accroches_relance": {...},
  "action_immediate": {...}
}
```

**Action** : Si le prompt actuel diffère → remplacer par celui ci-dessus (voir référence complète dans `docs/MVP1_PROMPT_REFERENCE.md` si créé).

---

## Étape 3 : Vérifier generateStructuredReports

**Où** : `server.js`, fonction `generateStructuredReports`

À vérifier :
1. Utilise `STRUCTURED_SYSTEM` en system message
2. Passe `meta` (nom_proprietaire, adresse, agent_signature) au user message
3. Parse le JSON de la réponse
4. Post-traitement : compte les lignes du CR vendeur
5. Si > 8 lignes → warning (ou troncature)
6. Retourne : `output_vendor`, `output_internal` (ou `cr_manager`), `structured_output`

---

## Étape 4 : Vérifier getAudioDuration (fix audio_duration_sec)

**Problème** : `audio_duration_sec` peut être NULL.

**Solution** : Ajouter/utiliser une fonction `getAudioDuration(audioPath)` avec ffprobe :

```javascript
function getAudioDuration(audioPath) {
  return new Promise((resolve) => {
    ffmpeg(audioPath).ffprobe((err, metadata) => {
      if (err) {
        console.log('⚠️ ffprobe error:', err.message);
        resolve(null);
        return;
      }
      const duration = metadata?.format?.duration;
      if (duration && !isNaN(duration)) {
        console.log('⏱️ Duration:', Math.round(duration), 'sec');
        resolve(parseFloat(duration));
      } else {
        resolve(null);
      }
    });
  });
}
```

Dans `convertToWav` → appeler `getAudioDuration` sur le WAV généré et passer `duration_sec` au callback `onDone`, puis à `runTranscriptionPipeline` et dans `updateJob`.

---

## Étape 5 : Test live

1. `npm start`
2. Ouvrir `http://localhost:3000/upload`
3. Upload audio 30-40 min
4. Surveiller les logs console (transcription, génération, durée)
5. Vérifier `/job/:id` après redirection

---

## Étape 6 : Vérifier les outputs

### CR Vendeur doit être :
- 4-5 lignes max
- Pas de "super" / "chouette" / "génial"
- Profil intégré naturellement ("Thomas et Julie, couple avec deux enfants, lui ingénieur et elle architecte...")
- Ton professionnel chaleureux
- Aucune objection ni prix

### CR Manager doit être :
- Liste structurée
- Toutes les objections
- Prix mentionnés
- Signal d'achat clair

---

## À copier-coller au retour (pour diagnostic)

1. **Prompt actuel** : les 10 premières lignes du `STRUCTURED_SYSTEM`
2. **Exemple CR vendeur généré** : texte exact
3. **Problème constaté** : trop long ? ton familier ? prix dedans ?

---

## État actuel du code (vérifié au moment de la pause)

### Ce qui est déjà en place
- **getAudioDuration** : existe (ligne 51), appelé dans `convertToWav` sur le WAV puis fallback sur l'input
- **audio_duration_sec** : bien passé à `runTranscriptionPipeline` et dans `dataToUpdate`
- **Mapping LLM** : `compte_rendu_vendeur` → `output_vendor`, `compte_rendu_interne` → `output_internal`
- **STRUCTURED_SYSTEM** : prompt détaillé (ligne 847+), contient déjà les interdits "chouette", "génial", "super", règles 4-5 lignes, profil intégré naturellement
- **Keys JSON LLM** : le code attend `compte_rendu_vendeur` et `compte_rendu_interne` (pas `cr_vendeur`/`cr_manager`)

### À vérifier / renforcer
1. **Prompt** : comparer les 10 premières lignes du prompt actuel avec la référence "perfect" — le prompt actuel est riche mais peut diverger sur certains mots-clés
2. **Post-traitement** : le guide propose un comptage de lignes + warning si > 8 — actuellement pas de post-traitement sur le nombre de lignes
3. **Tests réels** : faire un upload 30-40 min et vérifier le CR vendeur généré (longueur, ton, prix, profil)

---

## État du projet
- Migration MVP2 : SQL exécuté, `bien_id` et `acquereur_id` OK
- RLS : `SUPABASE_SERVICE_ROLE_KEY` configurée dans `.env`
- Formulaire : un seul flux (import OU dictée), pas de toggle
- Upsert acquéreur : détection flexible `acquereur_contact` / `acquereur_email`

---

---

## ✅ Tests automatiques effectués (par Cursor)

**Modifications appliquées :**
1. **Prompt** : interdits renforcés ("youhou", "top", "cool", "parfait" ajoutés)
2. **generateStructuredReports** : post-traitement ligne count + warning si > 8 lignes
3. **parseStructuredResponse** : fallback `cr_vendeur`/`cr_manager` si le LLM renvoie ces clés

**Tests exécutés :**
- ✓ Modules Node OK
- ✓ Serveur démarre (port 3000)
- ✓ Page /upload charge (200)
- ✓ Upload API accepte un fichier WAV (job_id retourné)
- ⚠️ Pipeline : échec sur transcription (fichier test 3 s silencieux → "Aucun service de transcription disponible" ou clés API selon l'environnement)

**Pour un test complet (CR vendeur réel) :** utilise un audio 30-40 min avec voix, lance `npm start`, upload via http://localhost:3000/upload, attends la fin du pipeline, vérifie /job/:id.

---

*Document créé pour reprendre MVP1 Perfect. Mettre à jour au fil des corrections.*

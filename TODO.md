# ImmOS — TODO

## 🔴 Urgent (bloque le pilote)
- [x] Exécuter migration 009 (fix dossiers_ab vs dossier_ab) ✅
- [x] Exécuter migration 010 (nego_deadline) ✅
- [ ] Récupérer export CSV ImmoFacile de l'oncle

## 🟡 Prochaines features
- [x] Exécuter migration 011 (upload_tokens) ✅ + créer bucket Supabase Storage `biens-photos`
- [ ] CR vendeur J+7
- [ ] Commandes vocales avancées (liste actions, génère relance)
- [ ] Suivi négociation
- [ ] Notifications contextuelles

## 🟢 En cours
(déplacer ici ce sur quoi vous bossez)
- Dialer snapss (branche feature/dialer) : src/modules/dialer/ (Twilio Voice mono-ligne, présence locale FR/UK, AMD async, enregistrement → Deepgram diarize → Groq 70b → table calls + prospects.dernier_appel_*). Reste à faire pour le critère de validation : 1) créer compte Twilio + acheter numéros FR/UK, remplir les 5 vars TWILIO_* (Railway + .env), 2) exécuter db/migrations/020_dialer_calls.sql dans Supabase SQL Editor, 3) appel test réel via POST /api/calls/initiate (header X-Admin-Secret) → vérifier ligne calls complète + lead mis à jour. En local : ngrok + TWILIO_WEBHOOK_BASE_URL. Ne PAS construire le parallèle avant ~50 appels mesurés.
- Assistant snapss (DÉPLOYÉ prod Railway 2026-07-07, compte Joachim) : src/modules/snapss/ (assistant.js routeur regex+LLM 8b + résolveurs plan/nouveaux/stats/fiche/aide/libre, briefing.js mécanique plan/formats, sync.js API→Supabase + snapshot IDs vivants). Hook texte whatsapp/routes.js session idle, msgId passé pour typing indicator. Invariants anti-faux-signaux dans src/modules/snapss/CONTEXT.md (updated_at banni partout, périmètre = snapshot IDs car table `prospects` partagée avec l'autre compte affilié — 433 lignes fantômes filtrées, heures RDV jamais devinées, saveSession obligatoire pour la baseline). ⚠️ GROQ_API_KEY du .env local morte (401) — router LLM/libre testables qu'en prod. Token SNAPSS ~7j → régénérer portail affilié + `railway variables set SNAPSS_CRM_API_KEY=…`.

## ✅ Fait récemment
- Fix routage audio appel (PR #14) : `/appel` armait `session.state='attente_appel_audio'` mais `handleAppelCommand` n'appelait jamais `saveSession` → état perdu (getSession lit Supabase) → l'audio retombait dans le legacy handler immo au lieu de calls-handler. Fix : `await saveSession(from, session)` dans calls-handler.js.
- Matchmaker interne (PR #15) : module src/modules/matchmaker/ (scorer pur + matcher + notifier). Score 0-100 déterministe (budget 40+10 / pièces 25-15-5 / intention 20-12-5 / dealbreakers éliminatoire / bonus CHAUD+relance 15). Seuil ≥70 → alerte WhatsApp immédiate sur POST /bien. Seuil 50-69 → briefing matin. Commandes /match [adresse] et /notifier [nom] ajoutées. Ancien findMatchsForNewBien supprimé.
- Lead Intake "ImmOS Radar" (branche feature/leads-intake) : POST /leads/intake (HMAC Postmark) → parser Groq (extract nom/email/tel/bien/budget/portail strict null-first) → dedup timeline_events sur email+bien_reference (fallback email+subject) → INSERT acquereurs (agent_id=null, statut=nouveau) + timeline_events type=lead_intake → reply Resend avec lien wa.me pointant sur AGENT_PHONE. 3 fichiers src/modules/leads/ (parser/reply/intake) + register dans routes/index.js + 2 env vars (POSTMARK_INBOUND_SECRET, LEADS_EMAIL_DOMAIN). Réponse 200 immédiate, traitement async. GET /leads/intake/health pour monitoring.
- /qualification (PR #12) : agent envoie /qualification + vocal → Groq 8b extrait fiche structurée (nom, budget, type_bien, secteur, maturite, financement, frein, score) → INSERT acquereurs + timeline_events.ia_analyse → reply formaté. CHAUD si offre_faite, sinon TIEDE/FROID.
- intent.js pré-filtre 3 couches (PR #11) : regex CRM/SEARCH/COMMAND → Groq 8b 3 classes → CHAT fallback. Court-circuite le pipeline 8-classes pour les cas évidents. Skip si state actif.
- Fix session WhatsApp persistée (PR #10) : Array.push() ne déclenchait pas le Proxy SET de flows.getSession → history jamais sauvée → 2ème message après restart sans contexte. Fix : affectation directe au lieu de push, dans agent.js + assistant.js.
- CRM Vasseur démo (public/crm.html) : timeline events + 5 vues câblées (Pousser bien, Google Cal visite, BiensView top3 matches, ⌘K enrichi, leads historique/bien suggéré). PR #9 → mvp2
- Fix heure Paris (inject getParisTime dans prompts agent.js + assistant.js) + query Tavily enrichie pour follow-ups courts
- Fix timeline_events : ajout champ `type` NOT NULL manquant + vérification erreurs Supabase + dossier_ab_id dans mark_lost (5 fichiers corrigés)
- Upload photos via lien WhatsApp : token 24h → Supabase Storage `biens-photos` → notif agent
- WhatsApp Business API live
- Scoring boutons 9/6/3
- Relances frein-first
- Briefing matin cron
- Import CSV /import
- Tests d'intégration (`tests/integration.test.js`) : 7 endpoints critiques
- Agent auto-debug (`scripts/immos-agent.js` + `-reporter.js`) : détection
  erreurs runtime → Groq → patch auto si confidence > 0.85 → rollback si tests KO
- Workflow `.github/workflows/auto-debug.yml` : cron 4h + dispatch + PR auto

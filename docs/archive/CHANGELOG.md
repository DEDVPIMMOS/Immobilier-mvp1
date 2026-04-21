# Changelog

## [Phase 2] - 2026-03-25

### Added
- Structure modulaire `src/` (middleware, routes, services, utils)
- `README.md` complet (architecture, stack, endpoints)
- `CONTRIBUTING.md` (conventions code, workflow)
- `DOCS.md` + `docs/INDEX.md` (navigation documentation)
- `docs/PHASE2_RAPPORT_FINAL.md` (rapport refacto)

### Changed
- server.js réduit de 101 lignes (3622 → 3521)
- Documentation réorganisée en dossiers (architecture, api, guides, checklists, archive)
- Extraction fonctions vers modules (requireAuth, analyzeDictation, date/score/retry utils)

### Removed
- Fonctions dupliquées (8 supprimées de server.js)

### Tests
- ✅ 12/12 tests passing
- ✅ Syntaxe server.js OK

### Coût
- **$0.66** (~0.62€) en tokens API

---

## [MVP2] - 2026-02 (avant Phase 2)

### Added
- CRM dashboard (acquereurs, dossiers, actions)
- Relances intelligentes avec scoring
- Tags système
- Génération CR J+7
- API complète MVP2

### Changed
- Migration vers Groq (llama-3.3-70b)
- Deepgram + AssemblyAI pour transcription

---

## [MVP1] - 2025-02

### Added
- Upload audio + génération CR (vendeur + interne)
- Transcription Deepgram
- Stockage Supabase
- Auth JWT

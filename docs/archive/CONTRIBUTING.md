# Contributing to ImmOS

## Conventions de code

### Langue
- **Commentaires** : Français
- **Variables/Fonctions** : English (camelCase)
- **Commits** : Français

### Format commits
```
feat: description — pour nouvelle fonctionnalité
fix: description — pour bug fix
refactor: description — pour refacto sans changement fonctionnel
docs: description — pour documentation
test: description — pour tests
```

Exemples :
```
feat: extraire routes auth vers src/routes/auth.js
fix: corriger timeout Deepgram à 10 min
docs: ajouter guide migration MVP2
```

### JavaScript
- Vanilla JS uniquement (pas TypeScript, Babel, etc.)
- `const`/`let` plutôt que `var`
- Pas de console.log en production (sauf [ERROR], [WARN], [AUTH], [JOB])
- Try/catch obligatoire pour appels réseau
- Fonctions async/await préférées à .then()

### Fichiers
- HTML : `/public/`
- Routes : `/src/routes/`
- Services métier : `/src/services/`, `services/` (legacy)
- Helpers : `/src/utils/`
- Validation : `/validation/`
- Tests : `/tests/`

## Tests

Avant de commit, lancer :

```bash
npm test
node -c server.js  # vérifier syntaxe
```

Tous les tests doivent passer (12/12 actuellement).

## Pull requests

1. Clone + branch depuis `main`
2. Faire les changements
3. `npm test` + vérifier syntaxe
4. Commit avec message français
5. Push + PR vers `main`

## Structure projet (Phase 2+)

```
immos/
├── src/                 # Code modulaire
│   ├── middleware/      # Middlewares express
│   ├── routes/          # Routers modulaires
│   ├── services/        # Logique métier
│   └── utils/           # Helpers
├── services/            # Services legacy (pré-Phase 2)
├── validation/          # Schemas Zod
├── public/              # Frontend HTML/CSS/JS
├── docs/                # Documentation
├── tests/               # Tests
└── server.js            # Point d'entrée (Phase 2.2 : < 300 lignes)
```

## Documentation

Ajouter une doc pour :
- Architecture change (dossier `docs/architecture/`)
- API endpoints (dossier `docs/api/`)
- Guide utilisateur (dossier `docs/guides/`)

Update [`docs/INDEX.md`](docs/INDEX.md) si nécessaire.

## Sécurité

- ❌ Ne JAMAIS commit `.env` ou clés API
- ❌ Ne JAMAIS logguer données sensibles (emails, tokens, objections clients)
- ✅ Utiliser `process.env.*` pour secrets
- ✅ Try/catch sur tous appels externes
- ✅ Valider inputs avec schemas Zod

## Déploiement

Push sur `main` → Railway auto-déploie en prod.  
Attention : pas de rollback facile, vérifier avant commit !

## Questions ?

Voir [docs/INDEX.md](docs/INDEX.md) ou [README.md](README.md)

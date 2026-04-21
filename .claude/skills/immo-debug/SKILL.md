# /debug — Diagnostiquer un problème

Diagnostic rapide du serveur et de l'état de l'app.

## Déclenchement
Quand l'utilisateur dit : "debug", "ça marche pas", "erreur", "diagnostique", "pourquoi ça plante"

## Procédure

1. **Lire** docs/skills/ops-diagnostic.md (procédure complète)

2. **Vérifier que le serveur tourne** :
```bash
curl -s http://localhost:3000/api/health | head -c 100
```

3. **Si serveur down** → vérifier le processus :
```bash
lsof -ti:3000
```

4. **Si serveur up mais erreur** → vérifier les 3 health endpoints :
```bash
curl -s http://localhost:3000/api/health/errors | head -c 200
curl -s http://localhost:3000/api/health/crons | head -c 200
curl -s http://localhost:3000/api/health/costs | head -c 200
```

5. **Identifier le module** via CLAUDE.md racine → lire CONTEXT.md du module

6. **Tracer le flux** → identifier le point de rupture → format QUOI/OÙ/FLUX/CAUSE/FIX

7. NE PAS MODIFIER de fichier pendant le diagnostic

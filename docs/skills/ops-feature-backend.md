---
name: ops-feature-backend
description: Créer une feature backend. Utilise ce skill quand on te demande d'ajouter un endpoint, un service, une logique backend, un appel API, un appel Groq, une query Supabase, ou tout code dans src/.
---

# Feature Backend ImmOS

## Avant de coder
1. Identifie le module via docs/ROUTING.md
2. Lis le CONTEXT.md du module cible
3. Vérifie si un fichier existant fait déjà quelque chose de similaire

## Contraintes permanentes
- Fichier < 400 lignes (sinon découper)
- Ne touche JAMAIS aux fichiers dans public/
- Validation des inputs (type check, longueur, range)
- sanitizeForPrompt() sur tout input passé à Groq
- Rate limit sur les endpoints qui appellent Groq ou Tavily (2/min/agent)
- try/catch avec console.error sur tout appel externe
- .maybeSingle() au lieu de .single() sur les SELECT Supabase

## Structure d'un endpoint
```js
router.post('/api/mvp2/[route]', async (req, res) => {
  try {
    // 1. Valider inputs
    // 2. Query/Logic
    // 3. Réponse JSON
    res.json({ success: true, data });
  } catch (err) {
    console.error('[Module] Erreur:', err.message);
    res.status(500).json({ error: err.message });
  }
});
```

## Après le code
1. npm start → health 200
2. Met à jour le CONTEXT.md du module (endpoints, fichiers, lignes)
3. Commit : "feat: [description]"

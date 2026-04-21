---
name: ops-feature-frontend
description: Créer ou modifier une page frontend. Utilise ce skill quand on te demande de toucher un fichier HTML, CSS, un bouton, une page, le dashboard, l'interface, l'affichage, le design, ou tout fichier dans public/.
---

# Feature Frontend ImmOS

## Charte graphique (obligatoire)
Fond: #0B0D10 | Cards: rgba(235,230,220,0.04)+blur(20px) | Accent: #C9B88C
Texte: #EBE6DC | Secondaire: rgba(235,230,220,0.6) | Bordures: rgba(235,230,220,0.12)
Succès: #10B981 | Warning: #F59E0B | Erreur: #EF4444
Titres: Cormorant Garamond | Body: DM Sans
Cards: 24px | Boutons: 20px | Inputs: 12px

## Conventions JS
var + function(){} : upload, biens, actions, dossier-ab, bien, job
const/let + arrows : dashboard-frontend, seed-demo, import

## Règles obligatoires
- escHtml() sur TOUTE donnée utilisateur avant innerHTML
- Gérer le cas "aucune donnée" (message vide propre, pas un crash)
- Responsive mobile-first | Vanilla JS uniquement, pas de framework
- Ne touche JAMAIS aux fichiers dans src/
- PapaParse via CDN si besoin de parsing CSV

## escHtml (copier si absente)
```js
var escHtml = function(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
};
```

## Après le code
1. Vérifier charte + escape des données
2. Met à jour public/CONTEXT.md
3. Commit : "feat: [description]" ou "fix: [description]"

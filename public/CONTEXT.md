# Frontend — Pages HTML vanilla JS
18 pages HTML, pas de framework, charte graphique stricte.

## Charte graphique
Fond: #0B0D10 | Cards: rgba(235,230,220,0.04) + blur(20px)
Accent: #C9B88C | Texte: #EBE6DC | Secondaire: rgba(235,230,220,0.6)
Succès: #10B981 | Warning: #F59E0B | Erreur: #EF4444
Titres: Cormorant Garamond | Body: DM Sans
Cards: 24px | Boutons: 20px | Inputs: 12px

## Conventions JS
var + function(){} : upload, biens, actions, dossier-ab, bien, job
const/let + arrows : dashboard-frontend, seed-demo, import

## Pages
| Page | Lignes | Description |
|------|--------|-------------|
| dashboard-frontend.html | 3413 | Dashboard complet |
| upload.html | 2449 | Upload audio / dictée |
| dossier-ab.html | 1691 | Dossier acquéreur × bien |
| design-system.html | 1200 | Bibliothèque composants |
| job.html | 1060 | Détail job / CR |
| bien.html | 794 | Détail bien |
| actions.html | 739 | Actions du jour |
| matchmaker.html | 716 | Matching acquéreur-biens |
| import.html | 576 | Migration CRM 5 étapes |
| biens.html | 522 | Liste biens |
| login.html | 442 | Authentification |
| mvp3-mockup.html | 417 | Prototype MVP3 |
| register.html | 366 | Inscription |
| seed-demo.html | 262 | Page seed démo |
| settings.html | 147 | Préférences agent |
| 404.html | 109 | Page erreur |
| dashboard.html | 16 | Template minimal |
| sw.js | 90 | Service worker cache |

## Bugs résolus (ne pas réintroduire)
- XSS dans bien.html et upload.html → escHtml() obligatoire
- innerHTML sans escape → TOUJOURS escHtml() sur données utilisateur
- Endpoint generer-relance cassé → URL avec acqId + bienId

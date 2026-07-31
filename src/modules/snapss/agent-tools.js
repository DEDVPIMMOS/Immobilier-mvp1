/**
 * snapss/agent-tools.js — Outils de l'agent ImmOS (pivot 2026-07-24).
 *
 * Chaque outil ENCAPSULE une fonctionnalité existante (tunnel, rédaction, crm-sync, briefing…),
 * jamais de réécriture. Deux familles :
 *  - outils TERMINAUX : ils envoient eux-mêmes le(s) message(s) WhatsApp (cartes de sprint,
 *    brouillon recap, fiche…) → la boucle agent s'arrête, pas de 2e passage LLM (pas de doublon).
 *  - outils DONNÉES : ils renvoient du JSON à l'agent qui compose la réponse.
 *
 * GARDE-FOU CRM (côté CODE, pas prompt) : mettre_a_jour_crm n'écrit JAMAIS rien. Il arme une
 * proposition en session (état agent_confirm_crm) ; seule la réponse « oui » du closer, traitée
 * en DÉTERMINISTE par agent.js AVANT tout LLM, déclenche l'écriture (elle-même sous
 * SNAPSS_CRM_WRITE_MODE). L'agent ne peut structurellement pas écrire de sa propre initiative.
 */

const { supabase } = require('../../shared/supabase');
const { sendTextMessage } = require('../whatsapp/client');
const { getSession } = require('../whatsapp/flows');
const { saveSession } = require('../whatsapp/session-store');
const { sanitizeForPrompt } = require('../../shared/helpers');
const { STATUTS } = require('../calls/analyze');
const { frustrationLabels } = require('./frustrations');
const { fmtTelephone } = require('./phone');
const { fmtRdvJourHeure, parisDayStr } = require('./rdv-time');
const { metierAffiche } = require('../../data/snapss-catalog');

const CRM_CONFIRM_TTL_MS = 10 * 60 * 1000;

// mes_ventes — les commissions Snapss ont DEUX bandes de taux (relevé réel /commissions) :
// vente DIRECTE du closer ≈ 1,6x MRR (rate 1.36–1.6), commission INDIRECTE/override d'équipe ≈ 0,2x
// MRR (rate 0.2–0.21). Le taux (rate) est le seul discriminant fiable — l'API n'expose pas le closer.
const RATE_DIRECT_MIN = 1;      // rate >= 1 → vente directe (perso) · rate < 1 → indirecte (équipe/override)
const COMM_PERSO_DEFAUT = 1.6;  // repli SEULEMENT si l'API ne renvoie ni amount ni rate (jamais un MRR inventé)
const COMM_EQUIPE_DEFAUT = 0.2;

// ------------------------------------------------------------------ spec tools (format OpenAI)

const TOOLS_SPEC = [
  {
    type: 'function',
    function: {
      name: 'lancer_sprint',
      description: "Lance un sprint d'appels (tunnel de cartes lead avec boutons). À appeler quand le closer veut commencer/enchaîner les appels (« go 15 resto », « lance-moi un sprint de 20 sur les restaurants »).",
      parameters: {
        type: 'object',
        properties: {
          nombre: { type: 'integer', description: 'Nombre de leads à appeler (1-100)' },
          filtre: { type: 'string', description: "Filtre optionnel, un seul : resto, coiffeur, institut, retail, tatoueur, coach, garage, boulangerie, nrp1, nrp2, nrp3, nrp, nouveau, appeler, acloser, noshow, gagne, cb. Omettre si pas de filtre." },
        },
        required: ['nombre'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_sprint',
      description: 'Arrête proprement le sprint en cours (bilan envoyé au closer).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'chercher_lead',
      description: "Charge la fiche COMPLÈTE d'un lead (statut, métier, segment, frustrations, RDV, date de relance, dernier appel, notes CRM, analyses des derniers appels) pour raisonner dessus. OBLIGATOIRE avant toute réponse qui parle d'un lead précis.",
      parameters: {
        type: 'object',
        properties: { nom_ou_entreprise: { type: 'string', description: "Nom du contact et/ou de l'entreprise tel que dit par le closer (ex. « Ilias », « André de Barbercheap »)" } },
        required: ['nom_ou_entreprise'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pipeline_overview',
      description: "État détaillé du pipeline du closer : compteurs par statut, leads chauds, RDV du jour avec heures, leads à rappeler aujourd'hui, leads déjà traités aujourd'hui.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mes_ventes',
      description: "Liste les ventes (deals signés) du closer sur une période et calcule ses commissions (montants réels facturés par Snapss). Utilise quand le closer demande ses ventes, sa facture, ses commissions, ses gains, ou un récap de ses résultats (« liste mes ventes de juillet », « ma facture du mois », « combien j'ai gagné cette semaine »).",
      parameters: {
        type: 'object',
        properties: {
          depuis: { type: 'string', description: 'Date de début AAAA-MM-JJ. « ce mois »/« juillet » → 1er du mois (utilise la date AUJOURD\'HUI du contexte pour l\'année). « cette semaine » → lundi. « depuis le 1er juillet » → 2026-07-01.' },
          jusqua: { type: 'string', description: 'Date de fin AAAA-MM-JJ. Par défaut aujourd\'hui. Omettre pour « jusqu\'à maintenant ».' },
          inclure_equipe: { type: 'boolean', description: 'true = inclure aussi ce que le closer touche sur les ventes de son équipe (closers supervisés) : ses overrides + les ventes directes des coéquipiers agrégées via leurs clés, override ~0,2x MRR, nom du closer par vente. false/omis = seulement ses ventes directes.' },
        },
        required: ['depuis'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'briefing_jour',
      description: "Envoie au closer le plan d'appels STANDARD du jour (priorisé par statut et fenêtres métier). À appeler pour « brief », « organise ma journée/aprem », « je fais quoi » SANS contrainte. INTERDIT si le closer donne une contrainte perso (« j'ai cours à 15h », « je finis à 17h ») : ce plan standard l'ignorerait — appelle pipeline_overview et compose toi-même un plan qui respecte sa contrainte. Le message part directement, chiffres exacts garantis.",
      parameters: {
        type: 'object',
        properties: { detail: { type: 'boolean', description: 'true = version détaillée groupée par créneau' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rediger_message',
      description: "Génère un brouillon de message WhatsApp RÉDIGÉ pour un prospect nommé (recap d'offre ou code promo) + lien d'envoi. Rien ne part automatiquement au prospect. PAS pour donner un lien ou une URL (« le lien essai 7j », « lien 59€ », lien Stripe, code promo seul) : ces demandes se répondent DIRECTEMENT en texte avec le bloc LIENS SNAPSS du contexte, sans outil.",
      parameters: {
        type: 'object',
        properties: {
          lead_nom: { type: 'string', description: "Nom/entreprise du lead tel que dit par le closer" },
          type: { type: 'string', enum: ['recap', 'promo'], description: 'recap = récapitulatif offre, promo = code promo' },
        },
        required: ['lead_nom', 'type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fiche_lead',
      description: "Affiche au closer la fiche formatée d'un lead (téléphone cliquable, statut, frustrations, dernières notes CRM, dernier CR). À utiliser quand il demande LA FICHE ; pour raisonner/conseiller, utiliser chercher_lead.",
      parameters: {
        type: 'object',
        properties: { nom_ou_entreprise: { type: 'string' } },
        required: ['nom_ou_entreprise'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mettre_a_jour_crm',
      description: "Propose une écriture CRM (statut et/ou note, et date+heure du RDV si RDV_PRIS) sur un lead. UNIQUEMENT si le closer l'a demandé EXPLICITEMENT (« passe-le en NRP », « note que… »). Jamais de ta propre initiative : si tu PENSES qu'un statut devrait changer, suggère-le en texte. Le closer devra confirmer par oui/non avant toute écriture réelle.",
      parameters: {
        type: 'object',
        properties: {
          lead_id: { type: 'string', description: 'id interne du lead, obtenu via chercher_lead (champ id)' },
          statut: { type: 'string', enum: STATUTS, description: 'Nouveau statut demandé (omettre si note seule)' },
          note: { type: 'string', description: 'Note CRM pour les fondateurs (omettre si statut seul)' },
          rdv_datetime: { type: 'string', description: "Date+heure du RDV au format YYYY-MM-DDTHH:MM (heure de Paris), UNIQUEMENT si le statut proposé est RDV_PRIS et que le closer a donné un JOUR et une HEURE précis (« mercredi à 15h »). Jour sans heure → omettre (jamais de T00:00 inventé)." },
        },
        required: ['lead_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'meteo',
      description: "Météo ACTUELLE réelle (API open-meteo, gratuite). À appeler quand le closer demande la météo ou la température — tu n'as pas accès à internet sans cet outil. Par défaut Paris ; passe latitude/longitude si le closer nomme une autre ville dont tu connais les coordonnées.",
      parameters: {
        type: 'object',
        properties: {
          latitude: { type: 'number', description: 'Latitude (défaut 48.8566 = Paris)' },
          longitude: { type: 'number', description: 'Longitude (défaut 2.3522 = Paris)' },
          lieu: { type: 'string', description: 'Nom du lieu, pour la réponse (défaut Paris)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'traiter_compte_rendu',
      description: "UNIQUEMENT pour un VOCAL : si le vocal transcrit RACONTE un appel avec un prospect (compte-rendu : « j'ai eu machin, il veut réfléchir… »), lance le pipeline CR complet (analyse, matching, confirmation, CRM). Ne résume jamais un CR toi-même.",
      parameters: { type: 'object', properties: {} },
    },
  },
];

// ------------------------------------------------------------------ résolution de lead

/**
 * Résolution SOUPLE d'une saisie libre (« Ilias », « André de Barbercheap », entreprise seule…).
 * 1) matchProspect (matcher du CR : entreprise OU contact, sous-chaîne compacte, resync auto) —
 *    couvre l'entreprise seule, que resolveLead rejette quand un contact existe en base.
 * 2) repli : toutes les découpes « nom | entreprise » via resolveLead (tolérant typo/Levenshtein).
 */
async function resolveLeadSouple(input, closer) {
  const saisie = String(input || '').trim();
  if (!saisie) return { status: 'none', matches: [] };

  try {
    const { matchProspect } = require('./matching');
    const m = await matchProspect({ societe: saisie, lead_evoque: saisie }, closer);
    // approx = rapproché par tolérance de faute (Levenshtein) → PROPOSÉ, jamais utilisé tel quel.
    if (m.status === 'unique') return { status: m.approx ? 'propose' : 'exact', matches: m.matches };
    if (m.status === 'multiple') return { status: 'multiple', matches: m.matches };
  } catch (e) { console.warn('[agent-tools] matchProspect KO:', e.message); }

  const { resolveLead } = require('./redaction-command');
  const tokens = saisie.split(/\s+/).filter(Boolean);
  const RANG = { none: 0, multiple: 1, propose: 2, exact: 3 };
  let best = { status: 'none', matches: [] };
  for (let i = 0; i <= tokens.length; i++) {
    const nom = tokens.slice(0, i).join(' ');
    const entreprise = tokens.slice(i).join(' ');
    let r;
    try { r = await resolveLead(nom, entreprise, closer); } catch { continue; }
    if (RANG[r.status] > RANG[best.status]) best = r;
    if (best.status === 'exact') break;
  }
  return best;
}

/** Fiche complète : row prospects + notes CRM (GET /leads/:id) + dernières analyses d'appels. */
async function loadFicheComplete(prospectId, closer) {
  const { fetchLeadDetail, derniereNoteFrom } = require('./tunnel');
  const { data, error } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact, telephone, email, statut, metier, secteur, segment, frustrations, rdv_datetime, date_relance, dernier_appel_at, created_at')
    .eq('id', prospectId)
    .maybeSingle();
  if (error || !data) return null;
  const p = data;

  const detail = await fetchLeadDetail(p.snapss_id, closer);
  const notes = (detail && Array.isArray(detail.notes) ? detail.notes : [])
    .filter((n) => n && typeof n.action === 'string' && n.action.trim() && !n.action.trim().startsWith('Statut'))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 6)
    .map((n) => ({ date: (n.createdAt || '').slice(0, 10), texte: sanitizeForPrompt(n.action, 300) }));
  const frusApi = detail && detail.lead && Array.isArray(detail.lead.frustrations) ? detail.lead.frustrations : null;

  let appels = [];
  try {
    const { data: calls } = await supabase
      .from('calls')
      .select('analysis, created_at')
      .eq('prospect_id', p.id)
      .not('analysis', 'is', null)
      .order('created_at', { ascending: false })
      .limit(3);
    appels = (calls || []).map((c) => ({
      date: (c.created_at || '').slice(0, 10),
      temperature: c.analysis.temperature || null,
      statut_detecte: c.analysis.statut_detecte || null,
      offre: c.analysis.offre_suggeree || null,
      freins: c.analysis.freins_detectes || [],
      resume: sanitizeForPrompt(c.analysis.resume_factuel || '', 400),
    }));
  } catch (e) { console.warn('[agent-tools] lecture calls KO:', e.message); }

  return {
    id: p.id,
    entreprise: p.nom_entreprise,
    contact: p.nom_contact,
    telephone: fmtTelephone(p.telephone) || p.telephone || null,
    statut: p.statut,
    metier: metierAffiche(p) || p.metier,
    secteur: p.secteur,
    segment: p.segment,
    cb_ajoutee: p.segment === 'Gratuit + carte',
    frustrations: frustrationLabels(frusApi || p.frustrations || []),
    rdv: p.rdv_datetime ? (fmtRdvJourHeure(p.rdv_datetime) || p.rdv_datetime) : null,
    date_relance: p.date_relance || null,
    dernier_appel: p.dernier_appel_at ? String(p.dernier_appel_at).slice(0, 10) : null,
    arrive_le: p.created_at ? String(p.created_at).slice(0, 10) : null,
    notes_crm: notes,
    derniers_appels_analyses: appels,
  };
}

/** Résout + charge, ou renvoie une réponse "pas trouvé / lequel ?" prête pour l'agent. */
async function chercherLeadData(input, closer) {
  const r = await resolveLeadSouple(input, closer);
  if (r.status === 'none') return { erreur: `Aucun lead trouvé pour « ${input} ». Demande au closer de préciser le nom exact.` };
  if (r.status === 'multiple') {
    return { ambigu: true, candidats: r.matches.slice(0, 5).map((m) => ({ id: m.id, entreprise: m.nom_entreprise, contact: m.nom_contact })), consigne: 'Plusieurs leads possibles : demande au closer lequel.' };
  }
  const fiche = await loadFicheComplete(r.matches[0].id, closer);
  if (!fiche) return { erreur: 'Lead trouvé mais fiche illisible (base). Réessayer.' };
  if (r.status === 'propose') fiche.matching = 'approximatif (vérifier avec le closer que c\'est le bon)';
  return fiche;
}

// ------------------------------------------------------------------ mes_ventes (facture / commissions)

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const jjmm = (ymd) => (typeof ymd === 'string' && ymd.length >= 10 ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}` : ymd);
/** Valide/normalise un argument date en "AAAA-MM-JJ", ou null si absent/mal formé. */
function normDateArg(v) {
  const s = String(v || '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
/** Une ligne de commission tombe-t-elle dans [depuis, jusqua] (jour de Paris de createdAt) ? */
function inPeriode(c, depuis, jusqua) {
  const jour = c && c.createdAt ? parisDayStr(new Date(c.createdAt)) : null;
  return jour && jour >= depuis && jour <= jusqua;
}
const rateOf = (c) => (Number.isFinite(c.rate) ? c.rate : COMM_PERSO_DEFAUT); // rate absent → traité comme direct
/**
 * Identité d'UNE vente, stable ENTRE les clés (dédup équipe). `client.leadId` est un id de lead
 * GLOBAL (vérifié : la même vente vue en override sur la clé d'Arthur et en direct sur la clé du
 * coéquipier partage le leadId). Repli clientId, puis entreprise+jour+MRR.
 */
function saleKey(c) {
  const leadId = c && c.client && c.client.leadId;
  if (leadId) return `lead:${leadId}`;
  if (c && c.clientId) return `cli:${c.clientId}`;
  const ent = String((c && c.client && (c.client.entreprise || c.client.nom)) || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const jour = c && c.createdAt ? parisDayStr(new Date(c.createdAt)) : '';
  return `k:${ent}|${jour}|${c && c.baseAmount}`;
}
/** Ligne commission Snapss → objet vente. On LIT `amount` (calcul Snapss), repli documenté sinon. */
function toVente(c, tauxDefaut) {
  const mrr = Number.isFinite(c.baseAmount) ? c.baseAmount : null;
  let commission = Number.isFinite(c.amount) ? c.amount : null;
  let note = null;
  if (commission === null) {
    if (mrr !== null && Number.isFinite(c.rate)) commission = round2(mrr * c.rate);
    else if (mrr !== null) commission = round2(mrr * tauxDefaut); // repli documenté (jamais un MRR inventé)
    else note = 'montant à vérifier (Snapss n\'a renvoyé ni MRR ni commission)';
  }
  const v = {
    entreprise: (c.client && (c.client.entreprise || c.client.nom)) || '(client inconnu)',
    date: c.createdAt ? parisDayStr(new Date(c.createdAt)) : null,
    mrr,
    commission,
    statut_paiement: c.status === 'PAID' ? 'payé' : 'en attente',
  };
  if (note) v.note = note;
  return v;
}

/**
 * Construit le récap ventes+commissions (PUR, testable). Source = GET /commissions.
 * On NE recalcule PAS les commissions du closer : on lit `amount` (calcul Snapss, cf. CONTEXT §10).
 *
 * PERSO = commissions du closer courant à rate>=1 (vente directe ~1,6x MRR).
 * ÉQUIPE (si inclure_equipe) = ce qu'Arthur touche sur les ventes de son équipe, de DEUX sources :
 *   1) ses overrides à lui (sa clé, rate<1) → montant AUTORITAIRE lu depuis `amount` ;
 *   2) les ventes DIRECTES des coéquipiers (leur clé, rate>=1) → Arthur touche 0,2x MRR (calculé,
 *      car l'override peut ne jamais apparaître sur sa clé). Le nom du closer est attaché.
 * DÉDUP : une même vente vue des deux côtés (override d'Arthur ET direct du coéquipier, même
 * saleKey) n'est comptée qu'UNE fois — l'override autoritaire prime, enrichi du nom du closer.
 *
 * @param {Array} commissions - GET /commissions du closer courant
 * @param {{depuis:string, jusqua:string, inclure_equipe:boolean, equipe?:Array<{closer:string, commissions:Array}>}} opts
 */
function buildVentesReport(commissions, opts) {
  const { depuis, jusqua, inclure_equipe: inclureEquipe, equipe } = opts;
  const arthur = (Array.isArray(commissions) ? commissions : []).filter((c) => inPeriode(c, depuis, jusqua));

  const ventesPerso = arthur.filter((c) => rateOf(c) >= RATE_DIRECT_MIN).map((c) => toVente(c, COMM_PERSO_DEFAUT));

  let ventesEquipe = [];
  if (inclureEquipe) {
    // (2) ventes directes des coéquipiers (leur clé, rate>=1) → saleKey → nom du closer.
    const teamDirect = [];
    for (const t of (Array.isArray(equipe) ? equipe : [])) {
      const nom = (t && t.closer) || null;
      for (const c of (Array.isArray(t && t.commissions) ? t.commissions : [])) {
        if (inPeriode(c, depuis, jusqua) && rateOf(c) >= RATE_DIRECT_MIN) teamDirect.push({ c, closer: nom });
      }
    }
    const keyToCloser = new Map();
    for (const d of teamDirect) if (!keyToCloser.has(saleKey(d.c))) keyToCloser.set(saleKey(d.c), d.closer);

    // (1) overrides d'Arthur (sa clé, rate<1) : montant autoritaire, nom du closer si retrouvé.
    const overrideKeys = new Set();
    const overrideRows = arthur.filter((c) => rateOf(c) < RATE_DIRECT_MIN).map((c) => {
      overrideKeys.add(saleKey(c));
      const v = toVente(c, COMM_EQUIPE_DEFAUT);
      v.closer = keyToCloser.get(saleKey(c)) || null; // null = override sur une vente hors équipe connue
      return v;
    });

    // (2 bis) ventes coéquipier NON déjà couvertes par un override d'Arthur → commission = 0,2x MRR.
    const teamRows = teamDirect
      .filter((d) => !overrideKeys.has(saleKey(d.c)))
      .map((d) => {
        const mrr = Number.isFinite(d.c.baseAmount) ? d.c.baseAmount : null;
        const v = {
          entreprise: (d.c.client && (d.c.client.entreprise || d.c.client.nom)) || '(client inconnu)',
          date: d.c.createdAt ? parisDayStr(new Date(d.c.createdAt)) : null,
          mrr,
          commission: mrr !== null ? round2(mrr * COMM_EQUIPE_DEFAUT) : null,
          statut_paiement: d.c.status === 'PAID' ? 'payé' : 'en attente',
          closer: d.closer,
        };
        if (mrr === null) v.note = 'montant à vérifier (aucun MRR renvoyé par Snapss)';
        return v;
      });

    ventesEquipe = overrideRows.concat(teamRows);
  }

  const totaux = (v) => ({
    nombre: v.length,
    mrr_total: round2(v.reduce((s, x) => s + (x.mrr || 0), 0)),
    commission_totale: round2(v.reduce((s, x) => s + (x.commission || 0), 0)),
    ...(v.some((x) => x.note) ? { a_verifier: v.filter((x) => x.note).length } : {}),
  });
  const totalPerso = totaux(ventesPerso);
  const totalEquipe = totaux(ventesEquipe);

  const out = {
    periode: `${jjmm(depuis)} - ${jjmm(jusqua)}`,
    ventes_perso: ventesPerso,
    total_perso: totalPerso,
    source: 'API Snapss GET /commissions — montants réels facturés par Snapss (non recalculés). Perso = vente directe (~1,6x MRR).',
  };
  if (inclureEquipe) {
    out.ventes_equipe = ventesEquipe;
    out.total_equipe = totalEquipe;
    out.avertissement_equipe = 'Équipe = ce qu\'Arthur touche sur les ventes de ses closers (override ~0,2x MRR). Ventes directes des coéquipiers agrégées via leurs clés (closer nommé) ; un override d\'Arthur sur une vente hors équipe connue reste closer:null.';
  }
  out.total_general = { commission_totale: round2(totalPerso.commission_totale + (inclureEquipe ? totalEquipe.commission_totale : 0)) };

  if (ventesPerso.length === 0 && (!inclureEquipe || ventesEquipe.length === 0)) {
    out.message = `Aucune vente sur la période ${out.periode}.`;
  }
  out.consigne = 'Formate un récap clair et court : liste chaque vente (entreprise, date JJ/MM, MRR, commission en €), puis les totaux (nombre de ventes, commission totale). Pour l\'équipe, indique le nom du closer par vente. Montants en euros. Ne recalcule rien, reprends ces chiffres tels quels.';
  return out;
}

/**
 * mes_ventes : GET /commissions du closer courant ; si inclure_equipe, agrège AUSSI les commissions
 * de chaque AUTRE closer actif (table `closers`, clés isolées) pour les ventes directes de l'équipe.
 * @returns {Promise<Object>} JSON pour l'agent (data tool, NON terminal — l'agent formate la réponse).
 */
async function mesVentesData(a, closer) {
  const depuis = normDateArg(a.depuis);
  if (!depuis) return { erreur: 'Date de début (depuis) manquante ou mal formée. Format attendu AAAA-MM-JJ (ex. 2026-07-01). Demande la période au closer.' };
  const jusqua = normDateArg(a.jusqua) || parisDayStr(new Date());
  const inclureEquipe = a.inclure_equipe === true || a.inclure_equipe === 'true';

  const { snapssGet } = require('./client');
  let commissions;
  try {
    commissions = await snapssGet('/commissions', { apiKey: closer && closer.apiKey });
  } catch (e) {
    return { erreur: `Récupération des commissions Snapss impossible (${e.message}). Dis-le au closer, ne donne aucun chiffre.` };
  }

  const equipe = [];
  const equipeErrors = [];
  if (inclureEquipe) {
    // Clés API des coéquipiers = table `closers` (Supabase, service-role, jamais en dur). On requête
    // chaque AUTRE closer (≠ courant par numéro ET par clé, robuste au repli env '__env__').
    const { listActiveClosers } = require('./closers');
    let team = [];
    try { team = await listActiveClosers(); } catch (e) { equipeErrors.push(`liste closers KO (${e.message})`); }
    const myKey = closer && closer.apiKey;
    const myNum = String((closer && closer.numero) || '');
    const autres = team.filter((t) => t && t.apiKey && t.apiKey !== myKey && String(t.numero) !== myNum);
    for (const t of autres) {
      try {
        const com = await snapssGet('/commissions', { apiKey: t.apiKey });
        equipe.push({ closer: t.nom || String(t.numero), commissions: Array.isArray(com) ? com : [] });
      } catch (e) { equipeErrors.push(`${t.nom || t.numero} (${e.message})`); }
    }
  }

  const report = buildVentesReport(commissions, { depuis, jusqua, inclure_equipe: inclureEquipe, equipe });
  if (inclureEquipe) {
    report.equipe_closers = equipe.map((t) => t.closer);
    if (equipeErrors.length) report.equipe_incomplet = `Clés équipe non lues (chiffres équipe partiels) : ${equipeErrors.join(' ; ')}`;
  }
  return report;
}

// ------------------------------------------------------------------ exécution des outils

/**
 * Exécute un outil. ctx = { from, closer, crAudio? } (crAudio = vocal hors sprint déjà téléchargé
 * et transcrit : { buffer, msgId, mimeType, pretranscribed }).
 * @returns {Promise<{toLLM:?string, terminal:boolean}>}
 */
async function executeTool(name, args, ctx) {
  const { from, closer } = ctx;
  const a = args || {};

  switch (name) {
    case 'lancer_sprint': {
      const { handleTunnelText } = require('./tunnel');
      const n = Math.max(1, Math.min(100, parseInt(a.nombre, 10) || 0));
      if (!n) return { toLLM: 'nombre invalide — demande au closer combien de leads.', terminal: false };
      const cmd = `go ${n}${a.filtre ? ` ${String(a.filtre).trim().split(/\s+/)[0]}` : ''}`;
      await handleTunnelText(from, cmd); // gère lui-même filtre inconnu, sprint déjà actif, fenêtres…
      return { toLLM: null, terminal: true };
    }

    case 'stop_sprint': {
      const { handleTunnelText } = require('./tunnel');
      await handleTunnelText(from, 'stop sprint'); // bilan ou « pas de sprint en cours » envoyé direct
      return { toLLM: null, terminal: true };
    }

    case 'chercher_lead': {
      // Tolérance d'arguments : le 70b varie parfois le nom du champ — on ne perd pas le tour pour ça.
      const cible = a.nom_ou_entreprise || a.lead_name || a.lead_nom || a.nom || a.lead || a.entreprise || a.query || '';
      const r = await resolveLeadSouple(cible, closer);
      // Plusieurs candidats → désambiguïsation par boutons/liste (état agent_disambiguate) :
      // le closer choisit, puis l'agent est relancé avec sa question + la fiche du lead choisi.
      if (r.status === 'multiple') {
        const { armAgentDisambiguation } = require('./disambiguation');
        await armAgentDisambiguation(from, { action: 'chercher_lead', cible: String(cible), user_text: ctx.userText || String(cible), candidates: r.matches });
        return { toLLM: null, terminal: true };
      }
      if (r.status === 'none') return { toLLM: JSON.stringify({ erreur: `Aucun lead trouvé pour « ${cible} ». Demande au closer de préciser le nom exact.` }), terminal: false };
      const fiche = await loadFicheComplete(r.matches[0].id, closer);
      if (!fiche) return { toLLM: JSON.stringify({ erreur: 'Lead trouvé mais fiche illisible (base). Réessayer.' }), terminal: false };
      if (r.status === 'propose') fiche.matching = 'approximatif (vérifier avec le closer que c\'est le bon)';
      return { toLLM: JSON.stringify(fiche), terminal: false };
    }

    case 'pipeline_overview': {
      const { getPipelineContext } = require('./agent-prompt');
      const pc = await getPipelineContext(closer);
      const extras = overviewExtras(pc.rows);
      return { toLLM: `${pc.digest}\n${extras}`, terminal: false };
    }

    case 'briefing_jour': {
      const { buildPlan, formatPlanCondensed, formatPlanDetail, syncBanner } = require('./briefing');
      const { getPipelineContext } = require('./agent-prompt');
      const pc = await getPipelineContext(closer, { fresh: true });
      const plan = await buildPlan(new Date(), null, pc.rows);
      const txt = a.detail ? formatPlanDetail(plan) : formatPlanCondensed(plan);
      const banner = syncBanner(pc.sync);
      await sendTextMessage(from, `${banner ? banner + '\n' : ''}${txt}`).catch(() => {});
      return { toLLM: null, terminal: true };
    }

    case 'rediger_message': {
      const { handleRedactionCommand } = require('./redaction-command');
      const type = a.type === 'promo' ? 'promo' : 'recap';
      const ok = await handleRedactionCommand(from, `${type} ${String(a.lead_nom || '').trim()}`);
      if (ok) return { toLLM: null, terminal: true }; // brouillon/questions envoyés par le flux existant
      return { toLLM: 'La commande rédaction n\'a pas abouti — demande au closer de préciser le lead.', terminal: false };
    }

    case 'fiche_lead': {
      const cible = a.nom_ou_entreprise || a.lead_name || a.lead_nom || a.nom || a.lead || a.entreprise || a.query || '';
      const r = await resolveLeadSouple(cible, closer);
      // Plusieurs candidats → boutons/liste ; au choix, la fiche part directement (déterministe).
      if (r.status === 'multiple') {
        const { armAgentDisambiguation } = require('./disambiguation');
        await armAgentDisambiguation(from, { action: 'fiche_lead', cible: String(cible), user_text: ctx.userText || String(cible), candidates: r.matches });
        return { toLLM: null, terminal: true };
      }
      if (r.status === 'none') return { toLLM: JSON.stringify({ erreur: `Aucun lead trouvé pour « ${cible} ». Demande au closer de préciser le nom exact.` }), terminal: false };
      const fiche = await loadFicheComplete(r.matches[0].id, closer);
      if (!fiche) return { toLLM: JSON.stringify({ erreur: 'Lead trouvé mais fiche illisible (base). Réessayer.' }), terminal: false };
      const avertApprox = r.status === 'propose' ? '\n⚠️ Rapprochement approximatif — vérifie que c\'est le bon lead.' : '';
      await sendTextMessage(from, formatFiche(fiche) + avertApprox).catch(() => {});
      return { toLLM: null, terminal: true };
    }

    case 'meteo': {
      const lat = Number.isFinite(a.latitude) ? a.latitude : 48.8566;
      const lon = Number.isFinite(a.longitude) ? a.longitude : 2.3522;
      const lieu = (a.lieu && String(a.lieu).trim()) || 'Paris';
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = await res.json();
        const cw = j && j.current_weather;
        if (!cw || typeof cw.temperature !== 'number') throw new Error('réponse sans current_weather');
        return {
          toLLM: JSON.stringify({
            lieu, temperature_c: cw.temperature, condition: conditionMeteo(cw.weathercode), vent_kmh: cw.windspeed,
            consigne: 'Réponds en UNE phrase (température + condition), pas un bulletin météo.',
          }),
          terminal: false,
        };
      } catch (e) {
        return { toLLM: `Météo indisponible (${e.message}). Dis-le au closer en une phrase, sans inventer de température.`, terminal: false };
      }
    }

    case 'mes_ventes': {
      const data = await mesVentesData(a, closer);
      return { toLLM: JSON.stringify(data), terminal: false };
    }

    case 'mettre_a_jour_crm':
      return await proposerEcritureCrm(from, a, closer);

    case 'traiter_compte_rendu': {
      if (!ctx.crAudio) return { toLLM: 'Outil réservé aux vocaux — ici c\'est un texte, réponds normalement.', terminal: false };
      return await executerCrGenerique(ctx);
    }

    default:
      return { toLLM: `outil inconnu: ${name}`, terminal: false };
  }
}

/** Code météo WMO (open-meteo) → condition courte en français. */
function conditionMeteo(code) {
  const c = Number(code);
  if (c === 0) return 'ciel dégagé';
  if (c === 1 || c === 2) return 'peu nuageux';
  if (c === 3) return 'couvert';
  if (c === 45 || c === 48) return 'brouillard';
  if (c >= 51 && c <= 57) return 'bruine';
  if (c >= 61 && c <= 67) return 'pluie';
  if (c >= 71 && c <= 77) return 'neige';
  if (c >= 80 && c <= 82) return 'averses';
  if (c === 85 || c === 86) return 'averses de neige';
  if (c >= 95) return 'orage';
  return 'conditions inconnues';
}

/** Lignes complémentaires du pipeline_overview (calculées en JS, jamais par le LLM). */
function overviewExtras(rows) {
  const auj = parisDayStr(new Date());
  const rdvJour = rows.filter((r) => r.statut === 'RDV_PRIS' && ((r.rdv_datetime && fmtRdvJourHeure(r.rdv_datetime) && String(parisDayStr(new Date(r.rdv_datetime))) === auj) || String(r.date_relance || '') === auj))
    .map((r) => `${r.nom_entreprise}${r.rdv_datetime ? ` (${fmtRdvJourHeure(r.rdv_datetime)})` : ' (heure à caler)'}`);
  const aRappeler = rows.filter((r) => r.statut === 'APPELER' && r.date_relance && String(r.date_relance) <= auj).map((r) => r.nom_entreprise);
  const traites = rows.filter((r) => r.dernier_appel_at && parisDayStr(new Date(r.dernier_appel_at)) === auj);
  return [
    `RDV AUJOURD'HUI : ${rdvJour.join(' ; ') || 'aucun'}`,
    `À RAPPELER AUJOURD'HUI (échéance atteinte) : ${aRappeler.slice(0, 10).join(' ; ') || 'aucun'}${aRappeler.length > 10 ? ` (+${aRappeler.length - 10})` : ''}`,
    `DÉJÀ APPELÉS AUJOURD'HUI : ${traites.length}`,
  ].join('\n');
}

/** Fiche formatée pour affichage direct (déterministe, même esprit que la carte tunnel). */
function formatFiche(f) {
  const l = [
    `📇 ${f.entreprise || f.contact || '?'}${f.contact && f.contact !== f.entreprise ? ` — ${f.contact}` : ''}`,
    f.telephone ? `📱 ${f.telephone}` : '📱 (pas de numéro)',
    `${f.statut || '?'}${f.metier ? ` · ${f.metier}` : ''}${f.cb_ajoutee ? ' · 💳 CB ajoutée' : (f.segment ? ` · ${f.segment}` : '')}`,
  ];
  if (f.rdv) l.push(`🕐 RDV ${f.rdv}`);
  if (f.date_relance) l.push(`⏰ Relance prévue : ${f.date_relance}`);
  if (f.dernier_appel) l.push(`📞 Dernier appel : ${f.dernier_appel}`);
  if (f.frustrations.length) l.push(`😤 ${f.frustrations.join(' · ')}`);
  for (const n of f.notes_crm.slice(0, 3)) l.push(`🗒️ ${n.date} — ${n.texte}`);
  const cr = f.derniers_appels_analyses[0];
  if (cr) l.push(`🎙️ Dernier CR (${cr.date}) : ${cr.temperature || '?'} — ${cr.resume || ''}`.trim());
  return l.join('\n');
}

/** Arme la proposition CRM en session — AUCUNE écriture ici (garde-fou côté code). */
async function proposerEcritureCrm(from, a, closer) {
  if (!a.statut && !a.note) return { toLLM: 'Rien à écrire (ni statut ni note). Suggère en texte à la place.', terminal: false };
  if (a.statut && !STATUTS.includes(a.statut)) return { toLLM: `Statut invalide : ${a.statut}. Statuts valides : ${STATUTS.join(', ')}.`, terminal: false };
  // rdv_datetime : format naïf Paris "YYYY-MM-DDTHH:MM" exigé, et UNIQUEMENT avec RDV_PRIS.
  // Invalide → écarté avec message explicite (règle d'or : jamais une fausse date en base).
  let rdvDt = null;
  if (a.rdv_datetime) {
    const s = String(a.rdv_datetime).trim().slice(0, 16);
    if (a.statut !== 'RDV_PRIS') return { toLLM: 'rdv_datetime n\'est accepté qu\'avec statut RDV_PRIS. Retire-le ou passe le statut RDV_PRIS.', terminal: false };
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) || isNaN(new Date(s).getTime())) {
      return { toLLM: `rdv_datetime invalide (${JSON.stringify(a.rdv_datetime)}) — format attendu YYYY-MM-DDTHH:MM (heure de Paris). Corrige ou omets-le.`, terminal: false };
    }
    rdvDt = s;
  }

  // lead_id = uuid interne attendu (alias tolérés : le 70b varie le nom du champ) ; si l'agent
  // passe un NOM, on le résout (exact/unique seulement — un match ambigu ne déclenche jamais une
  // proposition d'écriture sur le mauvais lead). Tout échec ici = RIEN n'est proposé ni écrit,
  // et le message le dit explicitement pour que l'agent n'annonce jamais un faux succès.
  const ECHEC = 'ÉCHEC — RIEN n\'a été proposé ni écrit au CRM. N\'annonce PAS de mise à jour. ';
  let leadId = String(a.lead_id || a.id || a.prospect_id || a.lead || '').trim();
  if (leadId && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(leadId)) {
    const r = await resolveLeadSouple(leadId, closer);
    if (r.status === 'exact' && r.matches.length === 1) leadId = r.matches[0].id;
    else if (r.status === 'multiple') {
      // Désambiguïsation par boutons/liste : au choix du closer, la proposition CRM est re-armée
      // sur le lead choisi (puis toujours confirmée oui/non — aucune écriture ici).
      const { armAgentDisambiguation } = require('./disambiguation');
      await armAgentDisambiguation(from, {
        action: 'mettre_a_jour_crm', cible: leadId, user_text: null,
        args: { statut: a.statut || null, note: a.note || null, rdv_datetime: a.rdv_datetime || null },
        candidates: r.matches,
      });
      return { toLLM: null, terminal: true };
    }
    else if (r.status === 'propose' && r.matches.length === 1) return { toLLM: `${ECHEC}Match approximatif : « ${r.matches[0].nom_entreprise} » (id ${r.matches[0].id}). Vérifie avec le closer que c'est bien lui avant de rappeler cet outil avec cet id.`, terminal: false };
    else return { toLLM: `${ECHEC}Aucun lead trouvé pour « ${leadId} ». Appelle chercher_lead d'abord et rappelle cet outil avec son champ id.`, terminal: false };
  }

  const { data } = await supabase
    .from('prospects')
    .select('id, snapss_id, nom_entreprise, nom_contact, statut')
    .eq('id', leadId)
    .maybeSingle();
  if (!data) return { toLLM: `${ECHEC}lead_id inconnu. Appelle chercher_lead d'abord et utilise son champ id.`, terminal: false };

  const session = await getSession(from);
  session.state = 'agent_confirm_crm';
  session.agent_pending_crm = {
    prospect_id: data.id,
    snapss_id: data.snapss_id,
    label: data.nom_entreprise || data.nom_contact || '?',
    statut_actuel: data.statut,
    statut: a.statut || null,
    note: a.note ? sanitizeForPrompt(a.note, 500) : null,
    rdv_datetime: rdvDt,
    at: Date.now(),
  };
  await saveSession(from, session);
  const quoi = [
    a.statut ? `statut ${data.statut || '?'} → ${a.statut}` : null,
    rdvDt ? `RDV ${fmtRdvJourHeure(rdvDt) || rdvDt}` : null,
    a.note ? `note « ${session.agent_pending_crm.note} »` : null,
  ].filter(Boolean).join(' + ');
  await sendTextMessage(from, `✍️ Tu confirmes pour ${session.agent_pending_crm.label} : ${quoi} ? (oui / non)`).catch(() => {});
  return { toLLM: null, terminal: true };
}

/**
 * Exécute une proposition CRM CONFIRMÉE par le closer (appelé par agent.js sur « oui » déterministe).
 * Statut via crm-sync.writeStatut (miroir local + garde WRITE_MODE) ; note via postLeadNote sous la
 * même garde. @returns {Promise<string>} ligne de compte-rendu pour le closer.
 */
async function executerEcritureCrm(pending, closer) {
  const bits = [];
  if (pending.statut) {
    const { writeStatut } = require('./crm-sync');
    // rdv_datetime validé à la proposition : écrit en local (prospects.rdv_datetime, pour le
    // trieur) ET poussé au CRM (rdvAt) par writeStatut si le statut est RDV_PRIS (tâche 5).
    const r = await writeStatut(pending.prospect_id, pending.statut, closer, pending.rdv_datetime || null);
    try {
      const patch = { statut: pending.statut, dernier_appel_at: new Date().toISOString() };
      if (pending.rdv_datetime && pending.statut === 'RDV_PRIS') patch.rdv_datetime = pending.rdv_datetime;
      require('./trieur').patchCacheLead(closer, pending.prospect_id, patch);
    } catch { /* cache froid */ }
    const rdvBit = pending.rdv_datetime && pending.statut === 'RDV_PRIS' ? ` (RDV ${fmtRdvJourHeure(pending.rdv_datetime) || pending.rdv_datetime})` : '';
    bits.push(r.simulated ? `statut → ${pending.statut}${rdvBit} (simulation)` : (r.ok ? `statut → ${pending.statut}${rdvBit}` : `statut KO (${r.skippedReason || 'erreur CRM'})`));
  }
  if (pending.note) {
    const mode = (process.env.SNAPSS_CRM_WRITE_MODE || 'off').toLowerCase();
    const allow = (process.env.SNAPSS_CRM_WRITE_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
    const canWrite = mode === 'on' || (mode === 'allowlist' && allow.includes(String(pending.snapss_id)));
    if (!canWrite) bits.push('note (simulation)');
    else {
      const { postLeadNote } = require('./client');
      const r = await postLeadNote(pending.snapss_id, pending.note, closer.apiKey);
      bits.push(r.ok ? 'note ajoutée' : 'note KO');
    }
  }
  return `${pending.label} : ${bits.join(', ')}.`;
}

/** Chemin CR générique (identique à calls-handler) : pipeline → matching → confirmation. */
async function executerCrGenerique(ctx) {
  const { from, closer, crAudio } = ctx;
  const { processCall } = require('../calls/pipeline');
  const { matchProspect, summaryLine } = require('./matching');
  const session = await getSession(from);
  session.state = 'idle';
  delete session.pending_call;

  let result;
  try {
    result = await processCall(crAudio.buffer, crAudio.msgId, crAudio.mimeType, crAudio.pretranscribed);
  } catch (err) {
    console.error('[agent-tools] pipeline CR failed:', err.message);
    await saveSession(from, session);
    await sendTextMessage(from, err.error_step === 'transcription' ? 'Transcription impossible, reenvoie l\'audio.' : "Erreur pendant l'analyse. Reessaie.").catch(() => {});
    return { toLLM: null, terminal: true };
  }
  if (!result.analysis) {
    await saveSession(from, session);
    await sendTextMessage(from, result.feedback).catch(() => {});
    return { toLLM: null, terminal: true };
  }
  try {
    const match = await matchProspect(result.analysis, closer);
    const summary = summaryLine(result.analysis);
    session.state = 'attente_confirmation_lead';
    session.pending_call = {
      call_id: result.callId,
      candidates: match.matches.map((p) => ({ id: p.id, nom_entreprise: p.nom_entreprise, nom_contact: p.nom_contact })),
      summary,
      created_at: Date.now(),
    };
    await saveSession(from, session);
    // 2-3 candidats → boutons de désambiguïsation (clic = choix du numéro), sinon texte.
    const { sendConfirmationLead } = require('./disambiguation');
    await sendConfirmationLead(from, match, summary, session.pending_call.created_at);
  } catch (err) {
    console.error('[agent-tools] matching failed:', err.message);
    await saveSession(from, session);
    await sendTextMessage(from, result.feedback).catch(() => {});
  }
  return { toLLM: null, terminal: true };
}

module.exports = {
  TOOLS_SPEC, executeTool, executerEcritureCrm, chercherLeadData, resolveLeadSouple, CRM_CONFIRM_TTL_MS,
  // exposés pour la reprise après désambiguïsation (disambiguation.js)
  loadFicheComplete, formatFiche, proposerEcritureCrm,
  // mes_ventes : helper pur exposé pour les tests + accès direct
  buildVentesReport, mesVentesData,
};

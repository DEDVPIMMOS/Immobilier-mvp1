/**
 * commands.js — Commandes vocales/textuelles avancées WhatsApp
 * Détecte l'intention et exécute : programmer visite, enregistrer offre, marquer perdu, etc.
 */

const { sendTextMessage } = require('./client');
const { supabase } = require('../../shared/supabase');
const { groqFetch, sanitizeForPrompt } = require('../../shared/helpers');
const errorLog = require('../../shared/error-logger');
const { getAgentByPhone } = require('../../shared/agentContext');

const COMMANDS = [
  { pattern: /programme|planifie|pr[eé]vois|cale|organise/i, second: /visite|contre.visite|rdv|rendez.vous/i, type: 'schedule_visit' },
  { pattern: /envoie|transf[eè]re|partage|transmets/i, second: /cr|compte.rendu|rapport/i, type: 'send_cr' },
  { pattern: /offre|proposition|n[eé]go/i, second: /\d[\d\s.]*[€e]/i, type: 'register_offer' },
  { pattern: /perdu|abandonn|plus\s+int[eé]ress[eé]|retire|annul/i, type: 'mark_lost' },
  { pattern: /rappel|relance dans|recontacter dans|relance\s+\w+\s+dans/i, type: 'schedule_followup' },
];

/**
 * Détecte si le texte est une commande. Retourne le type ou null.
 */
function detectCommand(text) {
  for (const cmd of COMMANDS) {
    if (cmd.pattern.test(text) && (!cmd.second || cmd.second.test(text))) return cmd.type;
  }
  return null;
}

/**
 * Extraction Groq 8b rapide si regex insuffisant
 */
async function extractParams(text, fields) {
  if (!process.env.GROQ_API_KEY) return {};
  try {
    const res = await groqFetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'llama-3.1-8b-instant',
        messages: [
          { role: 'system', content: `Extrais les informations suivantes du message. Retourne UNIQUEMENT un JSON avec ces champs : ${fields.join(', ')}. Si un champ est absent, mets null.` },
          { role: 'user', content: sanitizeForPrompt(text, 500) }
        ],
        temperature: 0, max_tokens: 200, response_format: { type: 'json_object' },
      }),
    }, 5000);
    if (!res.ok) return {};
    const data = await res.json();
    const raw = data.choices?.[0]?.message?.content || '{}';
    return JSON.parse(raw);
  } catch { return {}; }
}

// --- Recherche acquéreur par nom ---
async function findAcquereur(nom) {
  if (!supabase || !nom) return null;
  const normalized = nom.trim().toLowerCase().replace(/\s+/g, ' ');
  const { data } = await supabase.from('acquereurs').select('id, nom, telephone')
    .ilike('nom', `%${normalized}%`).limit(1);
  return data?.[0] || null;
}

// --- Recherche bien par adresse ---
async function findBien(adresse) {
  if (!supabase || !adresse) return null;
  const normalized = adresse.trim().toLowerCase().replace(/\s+/g, ' ');
  const { data } = await supabase.from('biens').select('id, adresse, prix')
    .ilike('adresse', `%${normalized}%`).limit(1);
  return data?.[0] || null;
}

// --- Parse date naturelle ---
function parseDate(text) {
  const now = new Date();
  const jPlus = text.match(/(?:dans|j\+)\s*(\d+)\s*(?:jour|j)?/i);
  if (jPlus) return new Date(now.getTime() + parseInt(jPlus[1]) * 86400000);
  const semaine = text.match(/semaine prochaine/i);
  if (semaine) return new Date(now.getTime() + 7 * 86400000);
  const demain = text.match(/demain/i);
  if (demain) return new Date(now.getTime() + 86400000);
  const jourMatch = text.match(/\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i);
  if (jourMatch) {
    const jours = { lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6, dimanche: 0 };
    const target = jours[jourMatch[1].toLowerCase()];
    let diff = target - now.getDay();
    if (diff <= 0) diff += 7;
    return new Date(now.getTime() + diff * 86400000);
  }
  return null;
}

function parseHeure(text) {
  const m = text.match(/(\d{1,2})\s*[hH:]\s*(\d{0,2})/);
  if (m) return { h: parseInt(m[1]), m: parseInt(m[2] || '0') };
  return null;
}

// ============================================================
// HANDLERS
// ============================================================

async function handleScheduleVisit(from, text) {
  const params = await extractParams(text, ['nom_acquereur', 'adresse_bien', 'date', 'heure']);
  const acq = await findAcquereur(params.nom_acquereur);
  const bien = params.adresse_bien ? await findBien(params.adresse_bien) : null;

  const date = parseDate(text);
  const heure = parseHeure(text);
  if (date && heure) { date.setHours(heure.h, heure.m, 0, 0); }

  if (!acq) {
    await sendTextMessage(from, "Je n'ai pas trouvé l'acquéreur. Précise le nom exact.").catch(() => {});
    return;
  }

  // Créer action
  if (supabase) {
    const actionRow = {
      acquereur_id: acq.id, bien_id: bien?.id || null,
      type_action: text.match(/contre.visite/i) ? 'contre_visite' : 'visite',
      statut: 'en_attente',
      date_prevue: date ? date.toISOString() : new Date(Date.now() + 7 * 86400000).toISOString(),
      argumentaire: sanitizeForPrompt(text, 200),
    };
    const { error: errIns1 } = await supabase.from('actions_suivi').insert(actionRow);
    if (errIns1) console.error('[COMMANDS] ✗ insert action visite:', errIns1.message);

    // Timeline event
    if (bien) {
      const { data: dossier } = await supabase.from('dossiers_ab').select('id')
        .eq('acquereur_id', acq.id).eq('bien_id', bien.id).maybeSingle();
      if (dossier) {
        const { error: tlErr } = await supabase.from('timeline_events').insert({
          dossier_ab_id: dossier.id, acquereur_id: acq.id, bien_id: bien.id,
          type: 'visite_programmee', type_event: 'visite_programmee', date_event: date?.toISOString() || new Date().toISOString(),
          note: `Visite programmée : ${acq.nom}${bien ? ' au ' + bien.adresse : ''}`, source: 'commande_vocale',
        });
        if (tlErr) console.error('[WA-CMD] ✗ Timeline visite_programmee fail:', tlErr.message);
      }
    }

    // Google Calendar (calendrier individuel agent)
    const agent = await getAgentByPhone(from);
    try { await createCalendarEvent(`Visite ${acq.nom}${bien ? ' - ' + bien.adresse : ''}`, date || new Date(Date.now() + 7 * 86400000), 60, agent.google_calendar_id); } catch (_) {}
  }

  const dateStr = date ? date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) + (heure ? ` à ${heure.h}h${heure.m ? String(heure.m).padStart(2, '0') : ''}` : '') : 'date à confirmer';
  await sendTextMessage(from, `✅ Visite programmée : ${acq.nom}${bien ? ' au ' + bien.adresse : ''}, ${dateStr}.`).catch(() => {});
}

async function handleSendCr(from, text) {
  const params = await extractParams(text, ['nom_acquereur', 'adresse_bien']);
  const acq = params.nom_acquereur ? await findAcquereur(params.nom_acquereur) : null;
  const bien = params.adresse_bien ? await findBien(params.adresse_bien) : null;

  let job = null;
  if (supabase && (acq || bien)) {
    let q = supabase.from('jobs').select('output_vendor, input_meta_json, bien_id').order('created_at', { ascending: false }).limit(1);
    if (acq) q = q.eq('acquereur_id', acq.id);
    else if (bien) q = q.eq('bien_id', bien.id);
    const { data } = await q.maybeSingle();
    job = data;
  }

  if (!job?.output_vendor) {
    await sendTextMessage(from, "Je n'ai pas trouvé de CR pour cet acquéreur/bien.").catch(() => {});
    return;
  }

  const telProprio = job.input_meta_json?.tel_proprietaire || job.input_meta_json?.telephone_proprietaire;
  const cr = job.output_vendor;
  await sendTextMessage(from, `📋 *Dernier CR vendeur :*\n\n${cr.slice(0, 3500)}`).catch(() => {});

  if (telProprio) {
    const link = `https://wa.me/${telProprio.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(cr.slice(0, 1000))}`;
    await sendTextMessage(from, `📩 Envoyer au proprio :\n${link}`).catch(() => {});
  }
}

async function handleRegisterOffer(from, text) {
  const montantMatch = text.match(/([\d\s.]+)\s*[€e]/i);
  const montant = montantMatch ? parseInt(montantMatch[1].replace(/[\s.]/g, '')) : null;
  if (!montant) {
    await sendTextMessage(from, "Je n'ai pas compris le montant. Ex: 'offre à 650 000€'").catch(() => {});
    return;
  }

  const params = await extractParams(text, ['nom_acquereur', 'adresse_bien']);
  const acq = await findAcquereur(params.nom_acquereur);
  if (!acq) {
    await sendTextMessage(from, "Acquéreur non trouvé. Précise le nom.").catch(() => {});
    return;
  }

  const bien = params.adresse_bien ? await findBien(params.adresse_bien) : null;

  if (supabase) {
    // Mettre à jour dossier_ab + nego
    let dossierAbId = null;
    if (bien) {
      const { data: dossier } = await supabase.from('dossiers_ab')
        .select('id, nego_offres')
        .eq('acquereur_id', acq.id).eq('bien_id', bien.id).maybeSingle();
      dossierAbId = dossier?.id || null;
      if (dossier) {
        const offres = Array.isArray(dossier.nego_offres) ? dossier.nego_offres : [];
        offres.push({ type: 'acquereur', montant, date: new Date().toISOString(), note: '' });
        const { error: errUpd1 } = await supabase.from('dossiers_ab').update({
          statut: 'offre',
          intention_score: 8,
          nego_offres: offres,
          nego_statut: 'offre',
          nego_ecart: null,
        }).eq('id', dossier.id);
        if (errUpd1) console.error('[COMMANDS] ✗ update dossier_ab offre:', errUpd1.message);
      }
    }
    const { error: errUpd2 } = await supabase.from('acquereurs').update({ intention_score: 8, statut_suivi: 'offre' }).eq('id', acq.id);
    if (errUpd2) console.error('[COMMANDS] ✗ update acquereur offre:', errUpd2.message);

    // Timeline
    const { error: tlErr2 } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossierAbId, acquereur_id: acq.id, bien_id: bien?.id || null,
      type: 'offre', type_event: 'offre', date_event: new Date().toISOString(),
      note: `Offre de ${montant.toLocaleString()}€`, source: 'commande_vocale',
    });
    if (tlErr2) console.error('[WA-CMD] ✗ Timeline offre fail:', tlErr2.message);
  }

  await sendTextMessage(from, `✅ Offre de ${montant.toLocaleString()}€ enregistrée pour ${acq.nom}${bien ? ' sur ' + bien.adresse : ''}. Score → 8/10.`).catch(() => {});
}

async function handleMarkLost(from, text) {
  const params = await extractParams(text, ['nom_acquereur', 'adresse_bien']);
  const acq = await findAcquereur(params.nom_acquereur);
  if (!acq) {
    await sendTextMessage(from, "Acquéreur non trouvé. Précise le nom.").catch(() => {});
    return;
  }

  if (supabase) {
    const bien = params.adresse_bien ? await findBien(params.adresse_bien) : null;

    // 1. Marquer acquéreur comme perdu
    const { error: acqErr } = await supabase.from('acquereurs').update({ intention_score: 1, statut_suivi: 'perdu' }).eq('id', acq.id);
    if (acqErr) console.error('[COMMANDS] ✗ update acquereur perdu:', acqErr.message);

    // 2. Marquer TOUS les dossiers AB de cet acquéreur comme perdus
    let dabQ = supabase.from('dossiers_ab').update({ statut: 'perdu', intention_score: 1 }).eq('acquereur_id', acq.id);
    if (bien) dabQ = dabQ.eq('bien_id', bien.id);
    const { error: dabErr } = await dabQ;
    if (dabErr) console.warn('[COMMANDS] dossiers_ab update error:', dabErr.message);

    // 3. Annuler toutes les actions en attente
    const { error: actErr } = await supabase.from('actions_suivi').update({ statut: 'annulé' })
      .eq('acquereur_id', acq.id).in('statut', ['a_faire', 'en_attente', 'en_cours']);
    if (actErr) console.warn('[COMMANDS] actions update error:', actErr.message);

    // Récupérer le dossier_ab_id pour lier l'event timeline au dossier
    let dossierAbId = null;
    if (bien) {
      const { data: dab } = await supabase.from('dossiers_ab').select('id').eq('acquereur_id', acq.id).eq('bien_id', bien.id).maybeSingle();
      dossierAbId = dab?.id || null;
    }
    const { error: tlErr } = await supabase.from('timeline_events').insert({
      dossier_ab_id: dossierAbId, acquereur_id: acq.id, bien_id: bien?.id || null,
      type: 'perdu', type_event: 'perdu', date_event: new Date().toISOString(),
      note: 'Dossier marqué comme perdu', source: 'commande_vocale',
    });
    if (tlErr) console.error('[WA-CMD] ✗ Timeline event perdu fail:', tlErr.message);
    console.log(`[COMMANDS] mark_lost complet: acquéreur + dossiers_ab + actions pour ${acq.nom}`);
  }

  await sendTextMessage(from, `C'est fait, ${acq.nom} est marqué perdu.`).catch(() => {});
}

async function handleScheduleFollowup(from, text) {
  const params = await extractParams(text, ['nom_acquereur', 'delai_jours']);
  const acq = await findAcquereur(params.nom_acquereur);
  if (!acq) {
    await sendTextMessage(from, "Acquéreur non trouvé. Précise le nom.").catch(() => {});
    return;
  }

  let delai = parseInt(params.delai_jours) || null;
  if (!delai) {
    const m = text.match(/dans\s+(\d+)\s*(?:jour|j)/i);
    delai = m ? parseInt(m[1]) : 7;
  }
  const datePrevue = new Date(Date.now() + delai * 86400000);

  if (supabase) {
    const { error: errIns2 } = await supabase.from('actions_suivi').insert({
      acquereur_id: acq.id, type_action: 'relance', statut: 'en_attente',
      date_prevue: datePrevue.toISOString(), argumentaire: sanitizeForPrompt(text, 200),
    });
    if (errIns2) console.error('[COMMANDS] ✗ insert action relance:', errIns2.message);
  }

  await sendTextMessage(from, `⏰ Relance programmée dans ${delai} jour(s) pour ${acq.nom}.`).catch(() => {});
}

// Google Calendar write
async function createCalendarEvent(title, dateTime, durationMin, agentCalendarId) {
  durationMin = durationMin || 60;
  try {
    const { google } = require('googleapis');
    const clientEmail = process.env.GOOGLE_CLIENT_EMAIL;
    const privateKey = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
    const calendarId = agentCalendarId || process.env.GOOGLE_CALENDAR_ID;
    if (!clientEmail || !privateKey || !calendarId) return;

    const auth = new google.auth.GoogleAuth({
      credentials: { client_email: clientEmail, private_key: privateKey },
      scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    const calendar = google.calendar({ version: 'v3', auth: await auth.getClient() });

    await calendar.events.insert({
      calendarId,
      requestBody: {
        summary: title,
        start: { dateTime: dateTime.toISOString() },
        end: { dateTime: new Date(dateTime.getTime() + durationMin * 60000).toISOString() },
      },
    });
    console.log(`[Commands] ✓ Événement Calendar créé : ${title}`);
  } catch (err) {
    console.warn('[Commands] Calendar event creation failed:', err.message);
  }
}

// --- Routeur principal ---
const HANDLERS = {
  schedule_visit: handleScheduleVisit,
  send_cr: handleSendCr,
  register_offer: handleRegisterOffer,
  mark_lost: handleMarkLost,
  schedule_followup: handleScheduleFollowup,
};

/**
 * Détecte et exécute une commande. Retourne true si commandée traitée, false sinon.
 */
async function detectAndHandleCommand(from, text) {
  const type = detectCommand(text);
  if (!type) return false;

  console.log(`[Commands] Commande détectée : ${type} — "${text.slice(0, 80)}"`);
  const handler = HANDLERS[type];
  if (!handler) return false;

  try {
    await handler(from, text);
  } catch (err) {
    errorLog.log('commands', err);
    await sendTextMessage(from, 'Erreur lors du traitement de la commande.').catch(() => {});
  }
  return true;
}

module.exports = { detectCommand, detectAndHandleCommand };

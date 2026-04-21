/** Résolution agent par numéro WhatsApp */

const { supabase } = require('./supabase');
const errorLog = require('./error-logger');

async function getAgentByPhone(whatsappPhone) {
  const fallback = {
    id: null,
    nom: 'Agent',
    whatsapp_phone: whatsappPhone,
    google_calendar_id: process.env.GOOGLE_CALENDAR_ID,
  };

  if (!supabase || !whatsappPhone) return fallback;

  try {
    const { data, error } = await supabase
      .from('agents')
      .select('id, nom, whatsapp_phone, google_calendar_id')
      .eq('whatsapp_phone', whatsappPhone)
      .maybeSingle();

    if (error) { errorLog('agent_context', { phone: whatsappPhone, error: error.message }); return fallback; }
    if (!data) return fallback;

    return {
      id: data.id,
      nom: data.nom || 'Agent',
      whatsapp_phone: data.whatsapp_phone,
      google_calendar_id: data.google_calendar_id || process.env.GOOGLE_CALENDAR_ID,
    };
  } catch (err) {
    errorLog('agent_context', { phone: whatsappPhone, error: err.message });
    return fallback;
  }
}

module.exports = { getAgentByPhone };

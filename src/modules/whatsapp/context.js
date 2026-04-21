const { supabase } = require('../../shared/supabase');

const contextCache = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000;

async function loadAgentContext(phoneNumber) {
  const cleanPhone = phoneNumber.replace(/[+\s]/g, '');
  try {
    const { data } = await supabase
      .from('agents')
      .select('nom, agence_nom, style_redaction, signature_email')
      .ilike('telephone', `%${cleanPhone}%`)
      .limit(1);

    if (!data || data.length === 0) return null;

    const context = {
      nom: data[0].nom || 'Agent',
      agence_nom: data[0].agence_nom || 'Agence immobilière',
      style_redaction: data[0].style_redaction || 'direct et efficace',
      signature_email: data[0].signature_email || '',
    };

    contextCache.set(phoneNumber, { data: context, timestamp: Date.now() });
    return context;
  } catch (err) {
    console.error('[WA-Context] erreur:', err.message);
    return null;
  }
}

async function getAgentContext(phoneNumber) {
  const cached = contextCache.get(phoneNumber);
  if (cached && (Date.now() - cached.timestamp) < CACHE_TTL_MS) return cached.data;

  const fresh = await loadAgentContext(phoneNumber);
  if (fresh) return fresh;

  const generic = {
    nom: 'Agent',
    agence_nom: 'Agence immobilière',
    style_redaction: 'direct et efficace',
    signature_email: '',
  };
  contextCache.set(phoneNumber, { data: generic, timestamp: Date.now() });
  return generic;
}

async function refreshContext(phoneNumber) {
  contextCache.delete(phoneNumber);
  return await loadAgentContext(phoneNumber);
}

setInterval(() => {
  const now = Date.now();
  for (const [phone, entry] of contextCache.entries()) {
    if (now - entry.timestamp >= CACHE_TTL_MS) contextCache.delete(phone);
  }
}, 60 * 60 * 1000);

module.exports = { loadAgentContext, getAgentContext, refreshContext };

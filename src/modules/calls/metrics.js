/**
 * calls/metrics.js — Metriques deterministes depuis timestamps Deepgram
 * Zero appel LLM — chiffres purs depuis donnees brutes.
 */

const SEUIL_SILENCE = 2.0;
const SEUIL_INTERRUPTION = 0.3;

/**
 * Calcule les metriques deterministes d'un appel.
 * @param {Array} utterances - Utterances Deepgram [{speaker, start, end, transcript}]
 * @param {Array} words - Words Deepgram [{word, start, end, speaker}]
 * @param {number|null} commercial_speaker_label - 0 ou 1
 * @param {boolean} diarisation_fiable
 * @returns {Object} Metriques
 */
function computeMetrics(utterances, words, commercial_speaker_label, diarisation_fiable) {
  const nullMetrics = {
    duree_totale_sec: null,
    ratio_parole_commercial: null,
    debit_commercial_mpm: null,
    nb_silences: null,
    duree_silence_totale_sec: null,
    duree_silence_max_sec: null,
    nb_interruptions_commercial: null,
    nb_questions_commercial: null,
    diarisation_fiable: diarisation_fiable != null ? diarisation_fiable : false,
  };

  if (!words || words.length === 0) return nullMetrics;

  const utts = (utterances || []).filter(u => u.start != null && u.end != null);
  const comLabel = commercial_speaker_label;
  const prosLabel = comLabel === 0 ? 1 : 0;

  // 1. duree_totale_sec
  let duree_totale_sec = null;
  try {
    const firstWord = words[0];
    const lastWord = words[words.length - 1];
    duree_totale_sec = Math.round(lastWord.end - firstWord.start);
  } catch (_) {}

  // 2. duree_parole par speaker
  let dureeCommercial = 0;
  let dureeProspect = 0;
  let motsCommercial = 0;
  for (const u of utts) {
    const dur = u.end - u.start;
    if (u.speaker === comLabel) dureeCommercial += dur;
    else if (u.speaker === prosLabel) dureeProspect += dur;
  }

  // Compter mots du commercial
  for (const w of words) {
    if (w.speaker === comLabel) motsCommercial++;
  }

  // 3. ratio_parole_commercial
  let ratio_parole_commercial = null;
  if (diarisation_fiable && comLabel != null) {
    const total = dureeCommercial + dureeProspect;
    if (total > 0) {
      ratio_parole_commercial = Math.round((dureeCommercial / total) * 100);
    }
  }

  // 4. debit_commercial_mpm
  let debit_commercial_mpm = null;
  try {
    if (dureeCommercial > 0 && comLabel != null) {
      debit_commercial_mpm = Math.round(motsCommercial / (dureeCommercial / 60));
    }
  } catch (_) {}

  // 5. Silences
  let nb_silences = null;
  let duree_silence_totale_sec = null;
  let duree_silence_max_sec = null;
  try {
    const sorted = [...utts].sort((a, b) => a.start - b.start);
    let silCount = 0;
    let silTotal = 0;
    let silMax = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const gap = sorted[i + 1].start - sorted[i].end;
      if (gap > SEUIL_SILENCE) {
        silCount++;
        silTotal += gap;
      }
      if (gap > silMax) silMax = gap;
    }
    nb_silences = silCount;
    duree_silence_totale_sec = Math.round(silTotal * 10) / 10;
    duree_silence_max_sec = Math.round(silMax * 10) / 10;
  } catch (_) {}

  // 6. nb_interruptions_commercial
  let nb_interruptions_commercial = null;
  if (diarisation_fiable && comLabel != null) {
    try {
      const sorted = [...utts].sort((a, b) => a.start - b.start);
      let count = 0;
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        if (prev.speaker === prosLabel && curr.speaker === comLabel) {
          const overlap = curr.start - prev.end;
          if (overlap < SEUIL_INTERRUPTION) count++;
        }
      }
      nb_interruptions_commercial = count;
    } catch (_) {}
  }

  // 7. nb_questions_commercial
  let nb_questions_commercial = null;
  try {
    let count = 0;
    for (const u of utts) {
      if (u.speaker === comLabel) {
        const text = u.transcript || u.text || '';
        const matches = text.match(/\?/g);
        if (matches) count += matches.length;
      }
    }
    nb_questions_commercial = count;
  } catch (_) {}

  return {
    duree_totale_sec,
    ratio_parole_commercial,
    debit_commercial_mpm,
    nb_silences,
    duree_silence_totale_sec,
    duree_silence_max_sec,
    nb_interruptions_commercial,
    nb_questions_commercial,
    diarisation_fiable: diarisation_fiable != null ? diarisation_fiable : false,
  };
}

module.exports = { computeMetrics };

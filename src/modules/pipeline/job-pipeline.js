/**
 * services/job-pipeline.js
 * Pipeline de traitement des jobs (conversion audio → transcription → génération CR)
 * 
 * Note : Ce fichier contient les références vers les fonctions principales du pipeline.
 * Les fonctions complètes (runTranscriptionPipeline, convertToWav, etc.) restent dans
 * server.js pour l'instant. Migration complète à faire en Phase 2.2.
 */

/**
 * Lance le pipeline complet de transcription + génération
 * @param {string} jobId - ID du job
 * @param {string} wavPath - Chemin WAV local
 * @param {string} wavFileUrl - URL publique WAV
 * @param {number} duration_sec - Durée audio
 * @param {string|null} originalPathForTranscription - Chemin fichier original
 * @returns {Promise<void>}
 * 
 * TODO Phase 2.2 : extraire runTranscriptionPipeline depuis server.js
 */
async function runTranscriptionPipeline(jobId, wavPath, wavFileUrl, duration_sec, originalPathForTranscription = null) {
  // Placeholder — fonction complète reste dans server.js
  throw new Error('runTranscriptionPipeline: migration en cours, utiliser version server.js');
}

/**
 * Convertit audio en WAV mono 16kHz via ffmpeg
 * @param {string} inputPath - Chemin fichier source
 * @param {string} outputPath - Chemin WAV destination
 * @param {string} jobId - ID du job
 * @param {string} originalPathForTranscription - Chemin original pour transcription
 * 
 * TODO Phase 2.2 : extraire convertToWav depuis server.js
 */
function convertToWav(inputPath, outputPath, jobId, originalPathForTranscription) {
  // Placeholder — fonction complète reste dans server.js
  throw new Error('convertToWav: migration en cours, utiliser version server.js');
}

module.exports = {
  runTranscriptionPipeline,
  convertToWav,
};

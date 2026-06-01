# Pipeline — Transcription Deepgram

## Role
Transcription audio -> texte structure avec timestamps et diarisation.
Utilise principalement par calls/pipeline.js.

## Configuration Deepgram obligatoire

model: nova-2
language: fr
diarize: true
punctuate: true
utterances: true
(ne jamais desactiver diarize ni utterances — les metriques en dependent)

## Format de sortie attendu

utterances: [{
  speaker: 0 ou 1,
  text: "...",
  start: float,
  end: float
}]
words: [{
  word: "...",
  start: float,
  end: float,
  speaker: 0 ou 1
}]

## Regles

- MAX_TOKENS Groq >= 8000
- Si Deepgram echoue -> retry 1x puis FAILED
- Audio > 25MB -> rejet propre avant envoi
- Diarisation 1 seul locuteur -> flag diarisation_fiable: false, pipeline continue quand meme

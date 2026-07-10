/**
 * tests/dialer-phone.test.js
 * Fonctions pures du dialer : normalisation E.164 + présence locale FR/UK.
 * Aucun appel réseau — twilio.js n'instancie son client que dans initiateCall.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import dialer from '../src/modules/dialer/twilio.js';
import prompts from '../src/modules/dialer/prompts.js';

const FR = '+33900000001';
const UK = '+44900000001';

beforeAll(() => {
  process.env.TWILIO_NUMBER_FR = FR;
  process.env.TWILIO_NUMBER_UK = UK;
});

describe('normalizePhoneNumber', () => {
  it('convertit le format national FR en E.164', () => {
    expect(dialer.normalizePhoneNumber('0612345678')).toBe('+33612345678');
    expect(dialer.normalizePhoneNumber('0787126760')).toBe('+33787126760'); // format réel table prospects
  });

  it('nettoie espaces, points, tirets et parenthèses', () => {
    expect(dialer.normalizePhoneNumber('06 12 34 56 78')).toBe('+33612345678');
    expect(dialer.normalizePhoneNumber('+33 6-12.34(56)78')).toBe('+33612345678');
  });

  it('convertit le préfixe international 00', () => {
    expect(dialer.normalizePhoneNumber('0033612345678')).toBe('+33612345678');
  });

  it('laisse les E.164 valides inchangés', () => {
    expect(dialer.normalizePhoneNumber('+33602072334')).toBe('+33602072334');
    expect(dialer.normalizePhoneNumber('+447911123456')).toBe('+447911123456');
  });

  it('rejette les numéros invalides', () => {
    expect(dialer.normalizePhoneNumber('abc')).toBeNull();
    expect(dialer.normalizePhoneNumber('')).toBeNull();
    expect(dialer.normalizePhoneNumber(null)).toBeNull();
    expect(dialer.normalizePhoneNumber('+1234567')).toBeNull(); // trop court
  });
});

describe('pickCallerId — présence locale', () => {
  it('numéro FR pour appeler la France', () => {
    expect(dialer.pickCallerId('+33612345678')).toBe(FR);
  });

  it('numéro UK pour appeler le Royaume-Uni', () => {
    expect(dialer.pickCallerId('+447911123456')).toBe(UK);
  });

  it('refuse les autres indicatifs (pas de présence locale)', () => {
    expect(dialer.pickCallerId('+15551234567')).toBeNull();
    expect(dialer.pickCallerId(null)).toBeNull();
  });
});

describe('prompts — mapping statuts appel → pipeline SNAPSS', () => {
  it('mappe les statuts fermés vers le pipeline', () => {
    expect(prompts.STATUT_TO_PIPELINE.vente_conclue).toBe('GAGNE');
    expect(prompts.STATUT_TO_PIPELINE.interesse_a_relancer).toBe('INTERESSE');
    expect(prompts.STATUT_TO_PIPELINE.pas_interesse).toBe('PAS_INTERESSE');
    expect(prompts.STATUT_TO_PIPELINE.rappel_demande).toBe('APPELER');
  });

  it('injoignable ne touche pas au statut pipeline', () => {
    expect(prompts.STATUT_TO_PIPELINE.injoignable).toBeNull();
  });

  it('le prompt embarque la transcription et exige du JSON strict', () => {
    const p = prompts.buildCallSummaryPrompt('Speaker 0 : Bonjour');
    expect(p).toContain('Speaker 0 : Bonjour');
    expect(p).toContain('JSON strict');
    expect(p).toContain('date_rappel_suggeree');
  });
});

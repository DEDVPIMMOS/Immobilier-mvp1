/**
 * tests/trieur.test.js — Trieur de priorité : fenêtre d'appel (exclusion) + rang NO_SHOW.
 *
 * Couvre les décisions d'Arthur (13/07) :
 *   1. Les leads HORS-fenêtre sont EXCLUS de la file (plus seulement rétrogradés).
 *      A_CLOSER et métiers "journée" restent (dansFenetre renvoie true pour eux).
 *   2. NO_SHOW se classe juste après NOUVEAU, DEVANT APPELER et les NRP — sans bypasser la fenêtre.
 *
 * PUR : on teste trierFile() en mémoire, aucun réseau, aucun accès Supabase.
 */

import { describe, it, expect, afterAll } from 'vitest';
import trieur from '../src/modules/snapss/trieur.js';

const { trierFile, STATUT_RANK, dansFenetre } = trieur;

// Heures de Paris en juillet (CEST = UTC+2). 12:00 Paris = 10:00 UTC ; 10:30 Paris = 08:30 UTC.
const NOON = new Date('2026-07-13T10:00:00Z');    // 12:00 — resto HORS fenêtre (10h-11h15 · 14h-18h)
const MORNING = new Date('2026-07-13T08:30:00Z'); // 10:30 — resto DANS fenêtre

// Fabrique un lead minimal (created_at par défaut pour un tri stable).
function lead(over) {
  return { id: over.id || (over.statut + '_' + (over.metier || 'x')), created_at: '2026-07-01T09:00:00Z', ...over };
}
const ids = (file) => file.map((l) => l.id);

afterAll(() => trieur.stopSync()); // coupe tout timer éventuel

describe('Point 1 — exclusion des hors-fenêtre', () => {
  it('restaurant à 12:00 → ABSENT de la file (hors fenêtre)', () => {
    const file = trierFile([lead({ id: 'resto', statut: 'APPELER', metier: 'restaurant' })], NOON);
    expect(ids(file)).not.toContain('resto');
    expect(file).toHaveLength(0);
  });

  it('restaurant à 10:30 → PRÉSENT dans la file (dans sa fenêtre)', () => {
    const file = trierFile([lead({ id: 'resto', statut: 'APPELER', metier: 'restaurant' })], MORNING);
    expect(ids(file)).toContain('resto');
  });

  it('A_CLOSER (sans rdv) → PRÉSENT peu importe l\'heure', () => {
    const l = lead({ id: 'closer', statut: 'A_CLOSER', metier: 'restaurant' });
    expect(ids(trierFile([l], NOON))).toContain('closer');     // 12:00
    expect(ids(trierFile([l], MORNING))).toContain('closer');  // 10:30
  });

  it('métier "journée" (tatoueur/coach/autre/null) → PRÉSENT peu importe l\'heure', () => {
    for (const metier of ['tatoueur', 'coach', 'autre', null]) {
      const l = lead({ id: 'j', statut: 'APPELER', metier });
      expect(ids(trierFile([l], NOON)), `${metier} @12:00`).toContain('j');
      expect(ids(trierFile([l], MORNING)), `${metier} @10:30`).toContain('j');
    }
  });

  it('tous les statuts de base hors-fenêtre (sauf A_CLOSER) sont exclus à 12:00', () => {
    const leads = ['NOUVEAU', 'NO_SHOW', 'NRP_1', 'NRP_2', 'NRP_3', 'APPELER']
      .map((statut) => lead({ id: statut, statut, metier: 'restaurant' }));
    const file = trierFile(leads, NOON);
    expect(file).toHaveLength(0);
  });
});

describe('Point 2 — rang de NO_SHOW', () => {
  it('rang statut : NO_SHOW juste après NOUVEAU, devant APPELER et tous les NRP', () => {
    expect(STATUT_RANK.NO_SHOW).toBeGreaterThan(STATUT_RANK.NOUVEAU);
    expect(STATUT_RANK.NO_SHOW).toBeLessThan(STATUT_RANK.APPELER);
    expect(STATUT_RANK.NO_SHOW).toBeLessThan(STATUT_RANK.NRP_1);
    expect(STATUT_RANK.NO_SHOW).toBeLessThan(STATUT_RANK.NRP_2);
    expect(STATUT_RANK.NO_SHOW).toBeLessThan(STATUT_RANK.NRP_3);
    // "juste après" NOUVEAU = aucun autre statut entre les deux rangs
    expect(STATUT_RANK.NO_SHOW).toBe(STATUT_RANK.NOUVEAU + 1);
  });

  it('dans la fenêtre (10:30) : NOUVEAU < NO_SHOW < NRP_1 et NO_SHOW < APPELER (même métier resto)', () => {
    const leads = [
      lead({ id: 'appeler', statut: 'APPELER', metier: 'restaurant' }),
      lead({ id: 'nrp1', statut: 'NRP_1', metier: 'restaurant' }),
      lead({ id: 'noshow', statut: 'NO_SHOW', metier: 'restaurant' }),
      lead({ id: 'nouveau', statut: 'NOUVEAU', metier: 'restaurant' }),
    ];
    const order = ids(trierFile(leads, MORNING));
    expect(order.indexOf('nouveau')).toBeLessThan(order.indexOf('noshow'));
    expect(order.indexOf('noshow')).toBeLessThan(order.indexOf('nrp1'));
    expect(order.indexOf('noshow')).toBeLessThan(order.indexOf('appeler'));
    expect(order).toEqual(['nouveau', 'noshow', 'nrp1', 'appeler']);
  });

  it('hors fenêtre (12:00) : NO_SHOW resto ABSENT comme les autres (ne bypasse pas la fenêtre)', () => {
    const leads = [
      lead({ id: 'noshow', statut: 'NO_SHOW', metier: 'restaurant' }),
      lead({ id: 'closer', statut: 'A_CLOSER', metier: 'restaurant' }),
    ];
    const file = trierFile(leads, NOON);
    expect(ids(file)).not.toContain('noshow'); // exclu
    expect(ids(file)).toContain('closer');     // A_CLOSER reste
  });

  it('NO_SHOW suit sa fenêtre : présent à 10:30, absent à 12:00', () => {
    const l = lead({ id: 'noshow', statut: 'NO_SHOW', metier: 'restaurant' });
    expect(ids(trierFile([l], MORNING))).toContain('noshow');
    expect(ids(trierFile([l], NOON))).not.toContain('noshow');
  });
});

describe('Cohérence dansFenetre (invariants inchangés)', () => {
  it('A_CLOSER et métier journée = toujours dans la fenêtre', () => {
    const noon = 720;
    expect(dansFenetre({ statut: 'A_CLOSER', metier: 'restaurant' }, noon)).toBe(true);
    expect(dansFenetre({ statut: 'APPELER', metier: 'tatoueur' }, noon)).toBe(true);
    expect(dansFenetre({ statut: 'APPELER', metier: null }, noon)).toBe(true);
  });
  it('restaurant : hors fenêtre à 12:00, dans la fenêtre à 10:30', () => {
    expect(dansFenetre({ statut: 'APPELER', metier: 'restaurant' }, 720)).toBe(false); // 12:00
    expect(dansFenetre({ statut: 'APPELER', metier: 'restaurant' }, 630)).toBe(true);  // 10:30
  });
});

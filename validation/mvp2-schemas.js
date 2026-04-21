const { z } = require('zod');

const STATUTS_VALIDES = ['a_faire', 'fait', 'ignoree'];

const RESULTATS_VALIDES = ['interesse', 'hesite', 'pas_interesse', 'pas_reponse'];

const patchActionSchema = z
  .object({
    statut: z.enum(STATUTS_VALIDES).optional(),
    date_prevue: z.union([z.string(), z.null()]).optional(),
    resultat: z.enum(RESULTATS_VALIDES).optional(),
    note: z.string().max(100).optional(),
  })
  .refine((data) => data.statut !== undefined || data.date_prevue !== undefined, {
    message: 'Au moins statut ou date_prevue requis',
  });

const seedActionSchema = z.object({}).strip(); // Pas de body attendu, champs ignorés

const backfillAcquereurIdsSchema = z.object({}).strip(); // Pas de body attendu, champs ignorés

const addTagSchema = z.object({
  tag_id: z.string().uuid('tag_id doit être un UUID valide'),
});

const TIMELINE_TYPES = ['visite', 'relance', 'reponse', 'contre_visite', 'offre', 'perdu', 'clos'];
const timelineEventSchema = z.object({
  type: z.enum(TIMELINE_TYPES),
  resultat: z.string().max(200).optional(),
  note: z.string().max(100).optional(),
});

const DOSSIER_STATUTS = ['nouveau', 'chaud', 'tiede', 'froid', 'contre_visite', 'offre', 'perdu', 'clos'];
const dossierUpdateSchema = z.object({
  intention_score: z.number().int().min(1).max(10).optional(),
  statut: z.enum(DOSSIER_STATUTS).optional(),
  points_forts: z.array(z.string()).optional(),
  points_faibles: z.array(z.string()).optional(),
  objections: z.array(z.string()).optional(),
}).refine((d) => Object.keys(d).length > 0, { message: 'Au moins un champ requis' });

function validate(schema, data) {
  const result = schema.safeParse(data);
  if (result.success) return { ok: true, data: result.data };
  const issues = result.error.flatten();
  const msg = issues.formErrors?.[0] || issues.fieldErrors?.statut?.[0] || issues.fieldErrors?.date_prevue?.[0] || 'Validation échouée';
  return { ok: false, error: msg };
}

function validateGeneric(schema, data) {
  const result = schema.safeParse(data);
  if (result.success) return { ok: true, data: result.data };
  const issues = result.error.flatten();
  const msg = issues.formErrors?.[0] || Object.values(issues.fieldErrors || {}).flat()[0] || 'Validation échouée';
  return { ok: false, error: msg };
}

module.exports = {
  patchActionSchema,
  RESULTATS_VALIDES,
  seedActionSchema,
  backfillAcquereurIdsSchema,
  addTagSchema,
  timelineEventSchema,
  dossierUpdateSchema,
  validate,
  validateGeneric,
  STATUTS_VALIDES,
  TIMELINE_TYPES,
  DOSSIER_STATUTS,
};

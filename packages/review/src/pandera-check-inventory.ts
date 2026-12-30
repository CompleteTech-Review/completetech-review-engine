import { z } from 'zod';
import { assessDataStewardPanderaChecks } from './datasteward-pandera-checks.js';

const identityFields = {
  datasetId: z.string().trim().min(1).max(256),
  schemaRevision: z.string().trim().min(1).max(256),
  scope: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('dataframe') }),
    z.strictObject({ kind: z.literal('column'), name: z.string().trim().min(1).max(256) }),
  ]),
  checkId: z.string().trim().min(1).max(256),
};
const identitySchema = z.strictObject(identityFields);
const observedIdentitySchema = z.object(identityFields);
const inventoryInputSchema = z.strictObject({
  scope: z.unknown(),
  finding: z.unknown(),
  complete: z.boolean(),
  datasetId: z.string().trim().min(1).max(256),
  schemaRevision: z.string().trim().min(1).max(256),
  expected: z.array(identitySchema).max(1000),
  checks: z.array(z.unknown()).max(1000),
});

type Identity = z.infer<typeof identitySchema>;

const identityKey = (identity: Identity) =>
  JSON.stringify([
    identity.datasetId,
    identity.schemaRevision,
    identity.scope.kind,
    identity.scope.kind === 'column' ? identity.scope.name : null,
    identity.checkId,
  ]);

/** Reconcile trusted expected identities against normalized Pandera observations. */
export function assessDataStewardPanderaInventory(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inventoryInputSchema>;
  try {
    parsed = inventoryInputSchema.parse(input);
  } catch {
    throw new Error('Invalid Pandera check inventory');
  }

  const expected = parsed.expected.map((identity) => identitySchema.parse(identity));
  const expectedKeys = new Set(expected.map(identityKey));
  if (expectedKeys.size !== expected.length)
    throw new Error('Duplicate expected Pandera check identity');

  const observations = parsed.checks.map((check) => {
    if (typeof check !== 'object' || check === null || Array.isArray(check)) {
      throw new Error('Invalid Pandera validation summary');
    }
    const identity = observedIdentitySchema.safeParse(check);
    if (!identity.success) throw new Error('Invalid Pandera validation summary');
    return { check, identity: identity.data };
  });
  const observedByKey = new Map<string, unknown>();
  for (const { check, identity } of observations) {
    const key = identityKey(identity);
    const prior = observedByKey.get(key);
    if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(check)) {
      throw new Error('Conflicting Pandera validation observations');
    }
    observedByKey.set(key, check);
  }

  // Validate every normalized record, including unexpected records, through the existing adapter.
  // The synthetic finding prevents this validation pass from producing attributed evidence.
  assessDataStewardPanderaChecks(
    {
      scope: parsed.scope,
      finding: {
        id: 'inventory-validation-only',
        headSha: (parsed.finding as { headSha?: unknown })?.headSha,
        evidenceLevel: 'model_inferred',
      },
      complete: false,
      datasetId: parsed.datasetId,
      schemaRevision: parsed.schemaRevision,
      checks: observations.map(({ check }) => check),
    },
    reviewScope,
  );

  const observedKeys = new Set(observedByKey.keys());
  const missing = expected.filter((identity) => !observedKeys.has(identityKey(identity)));
  const unexpected = observations
    .filter(({ identity }) => !expectedKeys.has(identityKey(identity)))
    .map(({ identity }) => identity)
    .filter(
      (identity, index, all) =>
        all.findIndex((item) => identityKey(item) === identityKey(identity)) === index,
    );
  const complete = parsed.complete && missing.length === 0 && unexpected.length === 0;
  const matchedChecks = observations
    .filter(({ identity }) => expectedKeys.has(identityKey(identity)))
    .map(({ check }) => check);
  const assessment = assessDataStewardPanderaChecks(
    {
      scope: parsed.scope,
      finding: parsed.finding,
      complete,
      datasetId: parsed.datasetId,
      schemaRevision: parsed.schemaRevision,
      checks: matchedChecks,
    },
    reviewScope,
  );

  return { complete, missing, unexpected, assessment };
}

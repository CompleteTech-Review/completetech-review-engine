import { z } from 'zod';
import { assessModelGuardDeepEvalMetrics } from './modelguard-metric-verdicts.js';

const opaqueVersion = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const resultSchema = z.strictObject({
  datasetVersionId: opaqueVersion,
  caseRevisionId: opaqueVersion,
  caseId: opaqueVersion,
  evaluatorRevision: opaqueVersion,
  metricId: opaqueVersion,
  direction: z.enum(['higher_is_better', 'lower_is_better']),
  threshold: z.number().finite(),
  score: z.number().finite().optional(),
  status: z.enum(['completed', 'error']),
});
const associationSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  datasetVersionId: opaqueVersion,
  caseRevisionId: opaqueVersion,
  caseId: opaqueVersion,
  evaluatorRevision: opaqueVersion,
  metricId: opaqueVersion,
  direction: z.enum(['higher_is_better', 'lower_is_better']),
  threshold: z.number().finite(),
  findingId: opaqueVersion,
  source: z.enum(['test', 'runtime']),
  evidenceRef: opaqueVersion,
});
const inputSchema = z.strictObject({
  scope: z.strictObject({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  finding: z.strictObject({
    id: opaqueVersion,
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  associations: z.array(associationSchema).max(1000),
});

/**
 * Binds normalized metrics to the trusted dataset and case revision roster
 * before delegating verdict assessment. Dataset and case identities are opaque;
 * this adapter does not inspect inputs, execute scoring, or authenticate the roster.
 */
export function assessModelGuardEvaluationDatasetBinding(input: unknown) {
  const parsed = inputSchema.parse(input);
  const results = parsed.results
    .filter((result) =>
      parsed.associations.some(
        (association) =>
          association.datasetVersionId === result.datasetVersionId &&
          association.caseRevisionId === result.caseRevisionId &&
          association.caseId === result.caseId &&
          association.evaluatorRevision === result.evaluatorRevision &&
          association.metricId === result.metricId,
      ),
    )
    .map(
      ({ datasetVersionId: _datasetVersionId, caseRevisionId: _caseRevisionId, ...result }) =>
        result,
    );
  const associations = parsed.associations.map(
    ({ datasetVersionId: _datasetVersionId, caseRevisionId: _caseRevisionId, ...association }) =>
      association,
  );
  return assessModelGuardDeepEvalMetrics({ ...parsed, results, associations });
}

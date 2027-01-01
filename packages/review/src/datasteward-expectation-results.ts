import { z } from 'zod';
import { assessDataStewardCi } from './data-steward-ci.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const boundedMetadataSchema = z
  .record(z.string().min(1).max(64), z.string().max(256))
  .refine((value) => Object.keys(value).length <= 16);
const bindingSchema = z.strictObject({
  findingId: z.string().min(1).max(512).regex(/\S/),
  suiteName: z.string().min(1).max(200),
  suiteRevision: z.string().min(1).max(200),
  expectationType: z.string().min(1).max(200),
  column: z.string().min(1).max(200),
  datasetRef: z.string().min(1).max(300),
});
const resultSchema = z.strictObject({
  expectationType: z.string().min(1).max(200),
  column: z.string().min(1).max(200),
  datasetRef: z.string().min(1).max(300),
  status: z.enum(['passed', 'failed', 'exception']),
  observedCount: z.number().int().nonnegative().safe().optional(),
  unexpectedCount: z.number().int().nonnegative().safe().optional(),
  metadata: boundedMetadataSchema.optional(),
});
const runSchema = scopeSchema.extend({
  runId: z.string().trim().min(1).max(200),
  executed: z.literal(true),
  suiteName: z.string().min(1).max(200),
  suiteRevision: z.string().min(1).max(200),
  datasetRef: z.string().min(1).max(300),
  complete: z.boolean(),
  results: z.array(resultSchema).max(1000),
  metadata: boundedMetadataSchema.optional(),
});
const inputSchema = z.strictObject({
  bindings: z.array(bindingSchema).max(1000),
  finding: z.strictObject({
    id: z.string().min(1).max(512).regex(/\S/),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceLevel: z.literal('model_inferred'),
  }),
  run: runSchema,
});

/**
 * Converts an already trusted, sanitized Great Expectations validation result
 * into the existing DataSteward CI assessment shape. Bindings and run authority
 * must come from the reviewed repository context; this function reads no stores.
 */
export function adaptGreatExpectationsResults(input: unknown, reviewScope: unknown) {
  let parsed: z.infer<typeof inputSchema>;
  let reviewed: z.infer<typeof scopeSchema>;
  try {
    parsed = inputSchema.parse(input);
    reviewed = scopeSchema.parse(reviewScope);
  } catch {
    throw new Error('Invalid Great Expectations validation summary');
  }

  const { bindings, finding, run } = parsed;
  const sameScope = (candidate: z.infer<typeof scopeSchema>) =>
    candidate.installationId === reviewed.installationId &&
    candidate.repositoryId === reviewed.repositoryId &&
    candidate.headSha === reviewed.headSha;
  if (!sameScope(run) || finding.headSha !== reviewed.headSha) {
    throw new Error('Great Expectations validation scope mismatch');
  }

  const bindingMatchesRun = (binding: z.infer<typeof bindingSchema>) =>
    binding.suiteName === run.suiteName &&
    binding.suiteRevision === run.suiteRevision &&
    binding.datasetRef === run.datasetRef;
  const matchingBindings = bindings.filter(
    (binding) => binding.findingId === finding.id && bindingMatchesRun(binding),
  );
  const failedExpectation = run.complete
    ? matchingBindings.some((binding) =>
        run.results.some(
          (result) =>
            result.status === 'failed' &&
            result.expectationType === binding.expectationType &&
            result.column === binding.column &&
            result.datasetRef === binding.datasetRef,
        ),
      )
    : false;

  return assessDataStewardCi(
    {
      scope: reviewed,
      finding,
      complete: run.complete,
      evidence: failedExpectation
        ? [
            {
              ...reviewed,
              findingId: finding.id,
              tool: 'great-expectations',
              tier: 1,
              source: 'test',
              outcome: 'reproduced',
              evidenceRef: run.runId,
            },
          ]
        : [],
    },
    reviewed,
  );
}

import { z } from 'zod';
import { assessScaleArchitectEvidence } from './scale-architect-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const runSchema = scopeSchema.extend({
  runId: id,
  completed: z.boolean(),
  source: z.enum(['test', 'runtime']),
});
const observationSchema = z.strictObject({
  runId: id,
  workloadCaseId: id,
  assertionId: id,
  outcome: z.enum(['failed', 'passed', 'inconclusive']),
  evidenceRef: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => value.trim().length > 0),
});
const verificationSchema = z.strictObject({
  runId: id,
  workloadCaseId: id,
  assertionId: id,
  findingId: id,
  outcomeVerified: z.boolean(),
  sourceVerified: z.boolean(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: z.literal('model_inferred') }),
  observations: z.array(observationSchema).max(1000),
  verifications: z.array(verificationSchema).max(1000),
  runs: z.array(runSchema).max(1000),
  complete: z.boolean(),
});

type Observation = z.infer<typeof observationSchema>;
type Verification = z.infer<typeof verificationSchema>;
type TrustedRun = z.infer<typeof runSchema>;
const key = (item: Pick<Observation | Verification, 'runId' | 'workloadCaseId' | 'assertionId'>) =>
  JSON.stringify([item.runId, item.workloadCaseId, item.assertionId]);

/**
 * Offline adapter for sanitized Toxiproxy experiment outcomes. The caller must
 * authorize the review scope, independently trust each run and verification,
 * establish current-head freshness, and establish snapshot completeness.
 */
export function assessScaleArchitectProxyOutcomes(input: unknown) {
  const { scope, finding, observations, verifications, runs, complete } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    runs.some(
      (run) =>
        run.installationId !== scope.installationId ||
        run.repositoryId !== scope.repositoryId ||
        run.headSha !== scope.headSha,
    )
  ) {
    throw new Error('ScaleArchitect proxy evidence scope mismatch');
  }

  const runsById = new Map<string, TrustedRun[]>();
  for (const run of runs) {
    const entries = runsById.get(run.runId) ?? [];
    entries.push(run);
    runsById.set(run.runId, entries);
  }
  const findingIdsByAssertion = new Map<string, Set<string>>();
  for (const verification of verifications) {
    if (!verification.outcomeVerified || !verification.sourceVerified) continue;
    const assertionKey = key(verification);
    const findings = findingIdsByAssertion.get(assertionKey) ?? new Set<string>();
    findings.add(verification.findingId);
    findingIdsByAssertion.set(assertionKey, findings);
  }

  const evidence = observations.map((observation) => {
    const matchingRuns = runsById.get(observation.runId) ?? [];
    const run =
      matchingRuns.length === 1 && matchingRuns[0]?.completed ? matchingRuns[0] : undefined;
    const findingIds = findingIdsByAssertion.get(key(observation));
    const findingId =
      run && findingIds?.size === 1 ? [...findingIds][0] : `${finding.id}\u0000unmatched`;
    return {
      ...scope,
      findingId,
      tool: 'toxiproxy' as const,
      tier: 1 as const,
      outcome: observation.outcome === 'failed' ? 'reproduced' : observation.outcome,
      source: run?.source ?? 'test',
      evidenceLevel: run?.source === 'runtime' ? 'runtime_verified' : 'test_reproduced',
      evidenceRef: observation.evidenceRef,
    };
  });
  return assessScaleArchitectEvidence({ scope, finding, complete, evidence });
}

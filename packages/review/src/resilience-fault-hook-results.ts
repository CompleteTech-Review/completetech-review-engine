import { EVIDENCE_RANK, EvidenceLevelSchema } from '@ctr/core';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim());
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  tenantId: id,
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const observationSchema = scopeSchema.extend({
  findingId: id.nullable(),
  tool: z.literal('fault-hook-tests'),
  origin: z.enum(['action', 'alert', 'check-run']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  testCaseId: id,
  attemptId: id,
  expectedOperation: id,
  kind: z.enum(['setup', 'hook', 'recovery', 'teardown']),
  status: z.enum([
    'passed',
    'failed',
    'triggered',
    'disabled',
    'not-triggered',
    'not-evaluated',
    'verified',
    'missing',
  ]),
  hookId: id.nullable(),
  observedOperation: id.nullable(),
  evidenceRef: id,
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({ id, headSha: sha, evidenceLevel: EvidenceLevelSchema }),
  complete: z.boolean(),
  evidence: z.array(observationSchema).max(1000),
});

type Observation = z.infer<typeof observationSchema>;
type AttemptState =
  | 'setup_failed'
  | 'hook_disabled'
  | 'hook_not_triggered'
  | 'operation_mismatch'
  | 'recovery_not_evaluated'
  | 'teardown_missing'
  | 'teardown_failed'
  | 'reproduced'
  | 'incomplete';

function sameAttempt(left: Observation, right: Observation): boolean {
  return (
    left.testCaseId === right.testCaseId &&
    left.attemptId === right.attemptId &&
    left.expectedOperation === right.expectedOperation &&
    left.findingId === right.findingId &&
    left.tenantId === right.tenantId &&
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha &&
    left.tool === right.tool &&
    left.origin === right.origin &&
    left.tier === right.tier &&
    left.source === right.source
  );
}

/** Projects already-authorized normalized fault-hook assertions; it does not execute hooks. */
export function assessResilienceGuardFaultHookResults(input: unknown) {
  const { scope, finding, complete, evidence } = inputSchema.parse(input);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some((item) =>
      (['tenantId', 'installationId', 'repositoryId', 'headSha'] as const).some(
        (key) => item[key] !== scope[key],
      ),
    )
  ) {
    throw new Error('ResilienceGuard fault-hook scope mismatch');
  }

  const attemptResults: {
    testCaseId: string;
    attemptId: string;
    hookId: string | null;
    state: AttemptState;
  }[] = [];
  const matchedRefs = new Set<string>();
  const matchedSources = new Set<Observation['source']>();
  const reproducedAttempts: { testCaseId: string; attemptId: string; hookId: string }[] = [];

  for (const hook of evidence.filter(
    (item) => item.kind === 'hook' && item.findingId === finding.id,
  )) {
    const related = evidence.filter((item) => sameAttempt(item, hook));
    const state = (value: AttemptState) => {
      attemptResults.push({
        testCaseId: hook.testCaseId,
        attemptId: hook.attemptId,
        hookId: hook.hookId,
        state: complete ? value : 'incomplete',
      });
    };
    if (!complete) {
      state('incomplete');
      continue;
    }

    const forHook = (item: Observation) => item.hookId === null || item.hookId === hook.hookId;
    const setups = related.filter((item) => item.kind === 'setup' && forHook(item));
    const teardowns = related.filter((item) => item.kind === 'teardown' && forHook(item));
    if (setups.length !== 1 || setups[0]?.status !== 'passed') {
      state('setup_failed');
      continue;
    }
    if (hook.status === 'disabled') {
      state('hook_disabled');
      continue;
    }
    if (hook.status !== 'triggered') {
      state('hook_not_triggered');
      continue;
    }
    if (!hook.hookId || hook.observedOperation !== hook.expectedOperation) {
      state('operation_mismatch');
      continue;
    }
    const recoveries = related.filter(
      (item) => item.kind === 'recovery' && item.hookId === hook.hookId,
    );
    if (recoveries.length !== 1 || !['passed', 'failed'].includes(recoveries[0]?.status ?? '')) {
      state('recovery_not_evaluated');
      continue;
    }
    if (teardowns.length !== 1 || teardowns[0]?.status !== 'verified') {
      state(
        teardowns.some((item) => item.status === 'failed') ? 'teardown_failed' : 'teardown_missing',
      );
      continue;
    }

    state('reproduced');
    reproducedAttempts.push({
      testCaseId: hook.testCaseId,
      attemptId: hook.attemptId,
      hookId: hook.hookId,
    });
    for (const item of [hook, setups[0]!, recoveries[0]!, teardowns[0]!]) {
      matchedRefs.add(item.evidenceRef);
      matchedSources.add(item.source);
    }
  }

  let evidenceLevel = finding.evidenceLevel;
  if (complete && reproducedAttempts.length > 0) {
    const candidate = matchedSources.has('runtime') ? 'runtime_verified' : 'test_reproduced';
    if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[evidenceLevel]) evidenceLevel = candidate;
  }

  const message = !complete
    ? 'CI evidence availability is unknown because the snapshot is incomplete.'
    : reproducedAttempts.length === 0
      ? 'No matching fault-hook evidence is available for this finding.'
      : 'Matching fault-hook evidence supports this finding.';
  return {
    evidenceLevel,
    evidenceRefs: [...matchedRefs].sort(),
    attemptResults,
    reproducedAttempts,
    card: message,
    summary: message,
  };
}

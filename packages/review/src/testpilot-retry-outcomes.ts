import { z } from 'zod';
import { evaluateTestPilotCi } from './test-pilot-ci.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const id = z.string().min(1).max(200).regex(/\S/u);
const attemptSchema = scopeSchema.extend({
  runId: id,
  suiteId: id,
  testId: id,
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
  kind: z.enum([
    'test-runs',
    'coverage',
    'hypothesis',
    'fast-check',
    'stryker',
    'alert',
    'check-run',
  ]),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime', 'context']),
  outcome: z.enum(['failed', 'passed', 'skipped']),
  matchedFindingId: id.nullable(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  findings: z
    .array(
      z.strictObject({
        id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  attempts: z.array(attemptSchema).max(2000),
});

/**
 * Validates caller-normalized, current-scope CI retry chains and projects only
 * each test's attested terminal attempt through the established CI assessor.
 * Attempt order is not meaningful. The caller remains responsible for the
 * authenticity and completeness of the normalized inventory and its attestations.
 */
export function projectTestPilotRetryOutcomes(input: unknown) {
  const snapshot = inputSchema.parse(input);
  const groups = new Map<string, z.infer<typeof attemptSchema>[]>();
  for (const attempt of snapshot.attempts) {
    if (
      attempt.installationId !== snapshot.scope.installationId ||
      attempt.repositoryId !== snapshot.scope.repositoryId ||
      attempt.headSha !== snapshot.scope.headSha
    )
      throw new TypeError('Retry attempt scope mismatch');
    const key = JSON.stringify([attempt.runId, attempt.suiteId, attempt.testId]);
    const group = groups.get(key) ?? [];
    group.push(attempt);
    groups.set(key, group);
  }

  const terminalEvidence: Array<z.infer<typeof attemptSchema>> = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    if (group.length !== first.attemptCount)
      throw new TypeError('Incomplete retry attempt inventory');
    const numbers = new Set<number>();
    const ids = new Set<string>();
    for (const attempt of group) {
      if (
        attempt.attemptCount !== first.attemptCount ||
        attempt.finalAttemptId !== first.finalAttemptId
      )
        throw new TypeError('Inconsistent final retry attempt marker');
      if (numbers.has(attempt.attemptNumber) || ids.has(attempt.attemptId))
        throw new TypeError('Duplicate retry attempt identity');
      numbers.add(attempt.attemptNumber);
      ids.add(attempt.attemptId);
    }
    for (let number = 1; number <= first.attemptCount; number++) {
      if (!numbers.has(number)) throw new TypeError('Incomplete retry attempt inventory');
    }
    const terminal = group.find((attempt) => attempt.attemptId === first.finalAttemptId);
    if (!terminal || terminal.attemptNumber !== first.attemptCount)
      throw new TypeError('Missing or inconsistent terminal retry attempt');
    terminalEvidence.push(terminal);
  }

  terminalEvidence.sort((a, b) =>
    JSON.stringify([a.runId, a.suiteId, a.testId]).localeCompare(
      JSON.stringify([b.runId, b.suiteId, b.testId]),
    ),
  );
  const projected = evaluateTestPilotCi({
    scope: snapshot.scope,
    complete: true,
    findings: snapshot.findings,
    evidence: terminalEvidence.map(
      ({ kind, tier, source, outcome, matchedFindingId, ...binding }, index) => ({
        installationId: binding.installationId,
        repositoryId: binding.repositoryId,
        headSha: binding.headSha,
        id: `retry-${index + 1}`,
        kind,
        tier,
        source,
        outcome,
        matchedFindingId,
      }),
    ),
  });
  const history = snapshot.attempts
    .slice()
    .sort((a, b) =>
      JSON.stringify([a.runId, a.suiteId, a.testId, a.attemptNumber]).localeCompare(
        JSON.stringify([b.runId, b.suiteId, b.testId, b.attemptNumber]),
      ),
    );
  return { ...projected, history, terminalEvidence };
}

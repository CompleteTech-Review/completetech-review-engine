import { z } from 'zod';
import { projectTestPilotRetryOutcomes } from './testpilot-retry-outcomes.js';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const id = z.string().min(1).max(200).regex(/\S/u);
const attemptSchema = z.strictObject({
  runId: id,
  suiteId: id,
  testId: id,
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
  reportId: id,
  caseIndex: z.number().int().nonnegative().safe(),
  expectedClassName: id,
  expectedName: id,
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
  complete: z.literal(true),
  reports: z
    .array(
      z.strictObject({
        id,
        installationId: scopeSchema.shape.installationId,
        repositoryId: scopeSchema.shape.repositoryId,
        headSha: scopeSchema.shape.headSha,
        cases: z
          .array(
            z.strictObject({
              index: z.number().int().nonnegative().safe(),
              className: id,
              name: id,
              outcome: z.enum(['failed', 'errored', 'passed', 'skipped']),
              failureText: z.string().max(16_384).optional(),
            }),
          )
          .max(2000),
      }),
    )
    .max(200),
  bindings: z.array(attemptSchema).max(2000),
});

/**
 * Binds trusted retry identities to normalized JUnit cases by explicit report and
 * case index, then delegates complete retry-chain projection. The caller must
 * authenticate the scope and independently establish the expected case metadata.
 */
export function bindTestPilotJunitRetries(input: unknown) {
  const value = inputSchema.parse(input);
  const { scope, reports, bindings } = value;
  if (
    reports.some(
      (report) =>
        report.installationId !== scope.installationId ||
        report.repositoryId !== scope.repositoryId ||
        report.headSha !== scope.headSha,
    )
  )
    throw new TypeError('TestPilot JUnit report scope mismatch');

  const reportsById = new Map<string, (typeof reports)[number]>();
  for (const report of reports) {
    if (reportsById.has(report.id)) throw new TypeError('Duplicate JUnit report ID');
    reportsById.set(report.id, report);
  }
  const cases = new Map<string, (typeof reports)[number]['cases'][number]>();
  for (const report of reports) {
    const indices = new Set<number>();
    for (const testCase of report.cases) {
      if (indices.has(testCase.index)) throw new TypeError('Duplicate JUnit report case index');
      indices.add(testCase.index);
      cases.set(JSON.stringify([report.id, testCase.index]), testCase);
    }
  }

  const linked = new Set<string>();
  const attempts = bindings.map((binding) => {
    const key = JSON.stringify([binding.reportId, binding.caseIndex]);
    const testCase = cases.get(key);
    if (!reportsById.has(binding.reportId) || !testCase)
      throw new TypeError('JUnit binding references unknown report case');
    if (linked.has(key)) throw new TypeError('Ambiguous JUnit report case binding');
    linked.add(key);
    if (testCase.className !== binding.expectedClassName || testCase.name !== binding.expectedName)
      throw new TypeError('JUnit expected case metadata mismatch');
    if (testCase.outcome === 'errored')
      throw new TypeError('JUnit case errored; retry projection withheld');
    return {
      ...scope,
      runId: binding.runId,
      suiteId: binding.suiteId,
      testId: binding.testId,
      attemptId: binding.attemptId,
      attemptNumber: binding.attemptNumber,
      attemptCount: binding.attemptCount,
      finalAttemptId: binding.finalAttemptId,
      kind: binding.kind,
      tier: binding.tier,
      source: binding.source,
      outcome: testCase.outcome,
      matchedFindingId: binding.matchedFindingId,
    };
  });

  return projectTestPilotRetryOutcomes({ scope, findings: value.findings, attempts });
}

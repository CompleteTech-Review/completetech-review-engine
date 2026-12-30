import { evaluateAccessFirstCi } from '@ctr/core';
import { z } from 'zod';

const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const identitySchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
const findingSchema = scopeSchema
  .extend({
    rule: identitySchema,
    target: identitySchema,
    findingType: z.enum(['semantics', 'aria', 'keyboard', 'focus', 'contrast']),
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
    evidence: z.strictObject({
      source: z.enum(['model', 'static_tool', 'test']),
      tier: z.union([z.literal(0), z.literal(1)]),
    }),
  })
  .strict();
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: findingSchema,
  complete: z.boolean(),
  reports: z
    .array(
      z.strictObject({
        id: identitySchema,
        installationId: scopeSchema.shape.installationId,
        repositoryId: scopeSchema.shape.repositoryId,
        headSha: scopeSchema.shape.headSha,
        cases: z
          .array(
            z.strictObject({
              index: z.number().int().nonnegative().safe(),
              outcome: z.enum(['failed', 'passed', 'skipped']),
              failureText: z.string().max(16_384).optional(),
            }),
          )
          .max(2000),
      }),
    )
    .max(200)
    .superRefine((reports, ctx) => {
      let caseCount = 0;
      for (const report of reports) caseCount += report.cases.length;
      if (caseCount > 2000) ctx.addIssue({ code: 'custom', message: 'Too many Playwright cases' });
    }),
  associations: z
    .array(
      z.strictObject({
        reportId: identitySchema,
        caseIndex: z.number().int().nonnegative().safe(),
        rule: identitySchema,
        target: identitySchema,
        verified: z.literal(true),
      }),
    )
    .max(2000),
});

/**
 * Projects a trusted, normalized Playwright inventory into AccessFirst CI evidence.
 * The caller must authenticate each report and scope, verify normalized outcomes,
 * and independently attest report/case to rule/target associations. This adapter
 * does not parse XML, execute browsers, or authenticate caller claims.
 */
export function assessAccessFirstPlaywrightJunit(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, reports, associations, complete } = parsed;
  if (
    finding.installationId !== scope.installationId ||
    finding.repositoryId !== scope.repositoryId ||
    finding.headSha !== scope.headSha ||
    reports.some(
      (report) =>
        report.installationId !== scope.installationId ||
        report.repositoryId !== scope.repositoryId ||
        report.headSha !== scope.headSha,
    )
  ) {
    throw new TypeError('AccessFirst Playwright JUnit scope mismatch');
  }

  const reportCounts = countBy(reports.map((report) => report.id));
  const caseCounts = countBy(
    reports.flatMap((report) =>
      report.cases.map((testCase) => `${report.id}\u0000${testCase.index}`),
    ),
  );
  const associationCounts = countBy(
    associations.map((association) => `${association.reportId}\u0000${association.caseIndex}`),
  );
  const reportById = new Map(reports.map((report) => [report.id, report]));
  const cases = new Map<string, (typeof reports)[number]['cases'][number]>();
  for (const report of reports) {
    if (reportCounts.get(report.id) !== 1) continue;
    for (const testCase of report.cases) {
      const key = `${report.id}\u0000${testCase.index}`;
      if (caseCounts.get(key) === 1) cases.set(key, testCase);
    }
  }

  const evidence = associations.flatMap((association) => {
    const key = `${association.reportId}\u0000${association.caseIndex}`;
    const report = reportById.get(association.reportId);
    const testCase = cases.get(key);
    if (
      associationCounts.get(key) !== 1 ||
      reportCounts.get(association.reportId) !== 1 ||
      !report ||
      !testCase ||
      testCase.outcome === 'skipped'
    ) {
      return [];
    }
    return [
      {
        ...scope,
        tool: 'playwright-keyboard-focus' as const,
        tier: 1 as const,
        rule: association.rule,
        target: association.target,
        outcome: testCase.outcome,
        source: 'test' as const,
      },
    ];
  });
  const result = evaluateAccessFirstCi(scope, finding, evidence);
  const notice =
    reports.length === 0
      ? complete
        ? 'No Playwright CI evidence was available for AccessFirst.'
        : 'Playwright CI evidence availability is unknown.'
      : evidence.length === 0
        ? complete
          ? 'No uniquely linked Playwright CI evidence was available for this finding.'
          : 'The Playwright CI snapshot is incomplete; no verified unique match was available.'
        : result.card;
  return Object.freeze({ ...result, card: notice, summary: notice });
}

function countBy(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

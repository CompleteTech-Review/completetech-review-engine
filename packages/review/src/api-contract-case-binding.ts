import { z } from 'zod';
import { evaluateApiShieldCi } from './api-shield-ci.js';

const Id = z.string().min(1).max(200).regex(/\S/u);
const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
});
const Level = z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']);
const Input = z.strictObject({
  scope: Scope,
  inventory: z.strictObject({
    scope: Scope,
    findings: z.array(z.strictObject({ id: Id, evidenceLevel: Level })).max(1000),
  }),
  snapshot: z.strictObject({
    scope: Scope,
    complete: z.literal(true),
    reports: z
      .array(
        z.strictObject({
          id: Id,
          tool: z.enum(['schemathesis', 'pact', 'newman']),
          cases: z
            .array(z.strictObject({ id: Id, outcome: z.enum(['failed', 'passed', 'skipped']) }))
            .max(2000),
        }),
      )
      .max(200),
  }),
  associations: z
    .array(
      z.strictObject({
        scope: Scope,
        reportId: Id,
        caseId: Id,
        findingId: Id,
      }),
    )
    .max(2000),
});

function sameScope(a: z.infer<typeof Scope>, b: z.infer<typeof Scope>) {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

/** Join normalized test outcomes to independently authorized finding associations. */
export function bindApiContractCases(input: z.input<typeof Input>) {
  const value = Input.parse(input);
  const caseCount = value.snapshot.reports.reduce(
    (total, report) => total + report.cases.length,
    0,
  );
  if (caseCount > 2000) throw new TypeError('Snapshot exceeds 2000 total cases');
  if (
    !sameScope(value.scope, value.inventory.scope) ||
    !sameScope(value.scope, value.snapshot.scope)
  )
    throw new TypeError('Inventory or snapshot scope mismatch');
  if (value.associations.some((association) => !sameScope(value.scope, association.scope)))
    throw new TypeError('Association scope mismatch');

  const findingIds = new Set(value.inventory.findings.map((finding) => finding.id));
  if (findingIds.size !== value.inventory.findings.length)
    throw new TypeError('Duplicate finding ID');
  const reportIds = new Set<string>();
  const cases = new Map<
    string,
    { tool: 'schemathesis' | 'pact' | 'newman'; outcome: 'failed' | 'passed' | 'skipped' }
  >();
  for (const report of value.snapshot.reports) {
    if (reportIds.has(report.id)) throw new TypeError('Duplicate report ID');
    reportIds.add(report.id);
    for (const testCase of report.cases) {
      const key = JSON.stringify([report.id, testCase.id]);
      if (cases.has(key)) throw new TypeError('Duplicate report case identity');
      cases.set(key, { tool: report.tool, outcome: testCase.outcome });
    }
  }

  const mapped = new Map<string, string>();
  for (const association of value.associations) {
    const key = JSON.stringify([association.reportId, association.caseId]);
    if (!cases.has(key)) throw new TypeError('Association references unknown report case');
    if (!findingIds.has(association.findingId))
      throw new TypeError('Association references unknown finding');
    if (mapped.has(key)) throw new TypeError('Duplicate or conflicting case association');
    mapped.set(key, association.findingId);
  }

  return evaluateApiShieldCi({
    scope: value.scope,
    complete: true,
    findings: value.inventory.findings,
    evidence: [...cases.entries()].map(([key, testCase], index) => ({
      ...value.scope,
      id: `case-${index}`,
      tool: testCase.tool,
      tier: 1,
      source: 'test',
      outcome: testCase.outcome,
      matchedFindingId: mapped.get(key) ?? null,
    })),
  });
}

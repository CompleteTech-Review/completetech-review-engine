import { z } from 'zod';
import { evaluateTestPilotCi } from './test-pilot-ci.js';

const Scope = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/u),
  trusted: z.boolean(),
});
const Id = z.string().min(1).max(200).regex(/\S/u);
const Input = z.strictObject({
  trustedScope: Scope,
  complete: z.boolean(),
  findings: z
    .array(
      z.strictObject({
        id: Id,
        evidenceLevel: z.enum([
          'model_inferred',
          'static_tool',
          'test_reproduced',
          'runtime_verified',
        ]),
      }),
    )
    .max(1000),
  mutants: z
    .array(
      z.strictObject({
        id: Id,
        status: z.enum(['survived', 'killed', 'no-coverage', 'timeout', 'error']),
        location: z.strictObject({
          path: Id,
          line: z.number().int().positive().safe(),
          column: z.number().int().positive().safe().optional(),
        }),
      }),
    )
    .max(2000),
  associations: z.array(z.strictObject({ mutantId: Id, findingId: Id })).max(4000),
  confirmedTests: z
    .array(
      z.strictObject({
        id: Id,
        headSha: z.string().regex(/^[a-f0-9]{40}$/u),
        findingId: Id,
        outcome: z.enum(['failed', 'passed', 'skipped']),
        confirmed: z.boolean(),
      }),
    )
    .max(2000),
});

type Status = z.infer<typeof Input>['mutants'][number]['status'];
const statusText: Record<Status, string> = {
  survived: 'survived',
  killed: 'killed',
  'no-coverage': 'no coverage',
  timeout: 'timed out',
  error: 'execution error',
};

/** Projects normalized Stryker outcomes plus separately confirmed, correlated test evidence. */
export function evaluateTestPilotMutationEvidence(input: z.input<typeof Input>) {
  const snapshot = Input.parse(input);
  if (!snapshot.trustedScope.trusted) throw new TypeError('A trusted scope is required');
  const mutantIds = new Set(snapshot.mutants.map(({ id }) => id));
  if (mutantIds.size !== snapshot.mutants.length) throw new TypeError('Duplicate mutant ID');
  const findingIds = new Set(snapshot.findings.map(({ id }) => id));
  if (findingIds.size !== snapshot.findings.length) throw new TypeError('Duplicate finding ID');
  const associationKeys = new Set<string>();
  const associatedFindings = new Set<string>();
  for (const association of snapshot.associations) {
    if (!mutantIds.has(association.mutantId))
      throw new TypeError('Association references unknown mutant ID');
    if (!findingIds.has(association.findingId))
      throw new TypeError('Association references unknown finding ID');
    const key = `${association.mutantId}\u0000${association.findingId}`;
    if (associationKeys.has(key)) throw new TypeError('Duplicate mutant finding association');
    associationKeys.add(key);
    associatedFindings.add(association.findingId);
  }
  const testIds = new Set(snapshot.confirmedTests.map(({ id }) => id));
  if (testIds.size !== snapshot.confirmedTests.length)
    throw new TypeError('Duplicate confirmed test ID');
  for (const test of snapshot.confirmedTests) {
    if (test.headSha !== snapshot.trustedScope.headSha)
      throw new TypeError('Confirmed test head mismatch');
    if (!findingIds.has(test.findingId))
      throw new TypeError('Confirmed test references unknown finding ID');
  }

  const scope = {
    installationId: snapshot.trustedScope.installationId,
    repositoryId: snapshot.trustedScope.repositoryId,
    headSha: snapshot.trustedScope.headSha,
  };
  const promotableTests = snapshot.confirmedTests.filter(
    (test) => test.confirmed && test.outcome === 'failed' && associatedFindings.has(test.findingId),
  );
  const projected = snapshot.complete
    ? evaluateTestPilotCi({
        scope,
        complete: true,
        findings: snapshot.findings,
        evidence: promotableTests.map((test) => ({
          ...scope,
          id: `confirmed-test:${test.id}`,
          kind: 'test-runs' as const,
          tier: 1 as const,
          source: 'test' as const,
          outcome: 'failed' as const,
          matchedFindingId: test.findingId,
        })),
      })
    : {
        findings: snapshot.findings.map(({ id, evidenceLevel }) => ({
          id,
          evidenceLevel,
          card: 'Mutation run is incomplete; reproduction evidence is unknown.',
        })),
        summary:
          'Mutation run is incomplete; Stryker outcomes and reproduction evidence are unknown.',
      };

  const counts = Object.fromEntries(
    (Object.keys(statusText) as Status[]).map((status) => [
      status,
      snapshot.mutants.filter((mutant) => mutant.status === status).length,
    ]),
  ) as Record<Status, number>;
  const outcomeSummary =
    (Object.keys(statusText) as Status[])
      .filter((status) => counts[status] > 0)
      .map((status) => `${counts[status]} ${statusText[status]}`)
      .join(', ') || 'no mutant outcomes';
  const findings = projected.findings.map((finding) => {
    const associated = [...associationKeys].some((key) => key.endsWith(`\u0000${finding.id}`));
    return {
      ...finding,
      card: snapshot.complete
        ? associated
          ? `${finding.card} Stryker: ${outcomeSummary}.`
          : `${finding.card} No independently associated mutant finding; Stryker: ${outcomeSummary}.`
        : `${finding.card} Stryker: ${outcomeSummary}.`,
    };
  });
  return {
    findings,
    mutants: snapshot.mutants.map(({ id, status }) => ({ id, status })),
    summary: snapshot.complete
      ? `${projected.summary} Stryker outcomes: ${outcomeSummary}.`
      : `Mutation run is incomplete. Stryker outcomes observed: ${outcomeSummary}; absent outcomes and reproduction evidence remain unknown.`,
  };
}

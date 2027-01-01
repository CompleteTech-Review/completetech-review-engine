import { z } from 'zod';

const identity = z.string().min(1).max(256).regex(/\S/);
const ref = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const fixtureRecordSchema = z.object({
  revision: identity,
  caseId: identity,
  outputId: identity,
  attemptId: identity,
  assertionId: identity,
  outcome: z.enum(['passed', 'failed', 'inconclusive']),
  evidenceRef: ref,
});
const linkSchema = z.object({
  revision: identity,
  caseId: identity,
  outputId: identity,
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  evidenceRef: ref,
});
const inputSchema = z.object({
  scope: z.strictObject({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
  }),
  finding: z.strictObject({
    id: identity,
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  tool: z.enum(['promptfoo', 'deepeval']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  complete: z.boolean(),
  selected: z
    .object({ revision: identity, caseId: identity, outputId: identity, attemptId: identity })
    .optional(),
  outputLink: linkSchema.optional(),
  findingLink: linkSchema.extend({ findingId: identity }).optional(),
  records: z.array(fixtureRecordSchema).max(2000),
});

/** Adapts caller-verified fixture identities and independent links into assessor observations. */
export function adaptModelGuardEvaluationRetries(input: unknown) {
  const value = inputSchema.parse(input);
  if (value.finding.headSha !== value.scope.headSha) {
    throw new Error('ModelGuard evaluation head mismatch');
  }
  for (const link of [value.outputLink, value.findingLink]) {
    if (link && link.headSha !== value.scope.headSha) {
      throw new Error('ModelGuard evaluation link head mismatch');
    }
  }

  const selected = value.selected;
  const linksMatch = Boolean(
    selected &&
    value.outputLink &&
    value.findingLink &&
    value.findingLink.findingId === value.finding.id &&
    [value.outputLink, value.findingLink].every(
      (link) =>
        link?.revision === selected.revision &&
        link.caseId === selected.caseId &&
        link.outputId === selected.outputId,
    ),
  );
  const base = {
    installationId: value.scope.installationId,
    repositoryId: value.scope.repositoryId,
    headSha: value.scope.headSha,
    findingId: value.finding.id,
    tool: value.tool,
    tier: value.tier,
    source: value.source,
  } as const;
  if (!selected || !linksMatch) {
    return {
      complete: value.complete,
      evidence: [] as Array<
        typeof base & { outcome: 'passed' | 'reproduced' | 'inconclusive'; evidenceRef: string }
      >,
    };
  }

  const matching = value.records.filter(
    (record) =>
      record.revision === selected.revision &&
      record.caseId === selected.caseId &&
      record.outputId === selected.outputId &&
      record.attemptId === selected.attemptId,
  );
  const assertions = new Map<string, (typeof matching)[number]>();
  for (const record of matching) {
    const previous = assertions.get(record.assertionId);
    if (
      previous &&
      (previous.evidenceRef !== record.evidenceRef || previous.outcome !== record.outcome)
    ) {
      throw new Error('Conflicting ModelGuard assertion references');
    }
    assertions.set(record.assertionId, record);
  }
  const evidence =
    matching.length === 0
      ? [{ ...base, outcome: 'inconclusive' as const, evidenceRef: value.outputLink!.evidenceRef }]
      : [...assertions.values()].map((record) => ({
          ...base,
          outcome: record.outcome === 'failed' ? ('reproduced' as const) : record.outcome,
          evidenceRef: record.evidenceRef,
        }));
  return { complete: value.complete, evidence };
}

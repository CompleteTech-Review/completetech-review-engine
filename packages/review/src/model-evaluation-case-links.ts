import { z } from 'zod';
import { assessModelGuardCi } from './model-guard-ci.js';

const id = z.string().min(1).max(256).regex(/\S/);
const revision = z.string().min(1).max(256).regex(/\S/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const findingSchema = z.strictObject({
  id,
  headSha: sha,
  evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  suiteId: id,
  caseId: id,
  promptRevision: revision,
  modelRevision: revision,
});
const caseSchema = scopeSchema.extend({
  tool: z.enum(['promptfoo', 'deepeval']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['test', 'runtime']),
  suiteId: id,
  caseId: id,
  promptRevision: revision,
  modelRevision: revision,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  independentlyVerified: z.boolean(),
  evidenceRef: z.string().min(1).max(200).regex(/\S/),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  complete: z.boolean(),
  findings: z.array(findingSchema).max(1000),
  cases: z.array(caseSchema).max(1000),
});

/** Correlate inert, authorized result summaries before delegating to ModelGuard CI assessment. */
export function correlateModelEvaluationCases(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, findings, cases, complete } = parsed;
  if (
    findings.some((finding) => finding.headSha !== scope.headSha) ||
    cases.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  ) {
    throw new Error('Model evaluation case scope mismatch');
  }

  const caseIdentities = new Set<string>();
  for (const item of cases) {
    const identity = JSON.stringify([item.suiteId, item.caseId]);
    if (caseIdentities.has(identity))
      throw new Error('Duplicate ModelGuard evaluation case identity');
    caseIdentities.add(identity);
  }
  const findingIds = new Set<string>();
  const findingCases = new Set<string>();
  for (const finding of findings) {
    if (findingIds.has(finding.id)) throw new Error('Duplicate ModelGuard finding identity');
    const identity = JSON.stringify([finding.suiteId, finding.caseId]);
    if (findingCases.has(identity)) throw new Error('Conflicting ModelGuard finding case identity');
    findingIds.add(finding.id);
    findingCases.add(identity);
  }

  const assessments = findings.map((finding) => {
    const evidence = cases.map((item) => {
      const matches =
        item.suiteId === finding.suiteId &&
        item.caseId === finding.caseId &&
        item.promptRevision === finding.promptRevision &&
        item.modelRevision === finding.modelRevision;
      return {
        ...scope,
        findingId: matches ? finding.id : `unmatched:${item.suiteId}:${item.caseId}`,
        tool: item.tool,
        tier: item.tier,
        source: item.source,
        outcome: item.independentlyVerified ? item.outcome : 'inconclusive',
        evidenceRef: item.evidenceRef,
      };
    });
    const assessment = assessModelGuardCi({
      scope,
      finding: { id: finding.id, headSha: finding.headSha, evidenceLevel: finding.evidenceLevel },
      complete,
      evidence,
    });
    return { findingId: finding.id, ...assessment };
  });

  return { assessments };
}

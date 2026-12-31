import { z } from 'zod';
import { assessLocaleGuardEvidence } from './locale-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/u);
const id = z.string().min(1).max(200).regex(/\S/u);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const targetSchema = z.strictObject({
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
});
const toolSchema = z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']);
const associationSchema = scopeSchema.extend({
  caseId: id,
  tool: toolSchema,
  locale: targetSchema.shape.locale,
  direction: targetSchema.shape.direction,
  findingId: id,
  source: z.enum(['test', 'runtime']),
  evidenceRef: id,
});
const attemptSchema = scopeSchema.extend({
  caseId: id,
  tool: toolSchema,
  locale: targetSchema.shape.locale,
  direction: targetSchema.shape.direction,
  attemptId: id,
  attemptNumber: z.number().int().min(1).max(100),
  attemptCount: z.number().int().min(1).max(100),
  finalAttemptId: id,
});
const observationSchema = scopeSchema.extend({
  caseId: id,
  tool: toolSchema,
  locale: targetSchema.shape.locale,
  direction: targetSchema.shape.direction,
  attemptId: id,
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  attempts: z.array(attemptSchema).max(2000),
  observations: z.array(observationSchema).max(2000),
});

type Association = z.infer<typeof associationSchema>;
type Attempt = z.infer<typeof attemptSchema>;
type AssessorEvidence = {
  installationId: number;
  repositoryId: number;
  headSha: string;
  findingId: string;
  tool: 'playwright-pseudolocalization' | 'playwright-rtl-tests';
  tier: 1;
  source: 'test' | 'runtime';
  evidenceLevel: 'test_reproduced' | 'runtime_verified';
  outcome: 'reproduced' | 'passed' | 'inconclusive';
  evidenceRef: string;
  locale: string;
  direction: 'ltr' | 'rtl';
};

function bindingKey(value: Pick<Association, 'caseId' | 'tool' | 'locale' | 'direction'>) {
  return JSON.stringify([value.caseId, value.tool, value.locale, value.direction]);
}

/** Binds normalized Playwright observations to trusted final attempts before assessment. */
export function assessLocaleRerunEvidence(input: unknown) {
  const parsed = inputSchema.parse(input);
  const { scope, finding, complete, associations, attempts, observations } = parsed;
  if (finding.headSha !== scope.headSha) throw new TypeError('Locale rerun finding scope mismatch');

  for (const item of [...associations, ...attempts, ...observations]) {
    if (
      item.installationId !== scope.installationId ||
      item.repositoryId !== scope.repositoryId ||
      item.headSha !== scope.headSha
    )
      throw new TypeError('Locale rerun evidence scope mismatch');
  }

  const attemptGroups = new Map<string, Attempt[]>();
  for (const attempt of attempts) {
    const key = bindingKey(attempt);
    attemptGroups.set(key, [...(attemptGroups.get(key) ?? []), attempt]);
  }
  const finalAttempts = new Map<string, string>();
  for (const [key, group] of attemptGroups) {
    const first = group[0]!;
    const ids = new Set<string>();
    const numbers = new Set<number>();
    if (group.length !== first.attemptCount)
      throw new TypeError('Incomplete locale attempt inventory');
    for (const attempt of group) {
      if (
        attempt.attemptCount !== first.attemptCount ||
        attempt.finalAttemptId !== first.finalAttemptId
      )
        throw new TypeError('Inconsistent final locale attempt marker');
      if (ids.has(attempt.attemptId) || numbers.has(attempt.attemptNumber))
        throw new TypeError('Duplicate locale attempt identity');
      ids.add(attempt.attemptId);
      numbers.add(attempt.attemptNumber);
    }
    for (let number = 1; number <= first.attemptCount; number++) {
      if (!numbers.has(number)) throw new TypeError('Incomplete locale attempt inventory');
    }
    const terminal = group.find((attempt) => attempt.attemptId === first.finalAttemptId);
    if (!terminal || terminal.attemptNumber !== first.attemptCount)
      throw new TypeError('Missing or inconsistent final locale attempt');
    finalAttempts.set(key, terminal.attemptId);
  }

  const associationGroups = new Map<string, Association[]>();
  for (const association of associations) {
    const key = bindingKey(association);
    associationGroups.set(key, [...(associationGroups.get(key) ?? []), association]);
  }
  const evidence: AssessorEvidence[] = [];
  for (const [key, bound] of associationGroups) {
    if (bound.length !== 1 || bound[0]!.findingId !== finding.id) continue;
    const association = bound[0]!;
    const finalAttemptId = finalAttempts.get(key);
    if (!finalAttemptId) continue;
    const matching = observations.filter(
      (item) => bindingKey(item) === key && item.attemptId === finalAttemptId,
    );
    const distinct = new Map(matching.map((item) => [item.outcome, item]));
    const observation = distinct.size === 1 ? [...distinct.values()][0] : undefined;
    evidence.push({
      ...scope,
      findingId: finding.id,
      tool: association.tool,
      tier: 1 as const,
      source: association.source,
      evidenceLevel:
        association.source === 'runtime'
          ? ('runtime_verified' as const)
          : ('test_reproduced' as const),
      outcome: observation?.outcome ?? 'inconclusive',
      evidenceRef: association.evidenceRef,
      locale: association.locale,
      direction: association.direction,
    });
  }

  const targets = new Map<string, { locale: string; direction: 'ltr' | 'rtl' }>();
  for (const item of evidence)
    targets.set(JSON.stringify([item.locale, item.direction]), {
      locale: item.locale,
      direction: item.direction,
    });
  const assessments = [...targets.values()].map((expectedTarget) =>
    assessLocaleGuardEvidence({ scope, expectedTarget, finding, complete, evidence }),
  );
  const levels = [finding.evidenceLevel, ...assessments.map((result) => result.evidenceLevel)];
  const evidenceLevel = levels.includes('runtime_verified')
    ? 'runtime_verified'
    : levels.includes('test_reproduced')
      ? 'test_reproduced'
      : levels.includes('static_tool')
        ? 'static_tool'
        : 'model_inferred';
  const evidenceRefs = [...new Set(assessments.flatMap((result) => result.evidenceRefs))].sort();
  const hasEvidence = associations.length > 0 || attempts.length > 0 || observations.length > 0;
  const hasMatch = evidenceRefs.length > 0;
  const message =
    (hasMatch
      ? 'Matching CI evidence supports this finding.'
      : hasEvidence
        ? 'CI evidence is available, but none reproduces this finding.'
        : complete
          ? 'No CI evidence is available for this review.'
          : 'CI evidence availability is unknown.') +
    (complete ? '' : ' The snapshot is incomplete.');
  return { evidenceLevel, evidenceRefs, card: message, summary: message };
}

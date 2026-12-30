import { z } from 'zod';
import { assessLocaleGuardEvidence } from './locale-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const id = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const caseKey = z.strictObject({ project: id(200), suite: id(512), caseId: id(512) });
const associationSchema = scopeSchema.extend(caseKey.shape).extend({
  findingId: id(512),
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
  authorized: z.boolean(),
});
const caseSchema = scopeSchema.extend(caseKey.shape).extend({
  status: z.enum(['passed', 'failed', 'skipped', 'inconclusive']),
  classification: z.enum(['locale-guard-reproduction', 'not-reproduction', 'unclassified']),
  tool: z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']),
  tier: z.union([z.literal(1), z.literal(2)]),
  evidenceRef: id(200),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  finding: z.strictObject({
    id: id(512),
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
  expectedTarget: z.strictObject({
    locale: z.string().trim().min(1).max(100),
    direction: z.enum(['ltr', 'rtl']),
  }),
  complete: z.boolean(),
  associations: z.array(associationSchema).max(1000),
  cases: z.array(caseSchema).max(1000),
});

type Scope = z.infer<typeof scopeSchema>;
type Key = z.infer<typeof caseKey>;
function keyOf(value: Key): string {
  return JSON.stringify([value.project, value.suite, value.caseId]);
}
function assertScope(scope: Scope, item: Scope): void {
  if (
    item.installationId !== scope.installationId ||
    item.repositoryId !== scope.repositoryId ||
    item.headSha !== scope.headSha
  )
    throw new Error('Locale Playwright case link scope mismatch');
}

/** Joins trusted normalized Playwright cases to independently authorized finding associations. */
export function assessLocalePlaywrightCaseLinks(input: unknown) {
  const { scope, finding, expectedTarget, complete, associations, cases } =
    inputSchema.parse(input);
  if (finding.headSha !== scope.headSha)
    throw new Error('Locale Playwright case link scope mismatch');
  for (const association of associations) assertScope(scope, association);
  for (const testCase of cases) assertScope(scope, testCase);

  const associated = new Set(
    associations
      .filter(
        (item) =>
          item.authorized &&
          item.findingId === finding.id &&
          item.locale === expectedTarget.locale &&
          item.direction === expectedTarget.direction,
      )
      .map(keyOf),
  );
  const grouped = new Map<string, typeof cases>();
  for (const testCase of cases) {
    const key = keyOf(testCase);
    const group = grouped.get(key) ?? [];
    group.push(testCase);
    grouped.set(key, group);
  }

  const evidence = [];
  const repeatedCases: Array<{
    project: string;
    suite: string;
    caseId: string;
    count: number;
    ambiguous: true;
  }> = [];
  for (const [key, group] of grouped) {
    if (group.length > 1) {
      const first = group[0]!;
      repeatedCases.push({ ...first, count: group.length, ambiguous: true });
    }
    if (!associated.has(key) || group.length !== 1) continue;
    const item = group[0]!;
    if (item.status !== 'failed' || item.classification !== 'locale-guard-reproduction') continue;
    evidence.push({
      ...scope,
      findingId: finding.id,
      tool: item.tool,
      tier: item.tier,
      outcome: 'reproduced' as const,
      source: 'test' as const,
      evidenceLevel: 'test_reproduced' as const,
      evidenceRef: item.evidenceRef,
      locale: expectedTarget.locale,
      direction: expectedTarget.direction,
    });
  }
  repeatedCases.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  return {
    ...assessLocaleGuardEvidence({ scope, expectedTarget, finding, complete, evidence }),
    repeatedCases,
  };
}

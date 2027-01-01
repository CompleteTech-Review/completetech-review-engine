import { z } from 'zod';
import { assessLocaleGuardEvidence } from './locale-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const toolSchema = z.enum(['playwright-pseudolocalization', 'playwright-rtl-tests']);
const targetSchema = z.strictObject({
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
  tool: toolSchema,
  finding: z.strictObject({
    id: z
      .string()
      .min(1)
      .refine((id) => id.trim().length > 0),
    evidenceLevel: z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']),
  }),
});
const evidenceSchema = z.strictObject({
  ...scopeSchema.shape,
  findingId: z
    .string()
    .min(1)
    .refine((id) => id.trim().length > 0),
  tool: toolSchema,
  tier: z.union([z.literal(1), z.literal(2)]),
  outcome: z.enum(['reproduced', 'passed', 'inconclusive']),
  source: z.enum(['test', 'runtime']),
  evidenceLevel: z.enum(['test_reproduced', 'runtime_verified']),
  evidenceRef: z.string().trim().min(1).max(200),
  locale: z.string().trim().min(1).max(100),
  direction: z.enum(['ltr', 'rtl']),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  expectedTargets: z.array(targetSchema).min(1).max(200),
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(1000),
});

export interface LocaleTargetMatrixAssessment {
  complete: boolean;
  targets: Array<{
    locale: string;
    direction: 'ltr' | 'rtl';
    tool: z.infer<typeof toolSchema>;
    findingId: string;
    coverage: 'verified' | 'missing' | 'unknown';
    evidenceLevel: ReturnType<typeof assessLocaleGuardEvidence>['evidenceLevel'];
    evidenceRefs: string[];
    card: string;
    summary: string;
  }>;
  verifiedCount: number;
  missingCount: number;
  unknownCount: number;
  card: string;
  summary: string;
}

function targetKey(target: {
  locale: string;
  direction: string;
  tool: string;
  findingId: string;
}): string {
  return JSON.stringify([target.locale, target.direction, target.tool, target.findingId]);
}

/**
 * Reports requested locale, direction, and tool combinations from a trusted,
 * normalized snapshot. Coverage records observations; assessor results record
 * reproduction independently for each target and finding.
 */
export function assessLocaleTargetMatrix(input: unknown): LocaleTargetMatrixAssessment {
  const parsed = inputSchema.parse(input);
  const { scope, complete, evidence } = parsed;
  for (const item of evidence) {
    if (
      item.installationId !== scope.installationId ||
      item.repositoryId !== scope.repositoryId ||
      item.headSha !== scope.headSha
    )
      throw new Error('Locale target matrix scope mismatch');
  }

  const keys = parsed.expectedTargets.map((target) =>
    targetKey({ ...target, findingId: target.finding.id }),
  );
  if (new Set(keys).size !== keys.length) {
    throw new Error('Locale target matrix expected targets must be distinct');
  }

  const targets = [...parsed.expectedTargets]
    .sort(
      (a, b) =>
        a.locale.localeCompare(b.locale) ||
        a.direction.localeCompare(b.direction) ||
        a.tool.localeCompare(b.tool) ||
        a.finding.id.localeCompare(b.finding.id),
    )
    .map((target) => {
      const targetEvidence = evidence.filter(
        (item) =>
          item.locale === target.locale &&
          item.direction === target.direction &&
          item.tool === target.tool,
      );
      const assessment = assessLocaleGuardEvidence({
        scope,
        expectedTarget: { locale: target.locale, direction: target.direction },
        finding: { ...target.finding, headSha: scope.headSha },
        complete,
        evidence: targetEvidence,
      });
      return {
        locale: target.locale,
        direction: target.direction,
        tool: target.tool,
        findingId: target.finding.id,
        coverage:
          targetEvidence.length > 0
            ? ('verified' as const)
            : complete
              ? ('missing' as const)
              : ('unknown' as const),
        ...assessment,
      };
    });

  const verifiedCount = targets.filter((target) => target.coverage === 'verified').length;
  const missingCount = targets.filter((target) => target.coverage === 'missing').length;
  const unknownCount = targets.filter((target) => target.coverage === 'unknown').length;
  const message =
    evidence.length === 0
      ? complete
        ? 'No CI evidence is available for this review.'
        : 'CI evidence availability is unknown.'
      : `Locale CI matrix: ${verifiedCount} verified, ${missingCount} missing, ${unknownCount} unknown requested targets.`;

  return {
    complete,
    targets,
    verifiedCount,
    missingCount,
    unknownCount,
    card: message,
    summary: message,
  };
}

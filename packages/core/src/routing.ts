import { z } from 'zod';

/**
 * Risk levels ordered from least to most severe. `minimumRisk` is inclusive:
 * a context at or above the configured level matches.
 */
export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export const RiskLevelSchema = z.enum(RISK_LEVELS);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

const RISK_RANK: Readonly<Record<RiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

/**
 * `**` is only a path-spanning wildcard when it is a whole segment. Rejecting
 * embedded `**` avoids treating `src/**foo` as two independent `*` wildcards.
 */
const RepositoryPathPatternSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !value
        .replaceAll('\\', '/')
        .split('/')
        .some((segment) => segment.includes('**') && segment !== '**'),
    { message: '** must be a whole path segment' },
  );

/**
 * A `mandatory_when` condition. Every configured dimension must match; omitted
 * or empty dimensions do not constrain the result. An entirely empty condition
 * is unconditional. Paths are repository-relative and labels match exactly.
 */
export const MandatoryWhenSchema = z
  .object({
    paths: z.array(RepositoryPathPatternSchema).default([]),
    labels: z.array(z.string().min(1)).default([]),
    minimumRisk: RiskLevelSchema.optional(),
  })
  .strict();
export type MandatoryWhen = z.infer<typeof MandatoryWhenSchema>;
export type MandatoryWhenInput = z.input<typeof MandatoryWhenSchema>;

export const RoutingContextSchema = z
  .object({
    changedPaths: z.array(z.string()).default([]),
    labels: z.array(z.string()).default([]),
    risk: RiskLevelSchema,
  })
  .strict();
export type RoutingContext = z.infer<typeof RoutingContextSchema>;
export type RoutingContextInput = z.input<typeof RoutingContextSchema>;

export const MandatoryEvaluationSchema = z
  .object({
    agentKey: z.string().min(1),
    mandatory: z.boolean(),
    reasons: z.array(z.string()),
    condition: MandatoryWhenSchema,
  })
  .strict();
export type MandatoryEvaluation = z.infer<typeof MandatoryEvaluationSchema>;

/**
 * A complete, self-contained routing record: the normalized context, the
 * normalized condition for every agent and the deterministic verdict. A retry
 * over the same inputs produces the same record.
 */
export const RoutingDecisionSchema = z
  .object({
    context: RoutingContextSchema,
    mandatoryAgents: z.array(z.string().min(1)),
    optionalAgents: z.array(z.string().min(1)),
    evaluations: z.array(MandatoryEvaluationSchema),
  })
  .strict();
export type RoutingDecision = z.infer<typeof RoutingDecisionSchema>;

/**
 * Default agent key for the security review. Policies may override it for a
 * different specialist catalog, but the behavior is keyed, not hard-coded into the
 * condition evaluator.
 */
export const DEFAULT_SECURITY_REVIEWER_AGENT = 'security-reviewer';

/**
 * Paths that count as documentation-only. The default is deliberately
 * extension/name based rather than treating every file under `docs/` as
 * documentation, so code or configuration placed there cannot silently skip the
 * security review.
 */
export const DOCS_ONLY_PATTERNS = [
  '**/*.md',
  '**/*.mdx',
  '**/*.markdown',
  '**/*.rst',
  '**/*.txt',
  'README*',
  'LICENSE*',
  'CHANGELOG*',
  'CONTRIBUTING*',
  'SECURITY*',
  'CODE_OF_CONDUCT*',
] as const;

export interface DocsOnlySecurityPolicy {
  /** Agent key whose mandatory evaluation is skipped for docs-only changes. */
  readonly securityReviewerAgent?: string;
  /** Policy-mandated agents; the security reviewer here forces the review. */
  readonly mandatoryAgents?: readonly string[];
}

/**
 * True only when there is at least one changed path and every changed path is
 * documentation. Unknown/empty path lists fail closed and keep the security review.
 */
export function isDocsOnlyChange(changedPaths: readonly string[]): boolean {
  const paths = changedPaths.map(normalizePath).filter((path) => path.length > 0);
  return (
    paths.length > 0 &&
    paths.every((path) =>
      DOCS_ONLY_PATTERNS.some((pattern) => matchesRepositoryPath(pattern, path)),
    )
  );
}

/**
 * Apply the docs-only default to a routing decision. When every changed path is
 * documentation, a mandatory security-reviewer evaluation becomes optional with the
 * reason `docs-only change`. If the policy lists that agent in `mandatoryAgents`,
 * the evaluation is left untouched so policy can force the review.
 */
export function applyDocsOnlySecuritySkip(
  decision: RoutingDecision,
  policy: DocsOnlySecurityPolicy = {},
): RoutingDecision {
  const securityAgent = policy.securityReviewerAgent ?? DEFAULT_SECURITY_REVIEWER_AGENT;
  if (!isDocsOnlyChange(decision.context.changedPaths)) {
    return decision;
  }
  if ((policy.mandatoryAgents ?? []).includes(securityAgent)) {
    return decision;
  }

  const index = decision.evaluations.findIndex(
    (evaluation) => evaluation.agentKey === securityAgent,
  );
  if (index < 0 || !decision.evaluations[index]!.mandatory) {
    return decision;
  }

  const evaluations = decision.evaluations.map((evaluation, evaluationIndex) =>
    evaluationIndex === index
      ? { ...evaluation, mandatory: false, reasons: ['docs-only change'] }
      : evaluation,
  );

  return RoutingDecisionSchema.parse({
    ...decision,
    mandatoryAgents: decision.mandatoryAgents.filter((agent) => agent !== securityAgent),
    optionalAgents: [...new Set([...decision.optionalAgents, securityAgent])].sort(),
    evaluations,
  });
}

export interface MandatoryWhenDecision {
  readonly mandatory: boolean;
  readonly reasons: readonly string[];
}

function normalizePath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\.\//, '');
}

function normalizeCondition(condition: MandatoryWhenInput): MandatoryWhen {
  const parsed = MandatoryWhenSchema.parse(condition);
  const normalized: MandatoryWhen = {
    paths: [...new Set(parsed.paths)].sort(),
    labels: [...new Set(parsed.labels)].sort(),
  };
  if (parsed.minimumRisk !== undefined) {
    normalized.minimumRisk = parsed.minimumRisk;
  }
  return MandatoryWhenSchema.parse(normalized);
}

function normalizeContext(context: RoutingContextInput): RoutingContext {
  const parsed = RoutingContextSchema.parse(context);
  return RoutingContextSchema.parse({
    changedPaths: [...new Set(parsed.changedPaths.map(normalizePath))].sort(),
    labels: [...new Set(parsed.labels)].sort(),
    risk: parsed.risk,
  });
}

/** Match one path segment against `*` (any characters) and `?` (one code point). */
function matchSegment(pattern: string, segment: string): boolean {
  const characters = Array.from(segment);
  let previous = new Array<boolean>(characters.length + 1).fill(false);
  previous[0] = true;

  for (const character of pattern) {
    const current = new Array<boolean>(characters.length + 1).fill(false);
    if (character === '*') {
      current[0] = previous[0] === true;
      for (let index = 1; index <= characters.length; index += 1) {
        current[index] = previous[index] === true || current[index - 1] === true;
      }
    } else {
      for (let index = 1; index <= characters.length; index += 1) {
        current[index] =
          previous[index - 1] === true &&
          (character === '?' || character === characters[index - 1]);
      }
    }
    previous = current;
  }

  return previous[characters.length] === true;
}

function matchSegments(
  patterns: readonly string[],
  segments: readonly string[],
  patternIndex: number,
  segmentIndex: number,
  memo: Map<string, boolean>,
): boolean {
  const key = `${patternIndex}:${segmentIndex}`;
  const cached = memo.get(key);
  if (cached !== undefined) {
    return cached;
  }

  let matched: boolean;
  if (patternIndex === patterns.length) {
    matched = segmentIndex === segments.length;
  } else if (patterns[patternIndex] === '**') {
    matched =
      matchSegments(patterns, segments, patternIndex + 1, segmentIndex, memo) ||
      (segmentIndex < segments.length &&
        matchSegments(patterns, segments, patternIndex, segmentIndex + 1, memo));
  } else {
    matched =
      segmentIndex < segments.length &&
      matchSegment(patterns[patternIndex]!, segments[segmentIndex]!) &&
      matchSegments(patterns, segments, patternIndex + 1, segmentIndex + 1, memo);
  }

  memo.set(key, matched);
  return matched;
}

/**
 * Match a repository-relative path against a policy glob. `*` and `?` match
 * within one segment; `**` as a whole segment spans zero or more segments.
 * Matching is case-sensitive and anchored to the whole path.
 */
export function matchesRepositoryPath(pattern: string, path: string): boolean {
  const parsedPattern = RepositoryPathPatternSchema.parse(pattern);
  const patternSegments = normalizePath(parsedPattern)
    .split('/')
    .filter((segment) => segment.length > 0);
  const pathSegments = normalizePath(path)
    .split('/')
    .filter((segment) => segment.length > 0);

  if (patternSegments.length === 0 || pathSegments.length === 0) {
    return false;
  }

  return matchSegments(patternSegments, pathSegments, 0, 0, new Map());
}

/**
 * Evaluate one `mandatory_when` condition. The result is deterministic: the
 * reasons are sorted and deduplicated, and the verdict depends only on the
 * normalized condition and context.
 */
export function evaluateMandatoryWhen(
  condition: MandatoryWhenInput,
  context: RoutingContextInput,
): MandatoryWhenDecision {
  const parsedCondition = normalizeCondition(condition);
  const parsedContext = normalizeContext(context);

  const hasPathConstraint = parsedCondition.paths.length > 0;
  const hasLabelConstraint = parsedCondition.labels.length > 0;
  const hasRiskConstraint = parsedCondition.minimumRisk !== undefined;

  if (!hasPathConstraint && !hasLabelConstraint && !hasRiskConstraint) {
    return { mandatory: true, reasons: ['unconditional'] };
  }

  const reasons: string[] = [];

  if (hasPathConstraint) {
    const matchingPatterns = parsedCondition.paths.filter((pattern) =>
      parsedContext.changedPaths.some((path) => matchesRepositoryPath(pattern, path)),
    );
    if (matchingPatterns.length === 0) {
      return { mandatory: false, reasons: ['no changed path matched'] };
    }
    reasons.push(...matchingPatterns.map((pattern) => `path:${pattern}`));
  }

  if (hasLabelConstraint) {
    const matchingLabels = parsedCondition.labels.filter((label) =>
      parsedContext.labels.includes(label),
    );
    if (matchingLabels.length === 0) {
      return { mandatory: false, reasons: ['no label matched'] };
    }
    reasons.push(...matchingLabels.map((label) => `label:${label}`));
  }

  if (hasRiskConstraint) {
    const minimumRisk = parsedCondition.minimumRisk!;
    if (RISK_RANK[parsedContext.risk] < RISK_RANK[minimumRisk]) {
      return {
        mandatory: false,
        reasons: [`risk ${parsedContext.risk} is below ${minimumRisk}`],
      };
    }
    reasons.push(`risk:${parsedContext.risk}>=${minimumRisk}`);
  }

  return { mandatory: true, reasons: [...new Set(reasons)].sort() };
}

/**
 * Evaluate every agent condition and record the normalized inputs, the verdict
 * for each agent and the aggregate mandatory/optional lists. Agent keys,
 * reasons and context arrays are sorted so object insertion order cannot
 * change the record. Docs-only changes then skip a mandatory security review
 * unless the policy's `mandatoryAgents` includes it; the skip is recorded on
 * the evaluation with the reason `docs-only change`.
 */
export function buildRoutingDecision(
  conditions: Readonly<Record<string, MandatoryWhenInput>>,
  context: RoutingContextInput,
  policy: DocsOnlySecurityPolicy = {},
): RoutingDecision {
  const parsedConditions = z.record(z.string().min(1), MandatoryWhenSchema).parse(conditions);
  const parsedContext = normalizeContext(context);

  const evaluations = Object.keys(parsedConditions)
    .sort()
    .map((agentKey) => {
      const condition = normalizeCondition(parsedConditions[agentKey]!);
      const decision = evaluateMandatoryWhen(condition, parsedContext);
      return {
        agentKey,
        mandatory: decision.mandatory,
        reasons: [...decision.reasons].sort(),
        condition,
      };
    });

  const decision = RoutingDecisionSchema.parse({
    context: parsedContext,
    mandatoryAgents: evaluations
      .filter((evaluation) => evaluation.mandatory)
      .map((evaluation) => evaluation.agentKey),
    optionalAgents: evaluations
      .filter((evaluation) => !evaluation.mandatory)
      .map((evaluation) => evaluation.agentKey),
    evaluations,
  });

  return applyDocsOnlySecuritySkip(decision, policy);
}

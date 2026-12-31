/** Bounded offline comparison of normalized prompt template segments and token estimates. */
export const MODEL_TEMPLATE_BUDGET_EXPANSION_VERSION = '1.0.0';

export type ModelTemplateSegment =
  | { readonly kind: 'binding'; readonly name: string }
  | { readonly kind: 'literal'; readonly tokenEstimate?: number };

export interface ModelTemplate {
  readonly templateId: string;
  readonly segments: readonly ModelTemplateSegment[];
}

export interface ModelTemplateBindingEstimate {
  readonly templateId: string;
  readonly name: string;
  readonly tokens: number;
}

export interface ModelTemplateBudgetInput {
  readonly before: readonly ModelTemplate[];
  readonly after: readonly ModelTemplate[];
  /** One caller supplied estimate per template and binding name. */
  readonly estimates: readonly ModelTemplateBindingEstimate[];
  readonly budget: number;
}

export interface ModelTemplateBindingDelta {
  readonly name: string;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly countDelta: number;
  readonly beforeTokens: number | null;
  readonly afterTokens: number | null;
  readonly tokenDelta: number | null;
}

export interface ModelTemplateBudgetComparison {
  readonly templateId: string;
  readonly orderChanged: boolean;
  readonly bindings: readonly ModelTemplateBindingDelta[];
  readonly literals: {
    readonly beforeTokens: number | null;
    readonly afterTokens: number | null;
    readonly tokenDelta: number | null;
  };
  readonly beforeTotal: number | null;
  readonly afterTotal: number | null;
  readonly budgetCrossing: 'crossed' | 'uncrossed' | 'none' | 'unknown';
  readonly evidenceLevel: 'model_inferred';
}

export interface ModelTemplateBudgetExpansionResult {
  readonly validatorVersion: typeof MODEL_TEMPLATE_BUDGET_EXPANSION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly ModelTemplateBudgetComparison[];
  readonly diagnostics: readonly {
    readonly code: 'inconclusive';
    readonly evidenceLevel: 'model_inferred';
  }[];
}

const MAX_TEMPLATES = 1_000;
const MAX_SEGMENTS = 10_000;
const MAX_ESTIMATES = 10_000;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const inconclusive = (): ModelTemplateBudgetExpansionResult => ({
  validatorVersion: MODEL_TEMPLATE_BUDGET_EXPANSION_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  comparisons: [],
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
});

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function readTemplates(value: unknown): Map<string, readonly ModelTemplateSegment[]> | null {
  if (!Array.isArray(value) || value.length > MAX_TEMPLATES) return null;
  const result = new Map<string, readonly ModelTemplateSegment[]>();
  let segmentCount = 0;
  for (const item of value) {
    if (
      !object(item) ||
      typeof item.templateId !== 'string' ||
      !NAME.test(item.templateId) ||
      !Array.isArray(item.segments)
    )
      return null;
    if (result.has(item.templateId)) return null;
    segmentCount += item.segments.length;
    if (segmentCount > MAX_SEGMENTS) return null;
    const segments: ModelTemplateSegment[] = [];
    for (const segment of item.segments) {
      if (!object(segment)) return null;
      if (
        segment.kind === 'binding' &&
        typeof segment.name === 'string' &&
        NAME.test(segment.name)
      ) {
        segments.push({ kind: 'binding', name: segment.name });
      } else if (
        segment.kind === 'literal' &&
        (segment.tokenEstimate === undefined || validInteger(segment.tokenEstimate))
      ) {
        segments.push(
          segment.tokenEstimate === undefined
            ? { kind: 'literal' }
            : { kind: 'literal', tokenEstimate: segment.tokenEstimate },
        );
      } else return null;
    }
    result.set(item.templateId, segments);
  }
  return result;
}

function add(a: number, b: number): number | null {
  const total = a + b;
  return Number.isSafeInteger(total) ? total : null;
}

function segmentKey(segments: readonly ModelTemplateSegment[]): string {
  return JSON.stringify(
    segments.map((segment) =>
      segment.kind === 'binding' ? ['binding', segment.name] : ['literal'],
    ),
  );
}

/** Compares normalized ordered segments without retaining or returning prompt content. */
export function compareModelTemplateBudgetExpansion(
  input: ModelTemplateBudgetInput,
): ModelTemplateBudgetExpansionResult {
  if (
    !object(input) ||
    !validInteger(input.budget) ||
    !Array.isArray(input.estimates) ||
    input.estimates.length > MAX_ESTIMATES
  )
    return inconclusive();
  const before = readTemplates(input.before);
  const after = readTemplates(input.after);
  if (!before || !after) return inconclusive();
  const estimates = new Map<string, number>();
  for (const estimate of input.estimates) {
    if (
      !object(estimate) ||
      typeof estimate.templateId !== 'string' ||
      !NAME.test(estimate.templateId) ||
      typeof estimate.name !== 'string' ||
      !NAME.test(estimate.name) ||
      !validInteger(estimate.tokens)
    )
      return inconclusive();
    const key = JSON.stringify([estimate.templateId, estimate.name]);
    if (estimates.has(key)) return inconclusive();
    estimates.set(key, estimate.tokens);
  }

  const comparisons: ModelTemplateBudgetComparison[] = [];
  const templateIds = [...new Set([...before.keys(), ...after.keys()])].sort(compare);
  for (const templateId of templateIds) {
    const oldSegments = before.get(templateId) ?? [];
    const newSegments = after.get(templateId) ?? [];
    const oldCounts = new Map<string, number>();
    const newCounts = new Map<string, number>();
    let oldLiteral: number | null = 0;
    let newLiteral: number | null = 0;
    for (const segment of oldSegments) {
      if (segment.kind === 'binding')
        oldCounts.set(segment.name, (oldCounts.get(segment.name) ?? 0) + 1);
      else if (segment.tokenEstimate === undefined) oldLiteral = null;
      else if (oldLiteral !== null) oldLiteral = add(oldLiteral, segment.tokenEstimate);
    }
    for (const segment of newSegments) {
      if (segment.kind === 'binding')
        newCounts.set(segment.name, (newCounts.get(segment.name) ?? 0) + 1);
      else if (segment.tokenEstimate === undefined) newLiteral = null;
      else if (newLiteral !== null) newLiteral = add(newLiteral, segment.tokenEstimate);
    }
    if (
      oldLiteral === null &&
      oldSegments
        .filter((s) => s.kind === 'literal' && s.tokenEstimate !== undefined)
        .reduce((sum, s) => sum + (s.kind === 'literal' ? (s.tokenEstimate ?? 0) : 0), 0) >
        Number.MAX_SAFE_INTEGER
    )
      return inconclusive();
    if (
      newLiteral === null &&
      newSegments
        .filter((s) => s.kind === 'literal' && s.tokenEstimate !== undefined)
        .reduce((sum, s) => sum + (s.kind === 'literal' ? (s.tokenEstimate ?? 0) : 0), 0) >
        Number.MAX_SAFE_INTEGER
    )
      return inconclusive();

    let oldTotal = oldLiteral;
    let newTotal = newLiteral;
    const names = [...new Set([...oldCounts.keys(), ...newCounts.keys()])].sort(compare);
    const bindings: ModelTemplateBindingDelta[] = [];
    for (const name of names) {
      const oldCount = oldCounts.get(name) ?? 0;
      const newCount = newCounts.get(name) ?? 0;
      const estimate = estimates.get(JSON.stringify([templateId, name]));
      const oldTokens = oldCount === 0 ? 0 : estimate === undefined ? null : estimate * oldCount;
      const newTokens = newCount === 0 ? 0 : estimate === undefined ? null : estimate * newCount;
      if (
        (oldTokens !== null && !Number.isSafeInteger(oldTokens)) ||
        (newTokens !== null && !Number.isSafeInteger(newTokens))
      )
        return inconclusive();
      bindings.push({
        name,
        beforeCount: oldCount,
        afterCount: newCount,
        countDelta: newCount - oldCount,
        beforeTokens: oldTokens,
        afterTokens: newTokens,
        tokenDelta: oldTokens === null || newTokens === null ? null : newTokens - oldTokens,
      });
      if (oldTotal !== null) oldTotal = oldTokens === null ? null : add(oldTotal, oldTokens);
      if (newTotal !== null) newTotal = newTokens === null ? null : add(newTotal, newTokens);
      if (
        (oldTokens !== null && oldTotal === null && oldLiteral !== null) ||
        (newTokens !== null && newTotal === null && newLiteral !== null)
      )
        return inconclusive();
    }
    const literalDelta =
      oldLiteral === null || newLiteral === null ? null : newLiteral - oldLiteral;
    comparisons.push({
      templateId,
      orderChanged: segmentKey(oldSegments) !== segmentKey(newSegments),
      bindings,
      literals: { beforeTokens: oldLiteral, afterTokens: newLiteral, tokenDelta: literalDelta },
      beforeTotal: oldTotal,
      afterTotal: newTotal,
      budgetCrossing:
        oldTotal === null || newTotal === null
          ? 'unknown'
          : oldTotal <= input.budget && newTotal > input.budget
            ? 'crossed'
            : oldTotal > input.budget && newTotal <= input.budget
              ? 'uncrossed'
              : 'none',
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: MODEL_TEMPLATE_BUDGET_EXPANSION_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    comparisons,
    diagnostics: [],
  };
}

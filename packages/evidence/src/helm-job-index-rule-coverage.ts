import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Location = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmJobIndexRuleCoverageDocument {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly completionMode?: unknown;
  readonly completions?: unknown;
  readonly successPolicy?: unknown;
  readonly requiredCompletionIndexes?: unknown;
}

interface Interval {
  readonly start: number;
  readonly end: number;
}
const LIMIT = 10000;
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const key = (path: string, index: number) => JSON.stringify([path, index]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Parses comma separated nonnegative indexes and inclusive ascending ranges. */
function parseRanges(value: unknown): Interval[] | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return undefined;
  const ranges: Interval[] = [];
  for (const part of value.split(',')) {
    const match = /^(0|[1-9][0-9]*)(?:-(0|[1-9][0-9]*))?$/.exec(part);
    if (!match) return undefined;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return undefined;
    ranges.push({ start, end });
  }
  return ranges;
}

function merge(ranges: readonly Interval[]): Interval[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const result: Interval[] = [];
  for (const range of sorted) {
    const last = result[result.length - 1];
    if (last && range.start <= last.end + 1)
      result[result.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    else result.push(range);
  }
  return result;
}

function size(ranges: readonly Interval[]): number {
  return ranges.reduce((sum, range) => sum + range.end - range.start + 1, 0);
}

function firstOutside(required: Interval, allowed: readonly Interval[]): number | undefined {
  let candidate = required.start;
  for (const range of allowed) {
    if (range.end < candidate) continue;
    if (range.start > candidate) return candidate;
    candidate = range.end + 1;
    if (candidate > required.end) return undefined;
  }
  return candidate <= required.end ? candidate : undefined;
}

/** Selects the lowest feasible indexes without expanding potentially huge ranges. */
function select(ranges: readonly Interval[], count: number, excluded: number): string | undefined {
  if (!Number.isSafeInteger(count) || count < 1) return undefined;
  const available: Interval[] = [];
  for (const range of ranges) {
    if (excluded < range.start || excluded > range.end) available.push(range);
    else {
      if (range.start < excluded) available.push({ start: range.start, end: excluded - 1 });
      if (excluded < range.end) available.push({ start: excluded + 1, end: range.end });
    }
  }
  if (size(available) < count) return undefined;
  const selected: Interval[] = [];
  let remaining = count;
  for (const range of available) {
    const take = Math.min(remaining, range.end - range.start + 1);
    selected.push({ start: range.start, end: range.start + take - 1 });
    remaining -= take;
    if (remaining === 0) break;
  }
  return selected
    .map(({ start, end }) => (start === end ? `${start}` : `${start}-${end}`))
    .join(',');
}

/** Finds an Indexed Job success rule that can succeed while omitting a required index. */
export function inspectHelmJobIndexRuleCoverage(input: {
  readonly inventory: InventoryInput;
  readonly documents: readonly HelmJobIndexRuleCoverageDocument[];
}) {
  if (!input || !Array.isArray(input.documents) || input.documents.length > LIMIT)
    throw new Error('invalid normalized input');
  const documents = new Map<string, HelmJobIndexRuleCoverageDocument>();
  for (const document of input.documents) {
    if (
      !document ||
      !validPath(document.templatePath) ||
      !Number.isSafeInteger(document.documentIndex) ||
      document.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const id = key(document.templatePath, document.documentIndex);
    if (documents.has(id)) throw new Error('invalid normalized input');
    documents.set(id, document);
  }

  const projection = projectHelmRenderInventory(input.inventory);
  const base = {
    findings: [] as {
      readonly location: Location;
      readonly namespace?: string;
      readonly requiredIndex: number;
      readonly witness: { readonly ruleIndex: number; readonly selectedIndexes: string };
    }[],
    unresolved: [] as { readonly code: string; readonly location?: Location }[],
    validationDiagnostics: projection.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
  if (projection.completeness !== 'complete')
    return { ...base, unresolved: [{ code: 'render-unavailable' }] };

  for (const resource of projection.resources) {
    if (resource.apiVersion !== 'batch/v1' || resource.kind !== 'Job') continue;
    const source = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    const document = documents.get(key(source.templatePath, source.documentIndex));
    if (!document || document.completionMode !== 'Indexed') continue;
    const unresolved = (code: string) => base.unresolved.push({ code, location: source });
    if (!Number.isSafeInteger(document.completions) || (document.completions as number) < 1) {
      unresolved('invalid-or-missing-completions');
      continue;
    }
    const completions = document.completions as number;
    const required = parseRanges(document.requiredCompletionIndexes);
    if (!required || required.some((range) => range.end >= completions)) {
      unresolved('invalid-or-missing-required-indexes');
      continue;
    }
    const rules = isRecord(document.successPolicy) ? document.successPolicy.rules : undefined;
    if (!Array.isArray(rules) || rules.length === 0 || rules.length > LIMIT) {
      unresolved('missing-or-invalid-rules');
      continue;
    }

    let witness: { ruleIndex: number; requiredIndex: number; selectedIndexes: string } | undefined;
    const requiredIndexes = merge(required);
    for (const requiredRange of requiredIndexes) {
      for (let ruleIndex = 0; ruleIndex < rules.length && !witness; ruleIndex++) {
        const rule = rules[ruleIndex];
        if (!isRecord(rule)) continue;
        const explicit = rule.succeededIndexes !== undefined;
        const indexes = explicit
          ? parseRanges(rule.succeededIndexes)
          : [{ start: 0, end: completions - 1 }];
        if (!indexes || indexes.some((range) => range.end >= completions)) continue;
        const allowed = merge(indexes);
        const countValue = rule.succeededCount;
        if (
          countValue !== undefined &&
          (!Number.isSafeInteger(countValue) || (countValue as number) < 1)
        )
          continue;
        const count = countValue === undefined ? size(allowed) : (countValue as number);
        if (count > size(allowed)) continue;
        const requiredIndex =
          countValue === undefined ? firstOutside(requiredRange, allowed) : requiredRange.start;
        if (requiredIndex === undefined) continue;
        const selectedIndexes = select(allowed, count, requiredIndex);
        if (selectedIndexes) witness = { ruleIndex, requiredIndex, selectedIndexes };
      }
    }
    if (witness)
      base.findings.push({
        location: source,
        ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        requiredIndex: witness.requiredIndex,
        witness: { ruleIndex: witness.ruleIndex, selectedIndexes: witness.selectedIndexes },
      });
  }
  return base;
}

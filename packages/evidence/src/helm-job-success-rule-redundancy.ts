import {
  inspectHelmJobSuccessPolicyFit,
  type HelmJobSuccessPolicyDocument,
} from './helm-job-success-policy-fit.js';
import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Location = { readonly templatePath: string; readonly documentIndex: number };

const LIMIT = 10000;
const key = (path: string, index: number) => JSON.stringify([path, index]);
const location = (templatePath: string, documentIndex: number): Location => ({
  templatePath,
  documentIndex,
});

interface Interval {
  readonly start: number;
  readonly end: number;
}

interface NormalizedRule {
  readonly ruleIndex: number;
  readonly intervals: readonly Interval[];
  readonly indexCount: bigint;
  readonly requiredCount: bigint;
}

export interface HelmJobSuccessRuleRedundancyProof {
  readonly location: Location;
  readonly earlierRuleIndex: number;
  readonly laterRuleIndex: number;
  readonly earlierRequiredCount: number;
  readonly laterRequiredCount: number;
  readonly earlierIndexCount: number;
  readonly laterIndexCount: number;
  readonly overlapCount: number;
  readonly earlierOnlyCount: number;
  readonly laterOnlyCount: number;
  readonly forcedOverlapCount: number;
}

/** Parses comma separated nonnegative indexes and inclusive ascending ranges. */
function parseIndexSet(value: unknown): Interval[] | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return undefined;
  const intervals: Interval[] = [];
  for (const part of value.split(',')) {
    const match = /^(0|[1-9][0-9]*)(?:-(0|[1-9][0-9]*))?$/.exec(part);
    if (!match) return undefined;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return undefined;
    intervals.push({ start, end });
  }
  return intervals;
}

function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: Interval[] = [];
  let start = sorted[0]!.start;
  let end = sorted[0]!.end;
  for (let i = 1; i < sorted.length; i += 1) {
    const interval = sorted[i]!;
    if (BigInt(interval.start) <= BigInt(end) + 1n) {
      end = Math.max(end, interval.end);
    } else {
      merged.push({ start, end });
      start = interval.start;
      end = interval.end;
    }
  }
  merged.push({ start, end });
  return merged;
}

function intervalCardinality(intervals: readonly Interval[]): bigint {
  let total = 0n;
  for (const interval of intervals) {
    total += BigInt(interval.end) - BigInt(interval.start) + 1n;
  }
  return total;
}

function overlapCardinality(left: readonly Interval[], right: readonly Interval[]): bigint {
  let total = 0n;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left[i]!;
    const b = right[j]!;
    const start = Math.max(a.start, b.start);
    const end = Math.min(a.end, b.end);
    if (start <= end) {
      total += BigInt(end) - BigInt(start) + 1n;
    }
    if (a.end < b.end) i += 1;
    else j += 1;
  }
  return total;
}

function normalizeRule(
  rule: unknown,
  ruleIndex: number,
  completions: number,
): NormalizedRule | undefined {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return undefined;
  const record = rule as Record<string, unknown>;
  const hasIndexes = record.succeededIndexes !== undefined;
  let intervals: Interval[];
  if (hasIndexes) {
    const parsed = parseIndexSet(record.succeededIndexes);
    if (!parsed) return undefined;
    intervals = mergeIntervals(parsed);
    if (intervals.some((interval) => interval.end >= completions)) return undefined;
  } else {
    intervals = [{ start: 0, end: completions - 1 }];
  }

  const count = record.succeededCount;
  if (count !== undefined && (!Number.isSafeInteger(count) || (count as number) < 1)) {
    return undefined;
  }
  if (!hasIndexes && count === undefined) return undefined;

  const indexCount = intervalCardinality(intervals);
  const requiredCount = count === undefined ? indexCount : BigInt(count as number);
  if (requiredCount > indexCount) return undefined;

  return { ruleIndex, intervals, indexCount, requiredCount };
}

/**
 * Identifies rendered Indexed Job success rules whose every satisfying index set
 * already satisfies an earlier valid rule in the same Job.
 */
export function inspectHelmJobSuccessRuleRedundancy(input: {
  readonly inventory: InventoryInput;
  readonly documents: readonly HelmJobSuccessPolicyDocument[];
}) {
  const fit = inspectHelmJobSuccessPolicyFit(input);
  const projection = projectHelmRenderInventory(input.inventory);
  if (projection.completeness !== 'complete') {
    return {
      redundantRules: [] as HelmJobSuccessRuleRedundancyProof[],
      unresolved: fit.unresolved,
      validationDiagnostics: projection.diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const documents = new Map<string, HelmJobSuccessPolicyDocument>();
  for (const document of input.documents) {
    documents.set(key(document.templatePath, document.documentIndex), document);
  }

  const jobs = projection.resources.filter(
    (resource) => resource.apiVersion === 'batch/v1' && resource.kind === 'Job',
  );
  const redundantRules: HelmJobSuccessRuleRedundancyProof[] = [];

  for (const resource of jobs) {
    const source = location(resource.source.templatePath, resource.source.documentIndex);
    const document = documents.get(key(source.templatePath, source.documentIndex));
    if (!document || document.completionMode !== 'Indexed') continue;
    const completions = document.completions;
    if (!Number.isSafeInteger(completions) || (completions as number) < 1) continue;
    const policy = document.successPolicy;
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) continue;
    const rules = (policy as Record<string, unknown>).rules;
    if (!Array.isArray(rules) || rules.length === 0 || rules.length > LIMIT) continue;

    const validRules: NormalizedRule[] = [];
    for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
      const normalized = normalizeRule(rules[ruleIndex], ruleIndex, completions as number);
      if (!normalized) continue;

      for (const earlier of validRules) {
        const overlap = overlapCardinality(earlier.intervals, normalized.intervals);
        const laterOnly = normalized.indexCount - overlap;
        const forcedOverlap =
          normalized.requiredCount > laterOnly ? normalized.requiredCount - laterOnly : 0n;
        if (forcedOverlap >= earlier.requiredCount) {
          redundantRules.push({
            location: source,
            earlierRuleIndex: earlier.ruleIndex,
            laterRuleIndex: normalized.ruleIndex,
            earlierRequiredCount: Number(earlier.requiredCount),
            laterRequiredCount: Number(normalized.requiredCount),
            earlierIndexCount: Number(earlier.indexCount),
            laterIndexCount: Number(normalized.indexCount),
            overlapCount: Number(overlap),
            earlierOnlyCount: Number(earlier.indexCount - overlap),
            laterOnlyCount: Number(laterOnly),
            forcedOverlapCount: Number(forcedOverlap),
          });
          break;
        }
      }

      validRules.push(normalized);
    }
  }

  return {
    redundantRules,
    unresolved: fit.unresolved,
    validationDiagnostics: projection.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

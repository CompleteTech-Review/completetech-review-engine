import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Location = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmJobSuccessPolicyDocument {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly completionMode?: unknown;
  readonly completions?: unknown;
  readonly successPolicy?: unknown;
}

const LIMIT = 10000;
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const key = (path: string, index: number) => JSON.stringify([path, index]);
const location = (templatePath: string, documentIndex: number): Location => ({
  templatePath,
  documentIndex,
});

interface Interval {
  readonly start: number;
  readonly end: number;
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

function cardinality(intervals: readonly Interval[]): number {
  const sorted = [...intervals].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  let total = 0;
  let start = sorted[0]!.start;
  let end = sorted[0]!.end;
  for (const interval of sorted.slice(1)) {
    if (interval.start <= end + 1) end = Math.max(end, interval.end);
    else {
      total += end - start + 1;
      start = interval.start;
      end = interval.end;
    }
  }
  return total + end - start + 1;
}

/** Checks explicit normalized successPolicy rules against rendered Indexed Jobs. */
export function inspectHelmJobSuccessPolicyFit(input: {
  readonly inventory: InventoryInput;
  readonly documents: readonly HelmJobSuccessPolicyDocument[];
}) {
  if (!input || !Array.isArray(input.documents) || input.documents.length > LIMIT)
    throw new Error('invalid normalized input');
  const documents = new Map<string, HelmJobSuccessPolicyDocument>();
  for (const document of input.documents) {
    if (
      !document ||
      !pathValid(document.templatePath) ||
      !Number.isSafeInteger(document.documentIndex) ||
      document.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const docKey = key(document.templatePath, document.documentIndex);
    if (documents.has(docKey)) throw new Error('invalid normalized input');
    documents.set(docKey, document);
  }

  const projection = projectHelmRenderInventory(input.inventory);
  if (projection.completeness !== 'complete')
    return {
      ruleIssues: [],
      unresolved: [{ code: 'render-unavailable' as const }],
      ruleAssessments: [],
      overall: [],
      validationDiagnostics: projection.diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };

  const jobs = projection.resources.filter(
    (resource) => resource.apiVersion === 'batch/v1' && resource.kind === 'Job',
  );
  const ruleIssues: {
    readonly code: 'index-outside-completions' | 'succeeded-count-unattainable';
    readonly location: Location;
    readonly ruleIndex: number;
  }[] = [];
  const unresolved: {
    readonly code: string;
    readonly location?: Location;
    readonly ruleIndex?: number;
  }[] = [];
  const ruleAssessments: {
    readonly location: Location;
    readonly ruleIndex: number;
    readonly status: 'feasible' | 'infeasible' | 'unknown';
  }[] = [];
  const overall: {
    readonly location: Location;
    readonly status: 'feasible' | 'infeasible' | 'unknown';
  }[] = [];

  for (const resource of jobs) {
    const source = location(resource.source.templatePath, resource.source.documentIndex);
    const document = documents.get(key(source.templatePath, source.documentIndex));
    if (!document || document.completionMode !== 'Indexed') continue;
    const completions = document.completions;
    if (!Number.isSafeInteger(completions) || (completions as number) < 1) {
      unresolved.push({ code: 'invalid-or-missing-completions', location: source });
      overall.push({ location: source, status: 'unknown' });
      continue;
    }
    const policy = document.successPolicy;
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
      unresolved.push({ code: 'missing-or-invalid-success-policy', location: source });
      overall.push({ location: source, status: 'unknown' });
      continue;
    }
    const rules = (policy as Record<string, unknown>).rules;
    if (!Array.isArray(rules) || rules.length === 0 || rules.length > LIMIT) {
      unresolved.push({ code: 'missing-or-invalid-rules', location: source });
      overall.push({ location: source, status: 'unknown' });
      continue;
    }

    const statuses: ('feasible' | 'infeasible' | 'unknown')[] = [];
    rules.forEach((rule, ruleIndex) => {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
        unresolved.push({ code: 'invalid-rule', location: source, ruleIndex });
        statuses.push('unknown');
        return;
      }
      const record = rule as Record<string, unknown>;
      const hasIndexes = record.succeededIndexes !== undefined;
      const indexes = hasIndexes ? parseIndexSet(record.succeededIndexes) : undefined;
      if (hasIndexes && !indexes) {
        unresolved.push({ code: 'unsupported-index-set', location: source, ruleIndex });
        statuses.push('unknown');
        return;
      }
      const count = record.succeededCount;
      if (count !== undefined && (!Number.isSafeInteger(count) || (count as number) < 1)) {
        unresolved.push({ code: 'invalid-succeeded-count', location: source, ruleIndex });
        statuses.push('unknown');
        return;
      }
      if (!hasIndexes && count === undefined) {
        unresolved.push({ code: 'empty-rule', location: source, ruleIndex });
        statuses.push('unknown');
        return;
      }
      let impossible = false;
      if (indexes) {
        if (indexes.some((interval) => interval.end >= (completions as number))) {
          ruleIssues.push({ code: 'index-outside-completions', location: source, ruleIndex });
          impossible = true;
        }
        if (count !== undefined && (count as number) > cardinality(indexes)) {
          ruleIssues.push({ code: 'succeeded-count-unattainable', location: source, ruleIndex });
          impossible = true;
        }
      } else if (count !== undefined && (count as number) > (completions as number)) {
        ruleIssues.push({ code: 'succeeded-count-unattainable', location: source, ruleIndex });
        impossible = true;
      }
      statuses.push(impossible ? 'infeasible' : 'feasible');
    });
    const status = statuses.includes('feasible')
      ? 'feasible'
      : statuses.includes('unknown')
        ? 'unknown'
        : 'infeasible';
    statuses.forEach((ruleStatus, ruleIndex) =>
      ruleAssessments.push({ location: source, ruleIndex, status: ruleStatus }),
    );
    overall.push({ location: source, status });
  }
  return {
    ruleIssues,
    unresolved,
    ruleAssessments,
    overall,
    validationDiagnostics: projection.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

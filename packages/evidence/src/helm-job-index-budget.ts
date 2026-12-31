export interface HelmJobIndexBudgetSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmJobIndexBudgetJob {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly spec: {
    readonly completionMode?: string;
    readonly completions?: number;
    readonly backoffLimitPerIndex?: number;
    readonly maxFailedIndexes?: number;
    readonly template?: { readonly spec?: { readonly restartPolicy?: string } };
  };
  readonly source: HelmJobIndexBudgetSource;
}

export type HelmJobIndexBudgetFindingCode =
  | 'max-failed-indexes-requires-backoff-limit-per-index'
  | 'indexed-budget-requires-indexed-completion-mode'
  | 'indexed-budget-requires-never-restart-policy'
  | 'indexed-budget-requires-explicit-completions'
  | 'max-failed-indexes-exceeds-completions'
  | 'unsupported-capability-profile';

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Checks declared relationships in caller-normalized rendered batch/v1 Job documents. */
export function reviewHelmJobIndexBudget(input: {
  readonly chart: { readonly name: string; readonly version: string };
  readonly renderRevision: string;
  readonly jobs: readonly HelmJobIndexBudgetJob[];
  readonly capabilities: {
    readonly backoffLimitPerIndex: boolean;
    readonly maxFailedIndexes: boolean;
  };
}) {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !Array.isArray(input.jobs) ||
    input.jobs.length > LIMIT ||
    !input.capabilities ||
    typeof input.capabilities.backoffLimitPerIndex !== 'boolean' ||
    typeof input.capabilities.maxFailedIndexes !== 'boolean'
  )
    throw new Error('invalid normalized input');

  const findings: {
    code: HelmJobIndexBudgetFindingCode;
    field: 'backoffLimitPerIndex' | 'maxFailedIndexes';
    apiVersion: string;
    kind: string;
    name: string;
    namespace?: string;
    source: HelmJobIndexBudgetSource;
    evidenceLevel: 'static_tool';
  }[] = [];
  const jobs = input.jobs.map((job) => {
    if (
      !job ||
      job.apiVersion !== 'batch/v1' ||
      job.kind !== 'Job' ||
      !identifier(job.name) ||
      (job.namespace !== undefined && !identifier(job.namespace)) ||
      !isRecord(job.spec) ||
      !job.source ||
      !validPath(job.source.templatePath) ||
      !Number.isSafeInteger(job.source.documentIndex) ||
      job.source.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const spec = job.spec;
    for (const field of ['backoffLimitPerIndex', 'maxFailedIndexes'] as const) {
      const value = spec[field];
      if (value !== undefined && (!Number.isSafeInteger(value) || (value as number) < 0))
        throw new Error('invalid normalized input');
    }
    if (
      spec.completions !== undefined &&
      (!Number.isSafeInteger(spec.completions) || spec.completions < 0)
    )
      throw new Error('invalid normalized input');
    if (spec.template !== undefined && !isRecord(spec.template))
      throw new Error('invalid normalized input');
    const templateSpec = spec.template?.spec;
    if (templateSpec !== undefined && !isRecord(templateSpec))
      throw new Error('invalid normalized input');
    const restartPolicy = templateSpec?.restartPolicy;
    if (restartPolicy !== undefined && !identifier(restartPolicy))
      throw new Error('invalid normalized input');

    const base = {
      apiVersion: job.apiVersion,
      kind: job.kind,
      name: job.name,
      ...(job.namespace === undefined ? {} : { namespace: job.namespace }),
      source: { templatePath: job.source.templatePath, documentIndex: job.source.documentIndex },
    };
    const hasBackoff = spec.backoffLimitPerIndex !== undefined;
    const hasMaxFailed = spec.maxFailedIndexes !== undefined;
    const fields = [
      ...(hasBackoff ? ['backoffLimitPerIndex' as const] : []),
      ...(hasMaxFailed ? ['maxFailedIndexes' as const] : []),
    ];
    const add = (
      code: HelmJobIndexBudgetFindingCode,
      field: 'backoffLimitPerIndex' | 'maxFailedIndexes',
    ) => findings.push({ code, field, ...base, evidenceLevel: 'static_tool' });

    if (hasMaxFailed && !hasBackoff)
      add('max-failed-indexes-requires-backoff-limit-per-index', 'maxFailedIndexes');
    for (const field of fields) {
      const supported = input.capabilities[field];
      if (!supported) add('unsupported-capability-profile', field);
      if (spec.completionMode !== 'Indexed')
        add('indexed-budget-requires-indexed-completion-mode', field);
      if (restartPolicy !== 'Never') add('indexed-budget-requires-never-restart-policy', field);
      if (spec.completions === undefined)
        add('indexed-budget-requires-explicit-completions', field);
    }
    if (hasMaxFailed && spec.completions !== undefined && spec.maxFailedIndexes! > spec.completions)
      add('max-failed-indexes-exceeds-completions', 'maxFailedIndexes');

    return {
      ...base,
      bounds: {
        ...(hasBackoff ? { backoffLimitPerIndex: spec.backoffLimitPerIndex } : {}),
        ...(hasMaxFailed ? { maxFailedIndexes: spec.maxFailedIndexes } : {}),
      },
      evidenceLevel: 'static_tool' as const,
    };
  });

  return {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    jobs,
    findings,
    evidenceCeiling: 'static_tool' as const,
  };
}

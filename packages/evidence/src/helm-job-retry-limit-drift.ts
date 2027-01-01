const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const identity = (workload: HelmJobRetryWorkload) =>
  JSON.stringify([workload.apiVersion, workload.kind, workload.namespace ?? null, workload.name]);
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface HelmJobRetryWorkload {
  readonly apiVersion: 'batch/v1';
  readonly kind: 'Job' | 'CronJob';
  readonly name: string;
  readonly namespace?: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  /** Explicitly decoded spec.backoffLimit (Job) or spec.jobTemplate.spec.backoffLimit (CronJob). */
  readonly backoffLimit?: number;
  /** Explicitly decoded per-index override; these semantics are not compared here. */
  readonly backoffLimitPerIndex?: number;
}

export interface HelmJobRetryRender {
  readonly completeness: 'complete' | 'incomplete' | 'failed';
  readonly workloads: readonly HelmJobRetryWorkload[];
}

export interface HelmJobRetryLimitDriftInput {
  readonly before: HelmJobRetryRender;
  readonly after: HelmJobRetryRender;
}

const validWorkload = (item: HelmJobRetryWorkload): boolean =>
  Boolean(
    item &&
    item.apiVersion === 'batch/v1' &&
    (item.kind === 'Job' || item.kind === 'CronJob') &&
    identifier(item.name) &&
    (item.namespace === undefined || identifier(item.namespace)) &&
    pathValid(item.templatePath) &&
    Number.isSafeInteger(item.documentIndex) &&
    item.documentIndex >= 0 &&
    (item.backoffLimit === undefined ||
      (Number.isSafeInteger(item.backoffLimit) && item.backoffLimit >= 0)) &&
    (item.backoffLimitPerIndex === undefined ||
      (Number.isSafeInteger(item.backoffLimitPerIndex) && item.backoffLimitPerIndex >= 0)),
  );

/** Compares explicit retry limits in decoded, offline batch/v1 Job and CronJob templates. */
export function compareHelmJobRetryLimitDrift(input: HelmJobRetryLimitDriftInput) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !['complete', 'incomplete', 'failed'].includes(input.before.completeness) ||
    !['complete', 'incomplete', 'failed'].includes(input.after.completeness) ||
    !Array.isArray(input.before.workloads) ||
    !Array.isArray(input.after.workloads) ||
    input.before.workloads.length > LIMIT ||
    input.after.workloads.length > LIMIT ||
    [...input.before.workloads, ...input.after.workloads].some((item) => !validWorkload(item))
  )
    throw new Error('invalid normalized input');

  const unavailableSides = (['before', 'after'] as const).filter(
    (side) => input[side].completeness !== 'complete',
  );
  if (unavailableSides.length > 0) {
    return {
      status: 'inconclusive' as const,
      findings: [] as const,
      diagnostics: unavailableSides.map((side) => ({
        code: 'render-unavailable' as const,
        side,
        evidenceLevel: 'static_tool' as const,
      })),
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const beforeByIdentity = new Map<string, HelmJobRetryWorkload>();
  const afterByIdentity = new Map<string, HelmJobRetryWorkload>();
  for (const workload of input.before.workloads) {
    const key = identity(workload);
    if (beforeByIdentity.has(key)) throw new Error('invalid normalized input');
    beforeByIdentity.set(key, workload);
  }
  for (const workload of input.after.workloads) {
    const key = identity(workload);
    if (afterByIdentity.has(key)) throw new Error('invalid normalized input');
    afterByIdentity.set(key, workload);
  }

  const findings = [];
  const diagnostics = [];
  const keys = [...beforeByIdentity.keys()]
    .filter((key) => afterByIdentity.has(key))
    .sort(compareStrings);
  for (const key of keys) {
    const before = beforeByIdentity.get(key)!;
    const after = afterByIdentity.get(key)!;
    if (before.backoffLimitPerIndex !== undefined || after.backoffLimitPerIndex !== undefined) {
      diagnostics.push({
        code: 'unsupported-per-index-semantics' as const,
        apiVersion: before.apiVersion,
        kind: before.kind,
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        before: { templatePath: before.templatePath, documentIndex: before.documentIndex },
        after: { templatePath: after.templatePath, documentIndex: after.documentIndex },
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (before.backoffLimit === undefined || after.backoffLimit === undefined) continue;
    if (after.backoffLimit < before.backoffLimit) {
      findings.push({
        code: 'backoff-limit-reduced' as const,
        apiVersion: before.apiVersion,
        kind: before.kind,
        name: before.name,
        ...(before.namespace === undefined ? {} : { namespace: before.namespace }),
        before: {
          value: before.backoffLimit,
          templatePath: before.templatePath,
          documentIndex: before.documentIndex,
        },
        after: {
          value: after.backoffLimit,
          templatePath: after.templatePath,
          documentIndex: after.documentIndex,
        },
        evidenceLevel: 'static_tool' as const,
      });
    }
  }

  return {
    status: 'complete' as const,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

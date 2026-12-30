/** Offline comparison of pinned retention path coverage projections. */
export const RETENTION_PATH_REGRESSIONS_VERSION = '1.0.0';
const RESULT_LIMIT = 10000;

export interface RetentionPathRegressionProjection {
  readonly repository: string;
  readonly revision: string;
  readonly inventoryComplete: boolean;
  readonly results: readonly {
    readonly repository: string;
    readonly revision: string;
    readonly asset: string;
    readonly retentionDeclaration: {
      readonly status: 'observed' | 'missing' | 'unknown';
      readonly declarationIds: readonly string[];
    };
    readonly deletionPath: {
      readonly status: 'observed' | 'missing' | 'unknown';
      readonly pathIds: readonly string[];
    };
    readonly source?: { readonly path: string; readonly line: number };
    readonly evidenceLevel: 'model_inferred';
  }[];
}

export interface RetentionPathRegression {
  readonly repository: string;
  readonly asset: string;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly lost: readonly ('retentionDeclaration' | 'deletionPath')[];
  readonly indeterminate: readonly ('retentionDeclaration' | 'deletionPath')[];
  readonly baseSource?: { readonly path: string; readonly line: number };
  readonly evidenceLevel: 'model_inferred';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown, max = 512): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split(/[/:]/).every((part) => part && part !== '.' && part !== '..');
const validSource = (value: unknown): boolean =>
  value === undefined ||
  (!!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    validId((value as { path?: unknown }).path, 10000) &&
    Number.isSafeInteger((value as { line?: unknown }).line) &&
    (value as { line: number }).line > 0);
const key = (repository: string, asset: string) => JSON.stringify([repository, asset]);

function normalizeProjection(
  value: unknown,
  repository: string,
  revision: string,
): Map<string, RetentionPathRegressionProjection['results'][number]> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (value as RetentionPathRegressionProjection).repository !== repository ||
    (value as RetentionPathRegressionProjection).revision !== revision ||
    typeof (value as RetentionPathRegressionProjection).inventoryComplete !== 'boolean' ||
    !Array.isArray((value as RetentionPathRegressionProjection).results) ||
    (value as RetentionPathRegressionProjection).results.length > RESULT_LIMIT
  )
    return invalid();
  const projection = value as RetentionPathRegressionProjection;
  const results = new Map<string, RetentionPathRegressionProjection['results'][number]>();
  for (const row of projection.results) {
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      !validId(row.repository) ||
      !validId(row.revision) ||
      !validId(row.asset) ||
      row.evidenceLevel !== 'model_inferred' ||
      !validSource(row.source)
    )
      return invalid();
    // Other repositories are deliberately outside this comparison's identity scope.
    if (row.repository !== repository) continue;
    if (row.revision !== revision) return invalid();
    const validCoverage = (coverage: unknown, field: 'declarationIds' | 'pathIds'): boolean => {
      if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) return false;
      const value = coverage as { status?: unknown; [key: string]: unknown };
      const ids = value[field];
      return (
        (value.status === 'observed' || value.status === 'missing' || value.status === 'unknown') &&
        Array.isArray(ids) &&
        ids.every((id) => validId(id))
      );
    };
    if (
      !validCoverage(row.retentionDeclaration, 'declarationIds') ||
      !validCoverage(row.deletionPath, 'pathIds')
    )
      return invalid();
    const identity = key(repository, row.asset);
    if (results.has(identity)) return invalid();
    results.set(identity, row);
  }
  return results;
}

/** Finds observed controls that become definitively missing for assets in both pinned rosters. */
export function compareRetentionPathRegressions(input: {
  readonly baseRepository: string;
  readonly baseRevision: string;
  readonly headRepository: string;
  readonly headRevision: string;
  readonly base: RetentionPathRegressionProjection;
  readonly head: RetentionPathRegressionProjection;
}): {
  readonly version: typeof RETENTION_PATH_REGRESSIONS_VERSION;
  readonly regressions: readonly RetentionPathRegression[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validId(input.baseRepository) ||
    !validId(input.headRepository) ||
    input.baseRepository !== input.headRepository ||
    !validId(input.baseRevision) ||
    !validId(input.headRevision) ||
    input.baseRevision === input.headRevision
  )
    return invalid();
  const base = normalizeProjection(input.base, input.baseRepository, input.baseRevision);
  const head = normalizeProjection(input.head, input.headRepository, input.headRevision);
  const controls = ['retentionDeclaration', 'deletionPath'] as const;
  const regressions: RetentionPathRegression[] = [];
  for (const [identity, previous] of base) {
    const current = head.get(identity);
    // A roster omission does not establish that an asset was deleted.
    if (!current) continue;
    const lost: RetentionPathRegression['lost'][number][] = [];
    const indeterminate: RetentionPathRegression['indeterminate'][number][] = [];
    for (const control of controls) {
      if (previous[control].status === 'observed' && current[control].status === 'missing') {
        if (input.base.inventoryComplete && input.head.inventoryComplete) lost.push(control);
        else indeterminate.push(control);
      } else if (previous[control].status === 'observed' && current[control].status === 'unknown') {
        indeterminate.push(control);
      }
    }
    if (lost.length || indeterminate.length) {
      regressions.push({
        repository: previous.repository,
        asset: previous.asset,
        baseRevision: input.baseRevision,
        headRevision: input.headRevision,
        lost: lost.sort(compareText),
        indeterminate: indeterminate.sort(compareText),
        ...(previous.source
          ? { baseSource: { path: previous.source.path, line: previous.source.line } }
          : {}),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  regressions.sort(
    (a, b) => compareText(a.repository, b.repository) || compareText(a.asset, b.asset),
  );
  return { version: RETENTION_PATH_REGRESSIONS_VERSION, regressions };
}

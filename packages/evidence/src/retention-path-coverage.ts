/** Offline comparison of classified deletion inventory with normalized governance observations. */
export const RETENTION_PATH_COVERAGE_VERSION = '1.0.0';
const RECORD_LIMIT = 10000;
const COORDINATE_LIMIT = 10000;

export interface RetentionAssetIdentity {
  readonly repository: string;
  readonly revision: string;
  readonly asset: string;
}
export interface ClassifiedDeletionAsset extends RetentionAssetIdentity {
  readonly source?: SourceCoordinate;
}
export interface RetentionDeclarationObservation extends RetentionAssetIdentity {
  readonly declarationId: string;
  readonly source?: SourceCoordinate;
}
export interface DeletionPathObservation extends RetentionAssetIdentity {
  readonly pathId: string;
  readonly source?: SourceCoordinate;
}
export interface SourceCoordinate {
  readonly path: string;
  readonly line: number;
}
export type CoverageStatus = 'observed' | 'missing' | 'unknown';
export interface RetentionPathCoverageResult extends RetentionAssetIdentity {
  readonly retentionDeclaration: {
    readonly status: CoverageStatus;
    readonly declarationIds: readonly string[];
  };
  readonly deletionPath: {
    readonly status: CoverageStatus;
    readonly pathIds: readonly string[];
  };
  readonly source?: SourceCoordinate;
  readonly evidenceLevel: 'model_inferred';
}

const invalid = () => new Error('Invalid retention path coverage input');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown, max = 512): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
  value.split(/[/:]/).every((part) => part && part !== '.' && part !== '..');
const validCoordinate = (value: unknown): value is SourceCoordinate =>
  value === undefined ||
  (!!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    validId((value as SourceCoordinate).path, COORDINATE_LIMIT) &&
    Number.isSafeInteger((value as SourceCoordinate).line) &&
    (value as SourceCoordinate).line > 0);
const identityKey = (value: RetentionAssetIdentity) =>
  JSON.stringify([value.repository, value.revision, value.asset]);
const sourceKey = (value: SourceCoordinate) => JSON.stringify([value.path, value.line]);
const validIdentity = (value: unknown): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  validId((value as RetentionAssetIdentity).repository) &&
  validId((value as RetentionAssetIdentity).revision) &&
  validId((value as RetentionAssetIdentity).asset);

/** Completeness is a caller assertion about discovery, not something this function can verify. */
export function assessRetentionPathCoverage(input: {
  readonly inventory: readonly ClassifiedDeletionAsset[];
  readonly retentionDeclarations: readonly RetentionDeclarationObservation[];
  readonly deletionPaths: readonly DeletionPathObservation[];
  readonly inventoryComplete: boolean;
}): {
  readonly version: typeof RETENTION_PATH_COVERAGE_VERSION;
  readonly results: readonly RetentionPathCoverageResult[];
} {
  if (
    !input ||
    !Array.isArray(input.inventory) ||
    !Array.isArray(input.retentionDeclarations) ||
    !Array.isArray(input.deletionPaths) ||
    typeof input.inventoryComplete !== 'boolean' ||
    input.inventory.length + input.retentionDeclarations.length + input.deletionPaths.length >
      RECORD_LIMIT
  )
    throw invalid();

  const inventory = new Map<
    string,
    { identity: RetentionAssetIdentity; sources: Map<string, SourceCoordinate> }
  >();
  for (const item of input.inventory) {
    if (!validIdentity(item) || !validCoordinate(item.source)) throw invalid();
    const key = identityKey(item);
    const entry = inventory.get(key) ?? {
      identity: { repository: item.repository, revision: item.revision, asset: item.asset },
      sources: new Map(),
    };
    if (item.source)
      entry.sources.set(sourceKey(item.source), {
        path: item.source.path,
        line: item.source.line,
      });
    inventory.set(key, entry);
  }

  const collect = (
    records: readonly (RetentionAssetIdentity & {
      readonly source?: SourceCoordinate;
      readonly declarationId?: string;
      readonly pathId?: string;
    })[],
    valueField: 'declarationId' | 'pathId',
  ) => {
    const grouped = new Map<string, Map<string, Map<string, SourceCoordinate | undefined>>>();
    for (const record of records) {
      if (!validIdentity(record) || !validId(record[valueField]) || !validCoordinate(record.source))
        throw invalid();
      const key = identityKey(record);
      const value = record[valueField]!;
      const values = grouped.get(key) ?? new Map();
      const sources = values.get(value) ?? new Map();
      sources.set(
        record.source ? sourceKey(record.source) : '',
        record.source ? { path: record.source.path, line: record.source.line } : undefined,
      );
      values.set(value, sources);
      grouped.set(key, values);
    }
    return grouped;
  };
  const declarations = collect(input.retentionDeclarations, 'declarationId');
  const paths = collect(input.deletionPaths, 'pathId');

  const status = (values: Map<string, unknown> | undefined): CoverageStatus => {
    if (!values?.size) return input.inventoryComplete ? 'missing' : 'unknown';
    return values.size === 1 ? 'observed' : 'unknown';
  };
  const results = [...inventory.entries()]
    .sort(([a], [b]) => compare(a, b))
    .map(([key, entry]) => {
      const declarationValues = declarations.get(key);
      const pathValues = paths.get(key);
      const sources = [...entry.sources.values()].sort((a, b) =>
        compare(JSON.stringify(a), JSON.stringify(b)),
      );
      const base = entry.identity;
      return {
        ...base,
        retentionDeclaration: {
          status: status(declarationValues),
          declarationIds: [...(declarationValues?.keys() ?? [])].sort(compare),
        },
        deletionPath: {
          status: status(pathValues),
          pathIds: [...(pathValues?.keys() ?? [])].sort(compare),
        },
        ...(sources.length === 1 ? { source: sources[0] } : {}),
        evidenceLevel: 'model_inferred' as const,
      };
    });
  return { version: RETENTION_PATH_COVERAGE_VERSION, results };
}

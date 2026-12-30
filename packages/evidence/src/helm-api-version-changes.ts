/**
 * Offline comparison of normalized Helm render snapshots to identify resources
 * whose API version changed within the same API group.
 *
 * Internal module: does not run Helm, inspect clusters, evaluate deprecation
 * policy, or issue deployment verdicts.
 */

export type HelmApiVersionRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmApiVersionSnapshotSide = 'base' | 'head';

export interface HelmApiVersionSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmApiVersionResource {
  readonly apiVersion?: string;
  readonly kind?: string;
  readonly name?: string;
  readonly namespace?: string;
  readonly source: HelmApiVersionSource;
}

export interface HelmApiVersionSnapshot {
  readonly chart: {
    readonly name: string;
    readonly version: string;
  };
  readonly renderRevision: string;
  readonly renderContext: string;
  readonly completeness: HelmApiVersionRenderCompleteness;
  readonly resources: readonly HelmApiVersionResource[];
}

export interface HelmApiVersionChange {
  readonly code: 'api-version-changed';
  readonly group: string;
  readonly isCore: boolean;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly fromApiVersion: string;
  readonly toApiVersion: string;
  readonly baseSource: HelmApiVersionSource;
  readonly headSource: HelmApiVersionSource;
  readonly evidenceLevel: 'static_tool';
}

export type HelmApiVersionDiagnostic =
  | {
      readonly code: 'incomparable-render-context';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'render-unavailable';
      readonly side: HelmApiVersionSnapshotSide;
      readonly completeness: Exclude<HelmApiVersionRenderCompleteness, 'complete'>;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-identity';
      readonly side: HelmApiVersionSnapshotSide;
      readonly fields: readonly ('apiVersion' | 'kind' | 'name' | 'namespace')[];
      readonly source: HelmApiVersionSource;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-duplicate';
      readonly side: HelmApiVersionSnapshotSide;
      readonly group: string;
      readonly isCore: boolean;
      readonly kind: string;
      readonly name: string;
      readonly namespace?: string;
      readonly sources: readonly HelmApiVersionSource[];
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmApiVersionComparisonResult {
  readonly changes: readonly HelmApiVersionChange[];
  readonly diagnostics: readonly HelmApiVersionDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const MAX_RESOURCES_PER_SNAPSHOT = 10000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,252}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/;
const COMPLETENESS_VALUES = new Set<string>(['complete', 'incomplete', 'failed']);

const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER_PATTERN.test(value);

const isSegment = (value: unknown): value is string =>
  typeof value === 'string' && SEGMENT_PATTERN.test(value);

const isValidPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 512 && PATH_PATTERN.test(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareSource = (a: HelmApiVersionSource, b: HelmApiVersionSource): number =>
  compareText(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

interface ParsedApiVersion {
  readonly group: string;
  readonly version: string;
  readonly isCore: boolean;
  readonly apiVersion: string;
}

function parseApiVersion(value: unknown): ParsedApiVersion | null {
  if (typeof value !== 'string' || !isIdentifier(value)) return null;
  const parts = value.split('/');
  if (parts.length === 1) {
    const version = parts[0]!;
    if (!isSegment(version)) return null;
    return { group: '', version, isCore: true, apiVersion: value };
  }
  if (parts.length === 2) {
    const group = parts[0]!;
    const version = parts[1]!;
    if (!isSegment(group) || !isSegment(version)) return null;
    return { group, version, isCore: false, apiVersion: value };
  }
  return null;
}

interface NormalizedEntry {
  readonly key: string;
  readonly group: string;
  readonly isCore: boolean;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly version: string;
  readonly apiVersion: string;
  readonly source: HelmApiVersionSource;
}

const buildIdentityKey = (
  group: string,
  kind: string,
  namespace: string | undefined,
  name: string,
): string => JSON.stringify([group, kind, namespace ?? '', name]);

function validateSnapshot(snapshot: HelmApiVersionSnapshot): void {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !snapshot.chart ||
    typeof snapshot.chart !== 'object' ||
    !isIdentifier(snapshot.chart.name) ||
    !isIdentifier(snapshot.chart.version) ||
    !isIdentifier(snapshot.renderRevision) ||
    !isIdentifier(snapshot.renderContext) ||
    !COMPLETENESS_VALUES.has(snapshot.completeness) ||
    !Array.isArray(snapshot.resources) ||
    snapshot.resources.length > MAX_RESOURCES_PER_SNAPSHOT
  ) {
    throw new Error('invalid normalized input');
  }

  for (const resource of snapshot.resources) {
    if (
      !resource ||
      typeof resource !== 'object' ||
      !resource.source ||
      typeof resource.source !== 'object' ||
      !isValidPath(resource.source.templatePath) ||
      !Number.isSafeInteger(resource.source.documentIndex) ||
      resource.source.documentIndex < 0
    ) {
      throw new Error('invalid normalized input');
    }
  }
}

function indexSnapshot(
  side: HelmApiVersionSnapshotSide,
  resources: readonly HelmApiVersionResource[],
): {
  readonly unique: Map<string, NormalizedEntry>;
  readonly diagnostics: HelmApiVersionDiagnostic[];
} {
  const buckets = new Map<string, NormalizedEntry[]>();
  const diagnostics: HelmApiVersionDiagnostic[] = [];

  for (const resource of resources) {
    const source: HelmApiVersionSource = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    const missingFields: ('apiVersion' | 'kind' | 'name' | 'namespace')[] = [];
    const parsed = parseApiVersion(resource.apiVersion);
    if (!parsed) missingFields.push('apiVersion');
    if (!isIdentifier(resource.kind)) missingFields.push('kind');
    if (!isIdentifier(resource.name)) missingFields.push('name');
    if (resource.namespace !== undefined && !isIdentifier(resource.namespace)) {
      missingFields.push('namespace');
    }

    if (missingFields.length > 0 || !parsed) {
      diagnostics.push({
        code: 'missing-identity',
        side,
        fields: missingFields,
        source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const kind = resource.kind!;
    const name = resource.name!;
    const namespace = resource.namespace;
    const key = buildIdentityKey(parsed.group, kind, namespace, name);
    const entry: NormalizedEntry = {
      key,
      group: parsed.group,
      isCore: parsed.isCore,
      kind,
      name,
      ...(namespace === undefined ? {} : { namespace }),
      version: parsed.version,
      apiVersion: parsed.apiVersion,
      source,
    };

    const existing = buckets.get(key);
    if (existing) {
      existing.push(entry);
    } else {
      buckets.set(key, [entry]);
    }
  }

  const unique = new Map<string, NormalizedEntry>();
  for (const [key, entries] of buckets) {
    if (entries.length === 1) {
      unique.set(key, entries[0]!);
    } else {
      const sample = entries[0]!;
      const sources = entries.map((entry) => entry.source).sort(compareSource);
      diagnostics.push({
        code: 'ambiguous-duplicate',
        side,
        group: sample.group,
        isCore: sample.isCore,
        kind: sample.kind,
        name: sample.name,
        ...(sample.namespace === undefined ? {} : { namespace: sample.namespace }),
        sources,
        evidenceLevel: 'static_tool',
      });
    }
  }

  return { unique, diagnostics };
}

function diagnosticSortKey(diagnostic: HelmApiVersionDiagnostic): string {
  switch (diagnostic.code) {
    case 'incomparable-render-context':
      return JSON.stringify([0]);
    case 'render-unavailable':
      return JSON.stringify([1, diagnostic.side, diagnostic.completeness]);
    case 'ambiguous-duplicate':
      return JSON.stringify([
        2,
        diagnostic.side,
        diagnostic.group,
        diagnostic.kind,
        diagnostic.namespace ?? '',
        diagnostic.name,
        diagnostic.sources.map((source) => [source.templatePath, source.documentIndex]),
      ]);
    case 'missing-identity':
      return JSON.stringify([
        3,
        diagnostic.side,
        diagnostic.source.templatePath,
        diagnostic.source.documentIndex,
        diagnostic.fields,
      ]);
  }
}

/**
 * Compares two normalized Helm render snapshots and reports resources whose
 * API version changed within the same API group.
 */
export function compareHelmApiVersionChanges(input: {
  readonly base: HelmApiVersionSnapshot;
  readonly head: HelmApiVersionSnapshot;
}): HelmApiVersionComparisonResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid normalized input');
  }
  validateSnapshot(input.base);
  validateSnapshot(input.head);

  if (input.base.chart.name !== input.head.chart.name) {
    throw new Error('invalid normalized input');
  }

  if (input.base.renderContext !== input.head.renderContext) {
    return {
      changes: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const unavailableDiagnostics: HelmApiVersionDiagnostic[] = [];
  if (input.base.completeness !== 'complete') {
    unavailableDiagnostics.push({
      code: 'render-unavailable',
      side: 'base',
      completeness: input.base.completeness,
      evidenceLevel: 'static_tool',
    });
  }
  if (input.head.completeness !== 'complete') {
    unavailableDiagnostics.push({
      code: 'render-unavailable',
      side: 'head',
      completeness: input.head.completeness,
      evidenceLevel: 'static_tool',
    });
  }
  if (unavailableDiagnostics.length > 0) {
    return {
      changes: [],
      diagnostics: unavailableDiagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const baseIndex = indexSnapshot('base', input.base.resources);
  const headIndex = indexSnapshot('head', input.head.resources);

  const changes: HelmApiVersionChange[] = [];
  for (const [key, baseEntry] of baseIndex.unique) {
    const headEntry = headIndex.unique.get(key);
    if (!headEntry || baseEntry.version === headEntry.version) continue;

    changes.push({
      code: 'api-version-changed',
      group: baseEntry.group,
      isCore: baseEntry.isCore,
      kind: baseEntry.kind,
      name: baseEntry.name,
      ...(baseEntry.namespace === undefined ? {} : { namespace: baseEntry.namespace }),
      fromVersion: baseEntry.version,
      toVersion: headEntry.version,
      fromApiVersion: baseEntry.apiVersion,
      toApiVersion: headEntry.apiVersion,
      baseSource: baseEntry.source,
      headSource: headEntry.source,
      evidenceLevel: 'static_tool',
    });
  }

  changes.sort(
    (a, b) =>
      compareText(a.group, b.group) ||
      compareText(a.kind, b.kind) ||
      compareText(a.namespace ?? '', b.namespace ?? '') ||
      compareText(a.name, b.name),
  );

  const diagnostics = [...baseIndex.diagnostics, ...headIndex.diagnostics].sort((a, b) =>
    compareText(diagnosticSortKey(a), diagnosticSortKey(b)),
  );

  return {
    changes,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

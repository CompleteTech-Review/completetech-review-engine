export const HELM_CONFIG_KEY_PATH_LIMITS = {
  maxWorkloads: 10_000,
  maxVolumesPerWorkload: 200,
  maxSourcesPerVolume: 100,
  maxItemsPerSource: 500,
  maxTotalItems: 50_000,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

export const SUPPORTED_CONFIG_KEY_PATH_WORKLOADS = [
  'v1/Pod',
  'apps/v1/Deployment',
  'apps/v1/ReplicaSet',
  'apps/v1/DaemonSet',
  'apps/v1/StatefulSet',
  'batch/v1/Job',
  'batch/v1/CronJob',
] as const;

const SUPPORTED_WORKLOAD_SET = new Set<string>(SUPPORTED_CONFIG_KEY_PATH_WORKLOADS);

export interface HelmConfigKeyPathChartIdentity {
  readonly name: string;
  readonly version: string;
}

export type HelmConfigKeyPathRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmConfigKeyPathVolumeKind = 'configMap' | 'projected';
export type HelmConfigKeyPathVolumeSourceKind = 'configMap' | 'projectedConfigMap';

export interface HelmConfigKeyPathSourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmConfigKeyPathItem {
  readonly key: string;
  readonly path?: string;
}

export interface HelmConfigKeyPathVolumeSource {
  readonly sourceKind: HelmConfigKeyPathVolumeSourceKind;
  /** Explicit 0-based source position inside a projected volume, or 0 for direct configMap. */
  readonly sourceIndex: number;
  readonly configMapName: string;
  readonly optional?: boolean;
  /** Omitted or empty means an unfiltered mount of all ConfigMap keys. */
  readonly items?: readonly HelmConfigKeyPathItem[];
}

export interface HelmConfigKeyPathVolumeDeclaration {
  readonly volumeName: string;
  readonly volumeKind: HelmConfigKeyPathVolumeKind;
  readonly sources: readonly HelmConfigKeyPathVolumeSource[];
}

export interface HelmConfigKeyPathWorkloadDeclaration {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmConfigKeyPathSourceLocation;
  readonly volumes: readonly HelmConfigKeyPathVolumeDeclaration[];
}

export interface HelmConfigKeyPathConflictInput {
  readonly chart: HelmConfigKeyPathChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmConfigKeyPathRenderCompleteness;
  readonly workloads: readonly HelmConfigKeyPathWorkloadDeclaration[];
}

export interface HelmConfigKeyPathWorkloadIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmConfigKeyPathSourceLocation;
}

export interface HelmConfigKeyPathConflictEntry {
  readonly sourceKind: HelmConfigKeyPathVolumeSourceKind;
  readonly sourceIndex: number;
  readonly configMapName: string;
  readonly key: string;
  readonly optional: boolean;
}

export interface HelmConfigKeyPathConflictFinding {
  readonly code: 'configmap-key-path-conflict';
  readonly scope: 'direct-volume' | 'projected-source';
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly volumeKind: HelmConfigKeyPathVolumeKind;
  readonly path: string;
  readonly entries: readonly HelmConfigKeyPathConflictEntry[];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProjectedOverlapSourceRef {
  readonly sourceKind: 'projectedConfigMap';
  readonly sourceIndex: number;
  readonly configMapName: string;
  readonly keys: readonly string[];
  readonly optional: boolean;
}

export interface HelmProjectedConfigMapPathOverlapFinding {
  readonly code: 'projected-configmap-path-overlap';
  /** Overlap across ordered projected sources is reported distinctly from a proven render failure. */
  readonly classification: 'overlap-not-render-failure';
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly path: string;
  readonly firstSource: HelmProjectedOverlapSourceRef;
  readonly secondSource: HelmProjectedOverlapSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmUnfilteredConfigMapSourceFinding {
  readonly code: 'unfiltered-configmap-source';
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly volumeKind: HelmConfigKeyPathVolumeKind;
  readonly sourceKind: HelmConfigKeyPathVolumeSourceKind;
  readonly sourceIndex: number;
  readonly configMapName: string;
  readonly optional: boolean;
  readonly evidenceLevel: 'static_tool';
}

export type HelmConfigKeyPathDiagnostic =
  | {
      readonly code: 'render-unavailable' | 'output-truncated';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-workload-template';
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-volume-name';
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly volumeName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-item-path';
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly volumeName: string;
      readonly volumeKind: HelmConfigKeyPathVolumeKind;
      readonly sourceKind: HelmConfigKeyPathVolumeSourceKind;
      readonly sourceIndex: number;
      readonly configMapName: string;
      readonly key: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmConfigKeyPathConflictResult {
  readonly chart: HelmConfigKeyPathChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmConfigKeyPathRenderCompleteness;
  readonly status: 'complete' | 'inconclusive';
  readonly truncated: boolean;
  readonly conflicts: readonly HelmConfigKeyPathConflictFinding[];
  readonly projectedSourceOverlaps: readonly HelmProjectedConfigMapPathOverlapFinding[];
  readonly unfilteredSources: readonly HelmUnfilteredConfigMapSourceFinding[];
  readonly diagnostics: readonly HelmConfigKeyPathDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';
const FORBIDDEN_VALUE_KEYS = ['data', 'binaryData', 'stringData', 'value', 'values'] as const;
const FORBIDDEN_SOURCE_KEYS = [
  'data',
  'binaryData',
  'stringData',
  'value',
  'values',
  'secret',
  'secretName',
] as const;

const fail = (): never => {
  throw new Error(INVALID_INPUT);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasForbiddenKey = (record: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.some((key) => Object.prototype.hasOwnProperty.call(record, key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const keyName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,253}$/.test(value);

const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const relativePathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !value.startsWith('/') &&
  !value.endsWith('/') &&
  !value.includes('//') &&
  /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const sourceValid = (value: unknown): value is HelmConfigKeyPathSourceLocation =>
  isRecord(value) &&
  pathValid(value.templatePath) &&
  Number.isSafeInteger(value.documentIndex) &&
  (value.documentIndex as number) >= 0;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (
  a: HelmConfigKeyPathSourceLocation,
  b: HelmConfigKeyPathSourceLocation,
): number => compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareWorkloads = (
  a: HelmConfigKeyPathWorkloadIdentity,
  b: HelmConfigKeyPathWorkloadIdentity,
): number =>
  compareStrings(a.apiVersion, b.apiVersion) ||
  compareStrings(a.kind, b.kind) ||
  compareStrings(a.namespace ?? '', b.namespace ?? '') ||
  compareStrings(a.name, b.name) ||
  compareLocations(a.source, b.source);

const compareConflictEntries = (
  a: HelmConfigKeyPathConflictEntry,
  b: HelmConfigKeyPathConflictEntry,
): number =>
  a.sourceIndex - b.sourceIndex ||
  compareStrings(a.configMapName, b.configMapName) ||
  compareStrings(a.key, b.key);

const compareConflicts = (
  a: HelmConfigKeyPathConflictFinding,
  b: HelmConfigKeyPathConflictFinding,
): number =>
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  compareStrings(a.path, b.path) ||
  (a.entries[0]?.sourceIndex ?? 0) - (b.entries[0]?.sourceIndex ?? 0);

const compareOverlaps = (
  a: HelmProjectedConfigMapPathOverlapFinding,
  b: HelmProjectedConfigMapPathOverlapFinding,
): number =>
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  compareStrings(a.path, b.path) ||
  a.firstSource.sourceIndex - b.firstSource.sourceIndex ||
  a.secondSource.sourceIndex - b.secondSource.sourceIndex;

const compareUnfiltered = (
  a: HelmUnfilteredConfigMapSourceFinding,
  b: HelmUnfilteredConfigMapSourceFinding,
): number =>
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  a.sourceIndex - b.sourceIndex ||
  compareStrings(a.configMapName, b.configMapName);

const compareDiagnostics = (
  a: HelmConfigKeyPathDiagnostic,
  b: HelmConfigKeyPathDiagnostic,
): number => {
  const workloadA = 'workload' in a ? a.workload : undefined;
  const workloadB = 'workload' in b ? b.workload : undefined;
  if (!workloadA && !workloadB) return compareStrings(a.code, b.code);
  if (!workloadA) return -1;
  if (!workloadB) return 1;
  return (
    compareWorkloads(workloadA, workloadB) ||
    compareStrings(a.code, b.code) ||
    compareStrings('volumeName' in a ? a.volumeName : '', 'volumeName' in b ? b.volumeName : '') ||
    ('sourceIndex' in a ? a.sourceIndex : -1) - ('sourceIndex' in b ? b.sourceIndex : -1) ||
    compareStrings('key' in a ? a.key : '', 'key' in b ? b.key : '')
  );
};

const locationKey = (source: HelmConfigKeyPathSourceLocation): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

interface SourcePathAccumulator {
  readonly sourceKind: HelmConfigKeyPathVolumeSourceKind;
  readonly sourceIndex: number;
  readonly configMapName: string;
  readonly optional: boolean;
  readonly keys: Set<string>;
}

/**
 * Checks whether distinct ConfigMap keys are explicitly mapped to the same
 * relative file path inside a single rendered ConfigMap volume, and separately
 * identifies relative path overlaps across explicitly ordered ConfigMap sources
 * inside a projected volume.
 *
 * Operates strictly offline: never reads ConfigMap values or Secrets, never
 * executes Helm, never resolves cluster state, and never claims runtime failure.
 */
export function checkHelmConfigKeyPathConflicts(
  input: HelmConfigKeyPathConflictInput,
): HelmConfigKeyPathConflictResult {
  if (
    !isRecord(input) ||
    !isRecord(input.chart) ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > HELM_CONFIG_KEY_PATH_LIMITS.maxWorkloads
  ) {
    fail();
  }

  const seenSources = new Set<string>();
  const normalizedWorkloads: HelmConfigKeyPathWorkloadDeclaration[] = [];
  let totalItems = 0;

  for (const raw of input.workloads) {
    if (
      !isRecord(raw) ||
      hasForbiddenKey(raw, FORBIDDEN_VALUE_KEYS) ||
      !identifier(raw.apiVersion) ||
      !identifier(raw.kind) ||
      !identifier(raw.name) ||
      (raw.namespace !== undefined && !identifier(raw.namespace)) ||
      !sourceValid(raw.source) ||
      !Array.isArray(raw.volumes) ||
      raw.volumes.length > HELM_CONFIG_KEY_PATH_LIMITS.maxVolumesPerWorkload
    ) {
      fail();
    }

    const srcKey = locationKey(raw.source);
    if (seenSources.has(srcKey)) fail();
    seenSources.add(srcKey);

    const volumes: HelmConfigKeyPathVolumeDeclaration[] = [];
    for (const rawVol of raw.volumes) {
      if (
        !isRecord(rawVol) ||
        hasForbiddenKey(rawVol, FORBIDDEN_VALUE_KEYS) ||
        !identifier(rawVol.volumeName) ||
        (rawVol.volumeKind !== 'configMap' && rawVol.volumeKind !== 'projected') ||
        !Array.isArray(rawVol.sources) ||
        rawVol.sources.length > HELM_CONFIG_KEY_PATH_LIMITS.maxSourcesPerVolume
      ) {
        fail();
      }

      if (rawVol.volumeKind === 'configMap' && rawVol.sources.length !== 1) {
        fail();
      }

      const seenSourceIndices = new Set<number>();
      const sources: HelmConfigKeyPathVolumeSource[] = [];

      for (const rawSrc of rawVol.sources) {
        if (
          !isRecord(rawSrc) ||
          hasForbiddenKey(rawSrc, FORBIDDEN_SOURCE_KEYS) ||
          (rawSrc.sourceKind !== 'configMap' && rawSrc.sourceKind !== 'projectedConfigMap') ||
          !Number.isSafeInteger(rawSrc.sourceIndex) ||
          (rawSrc.sourceIndex as number) < 0 ||
          !identifier(rawSrc.configMapName) ||
          (rawSrc.optional !== undefined && typeof rawSrc.optional !== 'boolean')
        ) {
          fail();
        }

        if (rawVol.volumeKind === 'configMap') {
          if (rawSrc.sourceKind !== 'configMap' || rawSrc.sourceIndex !== 0) fail();
        } else if (rawSrc.sourceKind !== 'projectedConfigMap') {
          fail();
        }

        const sourceIndex = rawSrc.sourceIndex as number;
        if (seenSourceIndices.has(sourceIndex)) fail();
        seenSourceIndices.add(sourceIndex);

        let items: HelmConfigKeyPathItem[] | undefined;
        if (rawSrc.items !== undefined) {
          if (
            !Array.isArray(rawSrc.items) ||
            rawSrc.items.length > HELM_CONFIG_KEY_PATH_LIMITS.maxItemsPerSource
          ) {
            fail();
          }
          totalItems += rawSrc.items.length;
          if (totalItems > HELM_CONFIG_KEY_PATH_LIMITS.maxTotalItems) fail();
          items = [];
          for (const rawItem of rawSrc.items) {
            if (
              !isRecord(rawItem) ||
              hasForbiddenKey(rawItem, FORBIDDEN_VALUE_KEYS) ||
              !keyName(rawItem.key) ||
              (rawItem.path !== undefined && typeof rawItem.path !== 'string')
            ) {
              fail();
            }
            items.push({
              key: rawItem.key,
              ...(rawItem.path === undefined ? {} : { path: rawItem.path }),
            });
          }
        }

        sources.push({
          sourceKind: rawSrc.sourceKind,
          sourceIndex,
          configMapName: rawSrc.configMapName,
          ...(rawSrc.optional === undefined ? {} : { optional: rawSrc.optional }),
          ...(items === undefined ? {} : { items }),
        });
      }

      sources.sort((a, b) => a.sourceIndex - b.sourceIndex);
      volumes.push({
        volumeName: rawVol.volumeName,
        volumeKind: rawVol.volumeKind,
        sources,
      });
    }

    normalizedWorkloads.push({
      apiVersion: raw.apiVersion,
      kind: raw.kind,
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source: { templatePath: raw.source.templatePath, documentIndex: raw.source.documentIndex },
      volumes,
    });
  }

  if (input.completeness !== 'complete') {
    return {
      chart: { name: input.chart.name, version: input.chart.version },
      renderRevision: input.renderRevision,
      completeness: input.completeness,
      status: 'inconclusive',
      truncated: false,
      conflicts: [],
      projectedSourceOverlaps: [],
      unfilteredSources: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const conflicts: HelmConfigKeyPathConflictFinding[] = [];
  const projectedSourceOverlaps: HelmProjectedConfigMapPathOverlapFinding[] = [];
  const unfilteredSources: HelmUnfilteredConfigMapSourceFinding[] = [];
  const diagnostics: HelmConfigKeyPathDiagnostic[] = [];

  for (const workload of normalizedWorkloads) {
    const workloadIdentity: HelmConfigKeyPathWorkloadIdentity = {
      apiVersion: workload.apiVersion,
      kind: workload.kind,
      name: workload.name,
      ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      source: workload.source,
    };

    if (!SUPPORTED_WORKLOAD_SET.has(`${workload.apiVersion}/${workload.kind}`)) {
      diagnostics.push({
        code: 'unsupported-workload-template',
        workload: workloadIdentity,
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const seenVolumeNames = new Set<string>();
    for (const volume of workload.volumes) {
      if (seenVolumeNames.has(volume.volumeName)) {
        diagnostics.push({
          code: 'duplicate-volume-name',
          workload: workloadIdentity,
          volumeName: volume.volumeName,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      seenVolumeNames.add(volume.volumeName);

      // Map relative path -> ordered map of sourceIndex -> distinct keys mapped to that path.
      const pathsBySource = new Map<string, Map<number, SourcePathAccumulator>>();

      for (const source of volume.sources) {
        const optional = source.optional === true;
        if (!source.items || source.items.length === 0) {
          unfilteredSources.push({
            code: 'unfiltered-configmap-source',
            workload: workloadIdentity,
            volumeName: volume.volumeName,
            volumeKind: volume.volumeKind,
            sourceKind: source.sourceKind,
            sourceIndex: source.sourceIndex,
            configMapName: source.configMapName,
            optional,
            evidenceLevel: 'static_tool',
          });
          continue;
        }

        for (const item of source.items) {
          if (!relativePathValid(item.path)) {
            diagnostics.push({
              code: 'unsupported-item-path',
              workload: workloadIdentity,
              volumeName: volume.volumeName,
              volumeKind: volume.volumeKind,
              sourceKind: source.sourceKind,
              sourceIndex: source.sourceIndex,
              configMapName: source.configMapName,
              key: item.key,
              evidenceLevel: 'static_tool',
            });
            continue;
          }

          let sourceMap = pathsBySource.get(item.path);
          if (!sourceMap) {
            sourceMap = new Map<number, SourcePathAccumulator>();
            pathsBySource.set(item.path, sourceMap);
          }

          let acc = sourceMap.get(source.sourceIndex);
          if (!acc) {
            acc = {
              sourceKind: source.sourceKind,
              sourceIndex: source.sourceIndex,
              configMapName: source.configMapName,
              optional,
              keys: new Set<string>(),
            };
            sourceMap.set(source.sourceIndex, acc);
          }
          acc.keys.add(item.key);
        }
      }

      for (const [relativePath, sourceMap] of pathsBySource) {
        const orderedSources = [...sourceMap.values()].sort(
          (a, b) => a.sourceIndex - b.sourceIndex,
        );

        for (const src of orderedSources) {
          if (src.keys.size > 1) {
            const entries: HelmConfigKeyPathConflictEntry[] = [...src.keys]
              .sort(compareStrings)
              .map((key) => ({
                sourceKind: src.sourceKind,
                sourceIndex: src.sourceIndex,
                configMapName: src.configMapName,
                key,
                optional: src.optional,
              }))
              .sort(compareConflictEntries);

            conflicts.push({
              code: 'configmap-key-path-conflict',
              scope: volume.volumeKind === 'configMap' ? 'direct-volume' : 'projected-source',
              workload: workloadIdentity,
              volumeName: volume.volumeName,
              volumeKind: volume.volumeKind,
              path: relativePath,
              entries,
              evidenceLevel: 'static_tool',
            });
          }
        }

        if (volume.volumeKind === 'projected' && orderedSources.length > 1) {
          for (let i = 0; i < orderedSources.length; i += 1) {
            for (let j = i + 1; j < orderedSources.length; j += 1) {
              const first = orderedSources[i]!;
              const second = orderedSources[j]!;
              projectedSourceOverlaps.push({
                code: 'projected-configmap-path-overlap',
                classification: 'overlap-not-render-failure',
                workload: workloadIdentity,
                volumeName: volume.volumeName,
                path: relativePath,
                firstSource: {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: first.sourceIndex,
                  configMapName: first.configMapName,
                  keys: [...first.keys].sort(compareStrings),
                  optional: first.optional,
                },
                secondSource: {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: second.sourceIndex,
                  configMapName: second.configMapName,
                  keys: [...second.keys].sort(compareStrings),
                  optional: second.optional,
                },
                evidenceLevel: 'static_tool',
              });
            }
          }
        }
      }
    }
  }

  conflicts.sort(compareConflicts);
  projectedSourceOverlaps.sort(compareOverlaps);
  unfilteredSources.sort(compareUnfiltered);
  diagnostics.sort(compareDiagnostics);

  let truncated = false;
  let boundedConflicts = conflicts;
  let boundedOverlaps = projectedSourceOverlaps;
  let boundedUnfiltered = unfilteredSources;
  let boundedDiagnostics = diagnostics;

  if (conflicts.length + projectedSourceOverlaps.length > HELM_CONFIG_KEY_PATH_LIMITS.maxFindings) {
    truncated = true;
    boundedConflicts = conflicts.slice(0, HELM_CONFIG_KEY_PATH_LIMITS.maxFindings);
    const remaining = Math.max(
      0,
      HELM_CONFIG_KEY_PATH_LIMITS.maxFindings - boundedConflicts.length,
    );
    boundedOverlaps = projectedSourceOverlaps.slice(0, remaining);
  }

  if (unfilteredSources.length > HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics) {
    truncated = true;
    boundedUnfiltered = unfilteredSources.slice(0, HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics);
  }

  if (boundedDiagnostics.length > HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics) {
    truncated = true;
    boundedDiagnostics = boundedDiagnostics.slice(
      0,
      HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics - 1,
    );
  }

  if (truncated) {
    const marker: HelmConfigKeyPathDiagnostic = {
      code: 'output-truncated',
      evidenceLevel: 'static_tool',
    };
    if (boundedDiagnostics.length >= HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics) {
      boundedDiagnostics = boundedDiagnostics.slice(
        0,
        HELM_CONFIG_KEY_PATH_LIMITS.maxDiagnostics - 1,
      );
    }
    boundedDiagnostics = [...boundedDiagnostics, marker];
  }

  return {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    status: 'complete',
    truncated,
    conflicts: boundedConflicts,
    projectedSourceOverlaps: boundedOverlaps,
    unfilteredSources: boundedUnfiltered,
    diagnostics: boundedDiagnostics,
    evidenceCeiling: 'static_tool',
  };
}

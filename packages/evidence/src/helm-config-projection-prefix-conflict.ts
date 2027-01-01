import {
  SUPPORTED_CONFIG_KEY_PATH_WORKLOADS,
  type HelmConfigKeyPathChartIdentity,
  type HelmConfigKeyPathItem,
  type HelmConfigKeyPathRenderCompleteness,
  type HelmConfigKeyPathSourceLocation,
  type HelmConfigKeyPathWorkloadIdentity,
} from './helm-config-key-path-conflicts.js';

export const HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS = {
  maxWorkloads: 10_000,
  maxVolumesPerWorkload: 200,
  maxSourcesPerVolume: 100,
  maxItemsPerSource: 500,
  maxTotalItems: 50_000,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

const SUPPORTED_WORKLOAD_SET = new Set<string>(SUPPORTED_CONFIG_KEY_PATH_WORKLOADS);

export type HelmProjectionRenderPhase = 'baseline' | 'candidate';
export type HelmProjectionSourceKind = 'projectedConfigMap' | 'projectedSecret';

export interface HelmProjectionVolumeSource {
  readonly sourceKind: HelmProjectionSourceKind;
  /** Explicit 0-based source position inside a projected volume. */
  readonly sourceIndex: number;
  /** ConfigMap or Secret object name (never secret data or values). */
  readonly name: string;
  readonly optional?: boolean;
  /** Omitted or empty means an unfiltered mount without an explicit item inventory. */
  readonly items?: readonly HelmConfigKeyPathItem[];
}

export interface HelmProjectionVolumeDeclaration {
  readonly volumeName: string;
  readonly volumeKind: 'projected';
  readonly sources: readonly HelmProjectionVolumeSource[];
}

export interface HelmProjectionWorkloadDeclaration {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmConfigKeyPathSourceLocation;
  readonly volumes: readonly HelmProjectionVolumeDeclaration[];
}

export interface HelmProjectionRenderSnapshot {
  readonly chart: HelmConfigKeyPathChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmConfigKeyPathRenderCompleteness;
  readonly workloads: readonly HelmProjectionWorkloadDeclaration[];
}

export interface HelmConfigProjectionPrefixConflictInput {
  readonly baseline: HelmProjectionRenderSnapshot;
  readonly candidate: HelmProjectionRenderSnapshot;
}

export interface HelmProjectionSourceRef {
  readonly sourceKind: HelmProjectionSourceKind;
  readonly sourceIndex: number;
  readonly name: string;
  readonly keys: readonly string[];
  readonly optional: boolean;
}

export interface HelmProjectionPrefixConflictFinding {
  readonly code: 'projected-config-secret-prefix-conflict';
  readonly change: 'introduced' | 'preexisting' | 'resolved';
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly filePath: string;
  readonly descendantPath: string;
  readonly fileSource: HelmProjectionSourceRef;
  readonly descendantSource: HelmProjectionSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProjectionEqualPathOverlapFinding {
  readonly code: 'projected-config-secret-equal-path';
  /** Equal paths across sources are handled separately from file/directory prefix conflicts. */
  readonly classification: 'equal-path-handled-separately';
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly path: string;
  readonly firstSource: HelmProjectionSourceRef;
  readonly secondSource: HelmProjectionSourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmProjectionMissingItemInventoryFinding {
  readonly code: 'missing-item-inventory';
  readonly renderPhase: HelmProjectionRenderPhase;
  readonly workload: HelmConfigKeyPathWorkloadIdentity;
  readonly volumeName: string;
  readonly sourceKind: HelmProjectionSourceKind;
  readonly sourceIndex: number;
  readonly name: string;
  readonly optional: boolean;
  readonly evidenceLevel: 'static_tool';
}

export type HelmConfigProjectionPrefixDiagnostic =
  | {
      readonly code: 'render-unavailable';
      readonly renderPhase: HelmProjectionRenderPhase;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'output-truncated';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-workload-template';
      readonly renderPhase: HelmProjectionRenderPhase;
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'duplicate-volume-name';
      readonly renderPhase: HelmProjectionRenderPhase;
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly volumeName: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unsupported-item-path';
      readonly renderPhase: HelmProjectionRenderPhase;
      readonly workload: HelmConfigKeyPathWorkloadIdentity;
      readonly volumeName: string;
      readonly sourceKind: HelmProjectionSourceKind;
      readonly sourceIndex: number;
      readonly name: string;
      readonly key: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface HelmConfigProjectionPrefixConflictResult {
  readonly baseline: {
    readonly chart: HelmConfigKeyPathChartIdentity;
    readonly renderRevision: string;
    readonly completeness: HelmConfigKeyPathRenderCompleteness;
  };
  readonly candidate: {
    readonly chart: HelmConfigKeyPathChartIdentity;
    readonly renderRevision: string;
    readonly completeness: HelmConfigKeyPathRenderCompleteness;
  };
  readonly status: 'complete' | 'inconclusive';
  readonly truncated: boolean;
  /** Newly incompatible cross-kind file/directory prefix conflicts introduced in candidate. */
  readonly findings: readonly HelmProjectionPrefixConflictFinding[];
  /** Cross-kind prefix conflicts present in both baseline and candidate. */
  readonly preexistingFindings: readonly HelmProjectionPrefixConflictFinding[];
  /** Formerly conflicting projections present in baseline and resolved in candidate. */
  readonly resolvedFindings: readonly HelmProjectionPrefixConflictFinding[];
  /** Equal cross-kind paths in candidate, distinguished from prefix conflicts. */
  readonly equalPathOverlaps: readonly HelmProjectionEqualPathOverlapFinding[];
  readonly missingItemInventories: readonly HelmProjectionMissingItemInventoryFinding[];
  readonly diagnostics: readonly HelmConfigProjectionPrefixDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';
const FORBIDDEN_VALUE_KEYS = [
  'data',
  'binaryData',
  'stringData',
  'value',
  'values',
  'secretData',
  'secretValue',
  'secretValues',
] as const;

function fail(): never {
  throw new Error(INVALID_INPUT);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasForbiddenKey = (record: Record<string, unknown>, keys: readonly string[]): boolean =>
  keys.some((key) => Object.prototype.hasOwnProperty.call(record, key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const keyName = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._-]{1,253}$/.test(value);

const templatePathValid = (value: unknown): value is string =>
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
  templatePathValid(value.templatePath) &&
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

const comparePrefixFindings = (
  a: HelmProjectionPrefixConflictFinding,
  b: HelmProjectionPrefixConflictFinding,
): number =>
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  compareStrings(a.filePath, b.filePath) ||
  compareStrings(a.descendantPath, b.descendantPath) ||
  a.fileSource.sourceIndex - b.fileSource.sourceIndex ||
  a.descendantSource.sourceIndex - b.descendantSource.sourceIndex;

const compareEqualOverlaps = (
  a: HelmProjectionEqualPathOverlapFinding,
  b: HelmProjectionEqualPathOverlapFinding,
): number =>
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  compareStrings(a.path, b.path) ||
  a.firstSource.sourceIndex - b.firstSource.sourceIndex ||
  a.secondSource.sourceIndex - b.secondSource.sourceIndex;

const compareMissingInventories = (
  a: HelmProjectionMissingItemInventoryFinding,
  b: HelmProjectionMissingItemInventoryFinding,
): number =>
  compareStrings(a.renderPhase, b.renderPhase) ||
  compareWorkloads(a.workload, b.workload) ||
  compareStrings(a.volumeName, b.volumeName) ||
  a.sourceIndex - b.sourceIndex ||
  compareStrings(a.name, b.name);

const compareDiagnostics = (
  a: HelmConfigProjectionPrefixDiagnostic,
  b: HelmConfigProjectionPrefixDiagnostic,
): number => {
  const workloadA = 'workload' in a ? a.workload : undefined;
  const workloadB = 'workload' in b ? b.workload : undefined;
  if (!workloadA && !workloadB) {
    return (
      compareStrings(a.code, b.code) ||
      compareStrings(
        'renderPhase' in a ? a.renderPhase : '',
        'renderPhase' in b ? b.renderPhase : '',
      )
    );
  }
  if (!workloadA) return -1;
  if (!workloadB) return 1;
  return (
    compareStrings(
      'renderPhase' in a ? a.renderPhase : '',
      'renderPhase' in b ? b.renderPhase : '',
    ) ||
    compareWorkloads(workloadA, workloadB) ||
    compareStrings(a.code, b.code) ||
    compareStrings('volumeName' in a ? a.volumeName : '', 'volumeName' in b ? b.volumeName : '') ||
    ('sourceIndex' in a ? a.sourceIndex : -1) - ('sourceIndex' in b ? b.sourceIndex : -1) ||
    compareStrings('key' in a ? a.key : '', 'key' in b ? b.key : '')
  );
};

const locationKey = (source: HelmConfigKeyPathSourceLocation): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

const isStrictSegmentPrefix = (shorter: readonly string[], longer: readonly string[]): boolean => {
  if (shorter.length >= longer.length) return false;
  for (let i = 0; i < shorter.length; i += 1) {
    if (shorter[i] !== longer[i]) return false;
  }
  return true;
};

interface NormalizedSourceEntry {
  readonly sourceKind: HelmProjectionSourceKind;
  readonly sourceIndex: number;
  readonly name: string;
  readonly optional: boolean;
  readonly keysByPath: Map<string, Set<string>>;
}

interface PhaseAnalysis {
  readonly conflicts: Map<string, Omit<HelmProjectionPrefixConflictFinding, 'change'>>;
  readonly equalPathOverlaps: HelmProjectionEqualPathOverlapFinding[];
  readonly missingItemInventories: HelmProjectionMissingItemInventoryFinding[];
  readonly diagnostics: HelmConfigProjectionPrefixDiagnostic[];
}

function validateSnapshot(raw: unknown): HelmProjectionRenderSnapshot {
  if (
    !isRecord(raw) ||
    !isRecord(raw.chart) ||
    !identifier(raw.chart.name) ||
    !identifier(raw.chart.version) ||
    !identifier(raw.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(raw.completeness as string) ||
    !Array.isArray(raw.workloads) ||
    raw.workloads.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxWorkloads
  ) {
    fail();
  }

  const seenSources = new Set<string>();
  const workloads: HelmProjectionWorkloadDeclaration[] = [];
  let totalItems = 0;

  for (const rawWorkload of raw.workloads) {
    if (
      !isRecord(rawWorkload) ||
      hasForbiddenKey(rawWorkload, FORBIDDEN_VALUE_KEYS) ||
      !identifier(rawWorkload.apiVersion) ||
      !identifier(rawWorkload.kind) ||
      !identifier(rawWorkload.name) ||
      (rawWorkload.namespace !== undefined && !identifier(rawWorkload.namespace)) ||
      !sourceValid(rawWorkload.source) ||
      !Array.isArray(rawWorkload.volumes) ||
      rawWorkload.volumes.length >
        HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxVolumesPerWorkload
    ) {
      fail();
    }

    const srcKey = locationKey(rawWorkload.source);
    if (seenSources.has(srcKey)) fail();
    seenSources.add(srcKey);

    const volumes: HelmProjectionVolumeDeclaration[] = [];
    for (const rawVol of rawWorkload.volumes) {
      if (
        !isRecord(rawVol) ||
        hasForbiddenKey(rawVol, FORBIDDEN_VALUE_KEYS) ||
        !identifier(rawVol.volumeName) ||
        rawVol.volumeKind !== 'projected' ||
        !Array.isArray(rawVol.sources) ||
        rawVol.sources.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxSourcesPerVolume
      ) {
        fail();
      }

      const seenSourceIndices = new Set<number>();
      const sources: HelmProjectionVolumeSource[] = [];

      for (const rawSrc of rawVol.sources) {
        if (
          !isRecord(rawSrc) ||
          hasForbiddenKey(rawSrc, FORBIDDEN_VALUE_KEYS) ||
          (rawSrc.sourceKind !== 'projectedConfigMap' && rawSrc.sourceKind !== 'projectedSecret') ||
          !Number.isSafeInteger(rawSrc.sourceIndex) ||
          (rawSrc.sourceIndex as number) < 0 ||
          !identifier(rawSrc.name) ||
          (rawSrc.optional !== undefined && typeof rawSrc.optional !== 'boolean')
        ) {
          fail();
        }

        const sourceIndex = rawSrc.sourceIndex as number;
        if (seenSourceIndices.has(sourceIndex)) fail();
        seenSourceIndices.add(sourceIndex);

        let items: HelmConfigKeyPathItem[] | undefined;
        if (rawSrc.items !== undefined) {
          if (
            !Array.isArray(rawSrc.items) ||
            rawSrc.items.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxItemsPerSource
          ) {
            fail();
          }
          totalItems += rawSrc.items.length;
          if (totalItems > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxTotalItems) fail();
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
          name: rawSrc.name,
          ...(rawSrc.optional === undefined ? {} : { optional: rawSrc.optional }),
          ...(items === undefined ? {} : { items }),
        });
      }

      sources.sort((a, b) => a.sourceIndex - b.sourceIndex);
      volumes.push({
        volumeName: rawVol.volumeName,
        volumeKind: 'projected',
        sources,
      });
    }

    workloads.push({
      apiVersion: rawWorkload.apiVersion,
      kind: rawWorkload.kind,
      name: rawWorkload.name,
      ...(rawWorkload.namespace === undefined ? {} : { namespace: rawWorkload.namespace }),
      source: {
        templatePath: rawWorkload.source.templatePath,
        documentIndex: rawWorkload.source.documentIndex,
      },
      volumes,
    });
  }

  return {
    chart: { name: raw.chart.name, version: raw.chart.version },
    renderRevision: raw.renderRevision,
    completeness: raw.completeness as HelmConfigKeyPathRenderCompleteness,
    workloads,
  };
}

function conflictSemanticKey(
  workload: HelmConfigKeyPathWorkloadIdentity,
  volumeName: string,
  filePath: string,
  descendantPath: string,
  fileSource: HelmProjectionSourceRef,
  descendantSource: HelmProjectionSourceRef,
): string {
  return JSON.stringify([
    workload.apiVersion,
    workload.kind,
    workload.namespace ?? '',
    workload.name,
    volumeName,
    filePath,
    descendantPath,
    fileSource.sourceKind,
    fileSource.name,
    descendantSource.sourceKind,
    descendantSource.name,
  ]);
}

function analyzeSnapshot(
  snapshot: HelmProjectionRenderSnapshot,
  renderPhase: HelmProjectionRenderPhase,
): PhaseAnalysis {
  const conflicts = new Map<string, Omit<HelmProjectionPrefixConflictFinding, 'change'>>();
  const equalPathOverlaps: HelmProjectionEqualPathOverlapFinding[] = [];
  const missingItemInventories: HelmProjectionMissingItemInventoryFinding[] = [];
  const diagnostics: HelmConfigProjectionPrefixDiagnostic[] = [];

  for (const workload of snapshot.workloads) {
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
        renderPhase,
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
          renderPhase,
          workload: workloadIdentity,
          volumeName: volume.volumeName,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      seenVolumeNames.add(volume.volumeName);

      const sourceEntries: NormalizedSourceEntry[] = [];

      for (const source of volume.sources) {
        const optional = source.optional === true;
        if (!source.items || source.items.length === 0) {
          missingItemInventories.push({
            code: 'missing-item-inventory',
            renderPhase,
            workload: workloadIdentity,
            volumeName: volume.volumeName,
            sourceKind: source.sourceKind,
            sourceIndex: source.sourceIndex,
            name: source.name,
            optional,
            evidenceLevel: 'static_tool',
          });
          continue;
        }

        const keysByPath = new Map<string, Set<string>>();
        for (const item of source.items) {
          if (!relativePathValid(item.path)) {
            diagnostics.push({
              code: 'unsupported-item-path',
              renderPhase,
              workload: workloadIdentity,
              volumeName: volume.volumeName,
              sourceKind: source.sourceKind,
              sourceIndex: source.sourceIndex,
              name: source.name,
              key: item.key,
              evidenceLevel: 'static_tool',
            });
            continue;
          }

          let keys = keysByPath.get(item.path);
          if (!keys) {
            keys = new Set<string>();
            keysByPath.set(item.path, keys);
          }
          keys.add(item.key);
        }

        if (keysByPath.size > 0) {
          sourceEntries.push({
            sourceKind: source.sourceKind,
            sourceIndex: source.sourceIndex,
            name: source.name,
            optional,
            keysByPath,
          });
        }
      }

      for (let i = 0; i < sourceEntries.length; i += 1) {
        for (let j = i + 1; j < sourceEntries.length; j += 1) {
          const first = sourceEntries[i]!;
          const second = sourceEntries[j]!;
          // Require a cross-kind ConfigMap + Secret pair inside the same projected volume.
          if (first.sourceKind === second.sourceKind) continue;

          for (const [pathA, keysA] of first.keysByPath) {
            const segmentsA = pathA.split('/');
            for (const [pathB, keysB] of second.keysByPath) {
              const firstRef: HelmProjectionSourceRef = {
                sourceKind: first.sourceKind,
                sourceIndex: first.sourceIndex,
                name: first.name,
                keys: [...keysA].sort(compareStrings),
                optional: first.optional,
              };
              const secondRef: HelmProjectionSourceRef = {
                sourceKind: second.sourceKind,
                sourceIndex: second.sourceIndex,
                name: second.name,
                keys: [...keysB].sort(compareStrings),
                optional: second.optional,
              };

              if (pathA === pathB) {
                equalPathOverlaps.push({
                  code: 'projected-config-secret-equal-path',
                  classification: 'equal-path-handled-separately',
                  workload: workloadIdentity,
                  volumeName: volume.volumeName,
                  path: pathA,
                  firstSource: firstRef,
                  secondSource: secondRef,
                  evidenceLevel: 'static_tool',
                });
                continue;
              }

              const segmentsB = pathB.split('/');
              if (isStrictSegmentPrefix(segmentsA, segmentsB)) {
                const key = conflictSemanticKey(
                  workloadIdentity,
                  volume.volumeName,
                  pathA,
                  pathB,
                  firstRef,
                  secondRef,
                );
                conflicts.set(key, {
                  code: 'projected-config-secret-prefix-conflict',
                  workload: workloadIdentity,
                  volumeName: volume.volumeName,
                  filePath: pathA,
                  descendantPath: pathB,
                  fileSource: firstRef,
                  descendantSource: secondRef,
                  evidenceLevel: 'static_tool',
                });
              } else if (isStrictSegmentPrefix(segmentsB, segmentsA)) {
                const key = conflictSemanticKey(
                  workloadIdentity,
                  volume.volumeName,
                  pathB,
                  pathA,
                  secondRef,
                  firstRef,
                );
                conflicts.set(key, {
                  code: 'projected-config-secret-prefix-conflict',
                  workload: workloadIdentity,
                  volumeName: volume.volumeName,
                  filePath: pathB,
                  descendantPath: pathA,
                  fileSource: secondRef,
                  descendantSource: firstRef,
                  evidenceLevel: 'static_tool',
                });
              }
            }
          }
        }
      }
    }
  }

  return { conflicts, equalPathOverlaps, missingItemInventories, diagnostics };
}

/**
 * Compares baseline and candidate rendered Helm workloads to find newly
 * incompatible file-versus-directory prefix conflicts between ConfigMap and
 * Secret sources inside a single projected volume.
 *
 * Operates strictly offline: never reads ConfigMap or Secret values, never
 * executes Helm, never resolves cluster state, and never predicts actual
 * mount outcomes at runtime.
 */
export function checkHelmConfigProjectionPrefixConflicts(
  input: HelmConfigProjectionPrefixConflictInput,
): HelmConfigProjectionPrefixConflictResult {
  if (!isRecord(input)) fail();
  const baseline = validateSnapshot(input.baseline);
  const candidate = validateSnapshot(input.candidate);

  const baselineMeta = {
    chart: baseline.chart,
    renderRevision: baseline.renderRevision,
    completeness: baseline.completeness,
  };
  const candidateMeta = {
    chart: candidate.chart,
    renderRevision: candidate.renderRevision,
    completeness: candidate.completeness,
  };

  if (baseline.completeness !== 'complete' || candidate.completeness !== 'complete') {
    const diagnostics: HelmConfigProjectionPrefixDiagnostic[] = [];
    if (baseline.completeness !== 'complete') {
      diagnostics.push({
        code: 'render-unavailable',
        renderPhase: 'baseline',
        evidenceLevel: 'static_tool',
      });
    }
    if (candidate.completeness !== 'complete') {
      diagnostics.push({
        code: 'render-unavailable',
        renderPhase: 'candidate',
        evidenceLevel: 'static_tool',
      });
    }
    return {
      baseline: baselineMeta,
      candidate: candidateMeta,
      status: 'inconclusive',
      truncated: false,
      findings: [],
      preexistingFindings: [],
      resolvedFindings: [],
      equalPathOverlaps: [],
      missingItemInventories: [],
      diagnostics,
      evidenceCeiling: 'static_tool',
    };
  }

  const baseAnalysis = analyzeSnapshot(baseline, 'baseline');
  const candAnalysis = analyzeSnapshot(candidate, 'candidate');

  const findings: HelmProjectionPrefixConflictFinding[] = [];
  const preexistingFindings: HelmProjectionPrefixConflictFinding[] = [];
  const resolvedFindings: HelmProjectionPrefixConflictFinding[] = [];

  for (const [key, conflict] of candAnalysis.conflicts) {
    if (baseAnalysis.conflicts.has(key)) {
      preexistingFindings.push({ ...conflict, change: 'preexisting' });
    } else {
      findings.push({ ...conflict, change: 'introduced' });
    }
  }

  for (const [key, conflict] of baseAnalysis.conflicts) {
    if (!candAnalysis.conflicts.has(key)) {
      resolvedFindings.push({ ...conflict, change: 'resolved' });
    }
  }

  findings.sort(comparePrefixFindings);
  preexistingFindings.sort(comparePrefixFindings);
  resolvedFindings.sort(comparePrefixFindings);

  const equalPathOverlaps = [...candAnalysis.equalPathOverlaps].sort(compareEqualOverlaps);
  const missingItemInventories = [
    ...baseAnalysis.missingItemInventories,
    ...candAnalysis.missingItemInventories,
  ].sort(compareMissingInventories);
  const diagnostics = [...baseAnalysis.diagnostics, ...candAnalysis.diagnostics].sort(
    compareDiagnostics,
  );

  let truncated = false;
  let boundedFindings = findings;
  let boundedPreexisting = preexistingFindings;
  let boundedResolved = resolvedFindings;
  let boundedEqualOverlaps = equalPathOverlaps;
  let boundedMissingInventories = missingItemInventories;
  let boundedDiagnostics = diagnostics;

  const totalFindings = findings.length + preexistingFindings.length + resolvedFindings.length;
  if (totalFindings > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxFindings) {
    truncated = true;
    boundedFindings = findings.slice(0, HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxFindings);
    const remainingAfterNew = Math.max(
      0,
      HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxFindings - boundedFindings.length,
    );
    boundedPreexisting = preexistingFindings.slice(0, remainingAfterNew);
    const remainingAfterPreexisting = Math.max(0, remainingAfterNew - boundedPreexisting.length);
    boundedResolved = resolvedFindings.slice(0, remainingAfterPreexisting);
  }

  if (equalPathOverlaps.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics) {
    truncated = true;
    boundedEqualOverlaps = equalPathOverlaps.slice(
      0,
      HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics,
    );
  }

  if (
    missingItemInventories.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics
  ) {
    truncated = true;
    boundedMissingInventories = missingItemInventories.slice(
      0,
      HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics,
    );
  }

  if (boundedDiagnostics.length > HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics) {
    truncated = true;
    boundedDiagnostics = boundedDiagnostics.slice(
      0,
      HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics - 1,
    );
  }

  if (truncated) {
    const marker: HelmConfigProjectionPrefixDiagnostic = {
      code: 'output-truncated',
      evidenceLevel: 'static_tool',
    };
    if (boundedDiagnostics.length >= HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics) {
      boundedDiagnostics = boundedDiagnostics.slice(
        0,
        HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxDiagnostics - 1,
      );
    }
    boundedDiagnostics = [...boundedDiagnostics, marker];
  }

  return {
    baseline: baselineMeta,
    candidate: candidateMeta,
    status: 'complete',
    truncated,
    findings: boundedFindings,
    preexistingFindings: boundedPreexisting,
    resolvedFindings: boundedResolved,
    equalPathOverlaps: boundedEqualOverlaps,
    missingItemInventories: boundedMissingInventories,
    diagnostics: boundedDiagnostics,
    evidenceCeiling: 'static_tool',
  };
}

export const HELM_VOLUME_KEY_LIMITS = {
  maxConfigMaps: 10_000,
  maxWorkloads: 10_000,
  maxKeysPerConfigMap: 1_000,
  maxTotalKeys: 50_000,
  maxRefsPerWorkload: 200,
  maxItemsPerRef: 500,
  maxTotalItems: 50_000,
} as const;

export interface HelmVolumeSourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
}

export interface HelmVolumeChartIdentity {
  readonly name: string;
  readonly version: string;
}

export type HelmVolumeRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmVolumeKeyInventoryStatus = 'available' | 'unavailable';
export type HelmVolumeSourceKind = 'configMap' | 'projectedConfigMap';

export interface HelmConfigMapKeyInventoryEntry {
  readonly apiVersion: 'v1';
  readonly kind: 'ConfigMap';
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmVolumeSourceLocation;
  readonly keyInventoryStatus: HelmVolumeKeyInventoryStatus;
  /** Available key names only. Configuration values and Secrets are rejected. */
  readonly keys?: readonly string[];
}

export interface HelmWorkloadVolumeItem {
  readonly key: string;
  readonly path?: string;
}

export interface HelmWorkloadVolumeConfigMapRef {
  readonly volumeName: string;
  readonly sourceKind: HelmVolumeSourceKind;
  readonly configMapName: string;
  readonly optional?: boolean;
  /** Omitted or empty means an unfiltered mount of all ConfigMap keys. */
  readonly items?: readonly HelmWorkloadVolumeItem[];
}

export interface HelmWorkloadVolumeDeclaration {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmVolumeSourceLocation;
  readonly volumeRefs: readonly HelmWorkloadVolumeConfigMapRef[];
}

export interface HelmVolumeKeyCoverageInput {
  readonly chart: HelmVolumeChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmVolumeRenderCompleteness;
  readonly configMaps: readonly HelmConfigMapKeyInventoryEntry[];
  readonly workloads: readonly HelmWorkloadVolumeDeclaration[];
}

export interface HelmWorkloadIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmVolumeSourceLocation;
}

export interface HelmConfigMapRefTarget {
  readonly name: string;
  readonly namespace?: string;
}

interface HelmVolumeRefFindingBase {
  readonly workload: HelmWorkloadIdentity;
  readonly volumeName: string;
  readonly sourceKind: HelmVolumeSourceKind;
  readonly configMap: HelmConfigMapRefTarget;
  readonly optional: boolean;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmMissingConfigMapKeyFinding extends HelmVolumeRefFindingBase {
  readonly code: 'missing-configmap-key';
  readonly key: string;
  readonly configMapSource: HelmVolumeSourceLocation;
  readonly optional: false;
}

export interface HelmOptionalMissingConfigMapKeyFinding extends HelmVolumeRefFindingBase {
  readonly code: 'optional-missing-configmap-key';
  readonly key: string;
  readonly configMapSource: HelmVolumeSourceLocation;
  readonly optional: true;
}

export interface HelmUnfilteredConfigMapMountFinding extends HelmVolumeRefFindingBase {
  readonly code: 'unfiltered-configmap-mount';
  readonly configMapSource: HelmVolumeSourceLocation;
}

export interface HelmUnavailableConfigMapKeyInventoryFinding extends HelmVolumeRefFindingBase {
  readonly code: 'configmap-key-inventory-unavailable';
  readonly configMapSource: HelmVolumeSourceLocation;
  readonly selectedKeys: readonly string[];
}

export interface HelmAmbiguousConfigMapResourceFinding extends HelmVolumeRefFindingBase {
  readonly code: 'ambiguous-configmap-resource';
  readonly configMapSources: readonly HelmVolumeSourceLocation[];
  readonly selectedKeys: readonly string[];
}

export interface HelmUnresolvedConfigMapResourceFinding extends HelmVolumeRefFindingBase {
  readonly code: 'unresolved-configmap-resource';
  readonly selectedKeys: readonly string[];
}

export interface HelmVolumeKeyCoverageDiagnostic {
  readonly code: 'render-unavailable';
  readonly evidenceLevel: 'static_tool';
}

export interface HelmVolumeKeyCoverageResult {
  readonly chart: HelmVolumeChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmVolumeRenderCompleteness;
  readonly status: 'complete' | 'inconclusive';
  readonly missingKeys: readonly HelmMissingConfigMapKeyFinding[];
  readonly optionalReferences: readonly HelmOptionalMissingConfigMapKeyFinding[];
  readonly unfilteredMounts: readonly HelmUnfilteredConfigMapMountFinding[];
  readonly unavailableKeyInventories: readonly HelmUnavailableConfigMapKeyInventoryFinding[];
  readonly ambiguousResources: readonly HelmAmbiguousConfigMapResourceFinding[];
  readonly unresolvedResources: readonly HelmUnresolvedConfigMapResourceFinding[];
  readonly diagnostics: readonly HelmVolumeKeyCoverageDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';
const FORBIDDEN_VALUE_KEYS = ['data', 'binaryData', 'stringData', 'value', 'values'] as const;
const FORBIDDEN_REF_KEYS = [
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

const sourceValid = (value: unknown): value is HelmVolumeSourceLocation =>
  isRecord(value) &&
  pathValid(value.templatePath) &&
  Number.isSafeInteger(value.documentIndex) &&
  (value.documentIndex as number) >= 0;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareLocations = (a: HelmVolumeSourceLocation, b: HelmVolumeSourceLocation): number =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

const compareFindings = (
  a: HelmVolumeRefFindingBase & { readonly key?: string },
  b: HelmVolumeRefFindingBase & { readonly key?: string },
): number =>
  compareStrings(a.workload.apiVersion, b.workload.apiVersion) ||
  compareStrings(a.workload.kind, b.workload.kind) ||
  compareStrings(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
  compareStrings(a.workload.name, b.workload.name) ||
  compareLocations(a.workload.source, b.workload.source) ||
  compareStrings(a.volumeName, b.volumeName) ||
  compareStrings(a.sourceKind, b.sourceKind) ||
  compareStrings(a.configMap.name, b.configMap.name) ||
  compareStrings(a.key ?? '', b.key ?? '');

const namespaceKey = (namespace: string | undefined, name: string): string =>
  JSON.stringify([namespace ?? null, name]);

const locationKey = (source: HelmVolumeSourceLocation): string =>
  JSON.stringify([source.templatePath, source.documentIndex]);

interface NormalizedConfigMap {
  readonly name: string;
  readonly namespace?: string;
  readonly source: HelmVolumeSourceLocation;
  readonly keyInventoryStatus: HelmVolumeKeyInventoryStatus;
  readonly keys: ReadonlySet<string>;
}

/**
 * Checks whether explicitly selected ConfigMap keys used by direct `configMap`
 * and projected `configMap` workload volumes exist on a resolved same-namespace
 * ConfigMap in a bounded, complete normalized inventory.
 *
 * Operates strictly offline: never reads configuration values or Secrets, never
 * executes Helm, and never claims runtime mount failure.
 */
export function checkHelmVolumeKeyCoverage(
  input: HelmVolumeKeyCoverageInput,
): HelmVolumeKeyCoverageResult {
  if (
    !isRecord(input) ||
    !isRecord(input.chart) ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.configMaps) ||
    input.configMaps.length > HELM_VOLUME_KEY_LIMITS.maxConfigMaps ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > HELM_VOLUME_KEY_LIMITS.maxWorkloads
  ) {
    fail();
  }

  const seenSources = new Set<string>();
  const configMapsByIdentity = new Map<string, NormalizedConfigMap[]>();
  let totalKeys = 0;

  for (const raw of input.configMaps) {
    if (
      !isRecord(raw) ||
      hasForbiddenKey(raw, FORBIDDEN_VALUE_KEYS) ||
      raw.apiVersion !== 'v1' ||
      raw.kind !== 'ConfigMap' ||
      !identifier(raw.name) ||
      (raw.namespace !== undefined && !identifier(raw.namespace)) ||
      !sourceValid(raw.source) ||
      (raw.keyInventoryStatus !== 'available' && raw.keyInventoryStatus !== 'unavailable')
    ) {
      fail();
    }

    const srcKey = locationKey(raw.source);
    if (seenSources.has(srcKey)) fail();
    seenSources.add(srcKey);

    const keySet = new Set<string>();
    if (raw.keyInventoryStatus === 'available') {
      const keys = raw.keys;
      if (!Array.isArray(keys) || keys.length > HELM_VOLUME_KEY_LIMITS.maxKeysPerConfigMap) {
        throw new Error(INVALID_INPUT);
      }
      totalKeys += keys.length;
      if (totalKeys > HELM_VOLUME_KEY_LIMITS.maxTotalKeys) fail();
      for (const k of keys) {
        if (!keyName(k)) fail();
        keySet.add(k);
      }
    } else if (raw.keys !== undefined) {
      fail();
    }

    const normalized: NormalizedConfigMap = {
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source: { templatePath: raw.source.templatePath, documentIndex: raw.source.documentIndex },
      keyInventoryStatus: raw.keyInventoryStatus,
      keys: keySet,
    };
    const id = namespaceKey(normalized.namespace, normalized.name);
    const list = configMapsByIdentity.get(id);
    if (list) list.push(normalized);
    else configMapsByIdentity.set(id, [normalized]);
  }

  const normalizedWorkloads: HelmWorkloadVolumeDeclaration[] = [];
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
      !Array.isArray(raw.volumeRefs) ||
      raw.volumeRefs.length > HELM_VOLUME_KEY_LIMITS.maxRefsPerWorkload
    ) {
      fail();
    }

    const srcKey = locationKey(raw.source);
    if (seenSources.has(srcKey)) fail();
    seenSources.add(srcKey);

    const refs: HelmWorkloadVolumeConfigMapRef[] = [];
    for (const ref of raw.volumeRefs) {
      if (
        !isRecord(ref) ||
        hasForbiddenKey(ref, FORBIDDEN_REF_KEYS) ||
        !identifier(ref.volumeName) ||
        (ref.sourceKind !== 'configMap' && ref.sourceKind !== 'projectedConfigMap') ||
        !identifier(ref.configMapName) ||
        (ref.optional !== undefined && typeof ref.optional !== 'boolean')
      ) {
        fail();
      }

      const items: HelmWorkloadVolumeItem[] = [];
      if (ref.items !== undefined) {
        if (!Array.isArray(ref.items) || ref.items.length > HELM_VOLUME_KEY_LIMITS.maxItemsPerRef) {
          fail();
        }
        totalItems += ref.items.length;
        if (totalItems > HELM_VOLUME_KEY_LIMITS.maxTotalItems) fail();
        for (const item of ref.items) {
          if (
            !isRecord(item) ||
            hasForbiddenKey(item, FORBIDDEN_VALUE_KEYS) ||
            !keyName(item.key) ||
            (item.path !== undefined && !pathValid(item.path))
          ) {
            fail();
          }
          items.push({
            key: item.key,
            ...(item.path === undefined ? {} : { path: item.path }),
          });
        }
      }

      refs.push({
        volumeName: ref.volumeName,
        sourceKind: ref.sourceKind,
        configMapName: ref.configMapName,
        ...(ref.optional === undefined ? {} : { optional: ref.optional }),
        ...(ref.items === undefined ? {} : { items }),
      });
    }

    normalizedWorkloads.push({
      apiVersion: raw.apiVersion,
      kind: raw.kind,
      name: raw.name,
      ...(raw.namespace === undefined ? {} : { namespace: raw.namespace }),
      source: { templatePath: raw.source.templatePath, documentIndex: raw.source.documentIndex },
      volumeRefs: refs,
    });
  }

  if (input.completeness !== 'complete') {
    return {
      chart: { name: input.chart.name, version: input.chart.version },
      renderRevision: input.renderRevision,
      completeness: input.completeness,
      status: 'inconclusive',
      missingKeys: [],
      optionalReferences: [],
      unfilteredMounts: [],
      unavailableKeyInventories: [],
      ambiguousResources: [],
      unresolvedResources: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const missingKeys: HelmMissingConfigMapKeyFinding[] = [];
  const optionalReferences: HelmOptionalMissingConfigMapKeyFinding[] = [];
  const unfilteredMounts: HelmUnfilteredConfigMapMountFinding[] = [];
  const unavailableKeyInventories: HelmUnavailableConfigMapKeyInventoryFinding[] = [];
  const ambiguousResources: HelmAmbiguousConfigMapResourceFinding[] = [];
  const unresolvedResources: HelmUnresolvedConfigMapResourceFinding[] = [];

  for (const workload of normalizedWorkloads) {
    const workloadIdentity: HelmWorkloadIdentity = {
      apiVersion: workload.apiVersion,
      kind: workload.kind,
      name: workload.name,
      ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      source: workload.source,
    };

    for (const ref of workload.volumeRefs) {
      const optional = ref.optional === true;
      const configMapTarget: HelmConfigMapRefTarget = {
        name: ref.configMapName,
        ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      };
      const base: HelmVolumeRefFindingBase = {
        workload: workloadIdentity,
        volumeName: ref.volumeName,
        sourceKind: ref.sourceKind,
        configMap: configMapTarget,
        optional,
        evidenceLevel: 'static_tool',
      };

      const selectedKeySet = new Set<string>();
      for (const item of ref.items ?? []) {
        selectedKeySet.add(item.key);
      }
      const selectedKeys = [...selectedKeySet].sort(compareStrings);

      const matches = configMapsByIdentity.get(namespaceKey(workload.namespace, ref.configMapName));
      if (!matches || matches.length === 0) {
        unresolvedResources.push({
          code: 'unresolved-configmap-resource',
          ...base,
          selectedKeys,
        });
        continue;
      }

      if (matches.length > 1) {
        ambiguousResources.push({
          code: 'ambiguous-configmap-resource',
          ...base,
          configMapSources: matches.map((m) => m.source).sort(compareLocations),
          selectedKeys,
        });
        continue;
      }

      const target = matches[0]!;
      if (selectedKeys.length === 0) {
        unfilteredMounts.push({
          code: 'unfiltered-configmap-mount',
          ...base,
          configMapSource: target.source,
        });
        continue;
      }

      if (target.keyInventoryStatus === 'unavailable') {
        unavailableKeyInventories.push({
          code: 'configmap-key-inventory-unavailable',
          ...base,
          configMapSource: target.source,
          selectedKeys,
        });
        continue;
      }

      for (const key of selectedKeys) {
        if (target.keys.has(key)) continue;
        if (optional) {
          optionalReferences.push({
            code: 'optional-missing-configmap-key',
            ...base,
            key,
            configMapSource: target.source,
            optional: true,
          });
        } else {
          missingKeys.push({
            code: 'missing-configmap-key',
            ...base,
            key,
            configMapSource: target.source,
            optional: false,
          });
        }
      }
    }
  }

  missingKeys.sort(compareFindings);
  optionalReferences.sort(compareFindings);
  unfilteredMounts.sort(compareFindings);
  unavailableKeyInventories.sort(compareFindings);
  ambiguousResources.sort(compareFindings);
  unresolvedResources.sort(compareFindings);

  return {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    status: 'complete',
    missingKeys,
    optionalReferences,
    unfilteredMounts,
    unavailableKeyInventories,
    ambiguousResources,
    unresolvedResources,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}

export const HELM_INIT_VOLUME_MOUNT_LIMITS = {
  maxObservations: 10_000,
  maxGroups: 10_000,
  maxCollisions: 10_000,
  maxUncertainMounts: 10_000,
  maxDiagnostics: 10_000,
  maxPathLength: 512,
  maxIdentifierLength: 256,
} as const;

export type HelmMountContainerKind = 'container' | 'initContainer';
export type HelmMountRenderCompleteness = 'complete' | 'incomplete' | 'failed';
export type HelmUncertainMountReason = 'dynamic-mount-path' | 'noncanonical-mount-path';

export interface HelmMountChartIdentity {
  readonly name: string;
  readonly version: string;
}

export interface HelmMountSourceLocation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly mountIndex?: number;
}

export interface HelmMountWorkload {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmMountContainer {
  readonly kind: HelmMountContainerKind;
  readonly name: string;
}

export interface HelmVolumeMountObservation {
  readonly workload: HelmMountWorkload;
  readonly container: HelmMountContainer;
  readonly volumeName: string;
  readonly mountPath: string;
  readonly source: HelmMountSourceLocation;
}

export interface HelmInitVolumeMountsInput {
  readonly chart: HelmMountChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmMountRenderCompleteness;
  readonly observations: readonly HelmVolumeMountObservation[];
}

export interface HelmNormalizedMountEntry {
  readonly volumeName: string;
  readonly mountPath: string;
  readonly pathStatus: 'canonical' | HelmUncertainMountReason;
  readonly source: HelmMountSourceLocation;
}

export interface HelmContainerMountGroup {
  readonly workload: HelmMountWorkload;
  readonly container: HelmMountContainer;
  readonly mounts: readonly HelmNormalizedMountEntry[];
}

export interface HelmCollidingVolumeSource {
  readonly volumeName: string;
  readonly sources: readonly HelmMountSourceLocation[];
}

export interface HelmVolumeMountPathCollision {
  readonly code: 'volume-mount-path-collision';
  readonly evidenceLevel: 'static_tool';
  readonly workload: HelmMountWorkload;
  readonly container: HelmMountContainer;
  readonly mountPath: string;
  readonly volumes: readonly HelmCollidingVolumeSource[];
}

export interface HelmUncertainVolumeMount {
  readonly code: 'uncertain-volume-mount-path';
  readonly reason: HelmUncertainMountReason;
  readonly evidenceLevel: 'static_tool';
  readonly workload: HelmMountWorkload;
  readonly container: HelmMountContainer;
  readonly volumeName: string;
  readonly mountPath: string;
  readonly source: HelmMountSourceLocation;
}

export interface HelmInitVolumeMountDiagnostic {
  readonly code: 'render-unavailable';
  readonly completeness: 'incomplete' | 'failed';
  readonly evidenceLevel: 'static_tool';
}

export interface HelmInitVolumeMountsResult {
  readonly chart: HelmMountChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmMountRenderCompleteness;
  readonly status: 'complete' | 'inconclusive';
  readonly groups: readonly HelmContainerMountGroup[];
  readonly collisions: readonly HelmVolumeMountPathCollision[];
  readonly uncertainMounts: readonly HelmUncertainVolumeMount[];
  readonly diagnostics: readonly HelmInitVolumeMountDiagnostic[];
  readonly duplicateObservationCount: number;
  readonly evidenceCeiling: 'static_tool';
}

const INVALID_INPUT = 'invalid normalized input';
const RESOURCE_LIMIT = 'resource limit';

const FORBIDDEN_CONTENT_KEYS = [
  'data',
  'binaryData',
  'stringData',
  'content',
  'contents',
  'value',
  'values',
  'secret',
  'secretData',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasForbiddenKey = (record: Record<string, unknown>): boolean =>
  FORBIDDEN_CONTENT_KEYS.some((key) => Object.prototype.hasOwnProperty.call(record, key));

const identifier = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= HELM_INIT_VOLUME_MOUNT_LIMITS.maxIdentifierLength &&
  /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

const templatePathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= HELM_INIT_VOLUME_MOUNT_LIMITS.maxPathLength &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);

const mountPathStringValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= HELM_INIT_VOLUME_MOUNT_LIMITS.maxPathLength &&
  !value.includes('\0');

const nonNegativeSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareSource = (a: HelmMountSourceLocation, b: HelmMountSourceLocation): number =>
  compareText(a.templatePath, b.templatePath) ||
  a.documentIndex - b.documentIndex ||
  (a.mountIndex ?? -1) - (b.mountIndex ?? -1);

const compareGroupIdentity = (
  a: { readonly workload: HelmMountWorkload; readonly container: HelmMountContainer },
  b: { readonly workload: HelmMountWorkload; readonly container: HelmMountContainer },
): number =>
  compareText(a.workload.apiVersion, b.workload.apiVersion) ||
  compareText(a.workload.kind, b.workload.kind) ||
  compareText(a.workload.namespace ?? '', b.workload.namespace ?? '') ||
  compareText(a.workload.name, b.workload.name) ||
  compareText(a.container.kind, b.container.kind) ||
  compareText(a.container.name, b.container.name);

const groupKeyOf = (workload: HelmMountWorkload, container: HelmMountContainer): string =>
  JSON.stringify([
    workload.apiVersion,
    workload.kind,
    workload.namespace ?? null,
    workload.name,
    container.kind,
    container.name,
  ]);

const observationKeyOf = (obs: HelmVolumeMountObservation): string =>
  JSON.stringify([
    obs.workload.apiVersion,
    obs.workload.kind,
    obs.workload.namespace ?? null,
    obs.workload.name,
    obs.container.kind,
    obs.container.name,
    obs.volumeName,
    obs.mountPath,
    obs.source.templatePath,
    obs.source.documentIndex,
    obs.source.mountIndex ?? null,
  ]);

function classifyMountPath(mountPath: string): 'canonical' | HelmUncertainMountReason {
  if (
    mountPath.includes('{{') ||
    mountPath.includes('}}') ||
    mountPath.includes('${') ||
    mountPath.includes('$(') ||
    mountPath.includes('$')
  ) {
    return 'dynamic-mount-path';
  }

  if (!mountPath.startsWith('/') || mountPath.includes('\\') || /[\r\n\t]/.test(mountPath)) {
    return 'noncanonical-mount-path';
  }

  if (mountPath === '/') {
    return 'canonical';
  }

  if (mountPath.endsWith('/') || mountPath.includes('//')) {
    return 'noncanonical-mount-path';
  }

  const segments = mountPath.slice(1).split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'noncanonical-mount-path';
  }

  return 'canonical';
}

function failInvalid(): never {
  throw new Error(INVALID_INPUT);
}

/**
 * Reviews path collisions across normalized container volume mount observations
 * from an offline Helm render.
 *
 * Groups observations by workload, namespace, container kind, and container name.
 * Detects when different volume sources are assigned to the exact same canonical
 * absolute mount path within one container and preserves all source locations.
 * Leaves dynamic or noncanonical paths and incomplete or failed renders uncertain.
 *
 * Runs strictly offline: never reads mounted content, never invokes Helm, and
 * never contacts Kubernetes.
 */
export function reviewHelmContainerVolumeMounts(
  input: HelmInitVolumeMountsInput,
): HelmInitVolumeMountsResult {
  if (
    !isRecord(input) ||
    !isRecord(input.chart) ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.observations) ||
    input.observations.length > HELM_INIT_VOLUME_MOUNT_LIMITS.maxObservations
  ) {
    failInvalid();
  }

  const chart: HelmMountChartIdentity = { name: input.chart.name, version: input.chart.version };
  const renderRevision = input.renderRevision;
  const normalizedObservations: HelmVolumeMountObservation[] = [];

  for (const raw of input.observations) {
    if (
      !isRecord(raw) ||
      hasForbiddenKey(raw) ||
      !isRecord(raw.workload) ||
      hasForbiddenKey(raw.workload) ||
      !identifier(raw.workload.apiVersion) ||
      !identifier(raw.workload.kind) ||
      !identifier(raw.workload.name) ||
      (raw.workload.namespace !== undefined && !identifier(raw.workload.namespace)) ||
      !isRecord(raw.container) ||
      hasForbiddenKey(raw.container) ||
      (raw.container.kind !== 'container' && raw.container.kind !== 'initContainer') ||
      !identifier(raw.container.name) ||
      !identifier(raw.volumeName) ||
      !mountPathStringValid(raw.mountPath) ||
      !isRecord(raw.source) ||
      hasForbiddenKey(raw.source) ||
      !templatePathValid(raw.source.templatePath) ||
      !nonNegativeSafeInteger(raw.source.documentIndex) ||
      (raw.source.mountIndex !== undefined && !nonNegativeSafeInteger(raw.source.mountIndex))
    ) {
      failInvalid();
    }

    normalizedObservations.push({
      workload: {
        apiVersion: raw.workload.apiVersion,
        kind: raw.workload.kind,
        name: raw.workload.name,
        ...(raw.workload.namespace === undefined ? {} : { namespace: raw.workload.namespace }),
      },
      container: {
        kind: raw.container.kind,
        name: raw.container.name,
      },
      volumeName: raw.volumeName,
      mountPath: raw.mountPath,
      source: {
        templatePath: raw.source.templatePath,
        documentIndex: raw.source.documentIndex,
        ...(raw.source.mountIndex === undefined ? {} : { mountIndex: raw.source.mountIndex }),
      },
    });
  }

  if (input.completeness !== 'complete') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      status: 'inconclusive',
      groups: [],
      collisions: [],
      uncertainMounts: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          completeness: input.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      duplicateObservationCount: 0,
      evidenceCeiling: 'static_tool',
    };
  }

  const seenObservations = new Set<string>();
  let duplicateObservationCount = 0;

  interface MutableGroup {
    readonly workload: HelmMountWorkload;
    readonly container: HelmMountContainer;
    readonly mounts: HelmNormalizedMountEntry[];
    readonly byCanonicalPath: Map<string, Map<string, HelmMountSourceLocation[]>>;
  }

  const groupMap = new Map<string, MutableGroup>();
  const uncertainMounts: HelmUncertainVolumeMount[] = [];

  for (const observation of normalizedObservations) {
    const obsKey = observationKeyOf(observation);
    if (seenObservations.has(obsKey)) {
      duplicateObservationCount += 1;
      continue;
    }
    seenObservations.add(obsKey);

    const gKey = groupKeyOf(observation.workload, observation.container);
    let group = groupMap.get(gKey);
    if (!group) {
      if (groupMap.size >= HELM_INIT_VOLUME_MOUNT_LIMITS.maxGroups) {
        throw new Error(RESOURCE_LIMIT);
      }
      group = {
        workload: observation.workload,
        container: observation.container,
        mounts: [],
        byCanonicalPath: new Map(),
      };
      groupMap.set(gKey, group);
    }

    const pathStatus = classifyMountPath(observation.mountPath);
    group.mounts.push({
      volumeName: observation.volumeName,
      mountPath: observation.mountPath,
      pathStatus,
      source: observation.source,
    });

    if (pathStatus !== 'canonical') {
      if (uncertainMounts.length >= HELM_INIT_VOLUME_MOUNT_LIMITS.maxUncertainMounts) {
        throw new Error(RESOURCE_LIMIT);
      }
      uncertainMounts.push({
        code: 'uncertain-volume-mount-path',
        reason: pathStatus,
        evidenceLevel: 'static_tool',
        workload: observation.workload,
        container: observation.container,
        volumeName: observation.volumeName,
        mountPath: observation.mountPath,
        source: observation.source,
      });
      continue;
    }

    let volumesAtPath = group.byCanonicalPath.get(observation.mountPath);
    if (!volumesAtPath) {
      volumesAtPath = new Map();
      group.byCanonicalPath.set(observation.mountPath, volumesAtPath);
    }
    let sources = volumesAtPath.get(observation.volumeName);
    if (!sources) {
      sources = [];
      volumesAtPath.set(observation.volumeName, sources);
    }
    sources.push(observation.source);
  }

  const groups: HelmContainerMountGroup[] = [];
  const collisions: HelmVolumeMountPathCollision[] = [];

  for (const group of groupMap.values()) {
    group.mounts.sort(
      (a, b) =>
        compareText(a.mountPath, b.mountPath) ||
        compareText(a.volumeName, b.volumeName) ||
        compareSource(a.source, b.source),
    );
    groups.push({
      workload: group.workload,
      container: group.container,
      mounts: group.mounts,
    });

    for (const [mountPath, volumesAtPath] of group.byCanonicalPath.entries()) {
      if (volumesAtPath.size < 2) continue;
      if (collisions.length >= HELM_INIT_VOLUME_MOUNT_LIMITS.maxCollisions) {
        throw new Error(RESOURCE_LIMIT);
      }

      const volumes: HelmCollidingVolumeSource[] = [...volumesAtPath.entries()]
        .map(([volumeName, sources]) => ({
          volumeName,
          sources: [...sources].sort(compareSource),
        }))
        .sort((a, b) => compareText(a.volumeName, b.volumeName));

      collisions.push({
        code: 'volume-mount-path-collision',
        evidenceLevel: 'static_tool',
        workload: group.workload,
        container: group.container,
        mountPath,
        volumes,
      });
    }
  }

  groups.sort(compareGroupIdentity);
  collisions.sort((a, b) => compareGroupIdentity(a, b) || compareText(a.mountPath, b.mountPath));
  uncertainMounts.sort(
    (a, b) =>
      compareGroupIdentity(a, b) ||
      compareText(a.reason, b.reason) ||
      compareText(a.mountPath, b.mountPath) ||
      compareText(a.volumeName, b.volumeName) ||
      compareSource(a.source, b.source),
  );

  return {
    chart,
    renderRevision,
    completeness: input.completeness,
    status: uncertainMounts.length > 0 ? 'inconclusive' : 'complete',
    groups,
    collisions,
    uncertainMounts,
    diagnostics: [],
    duplicateObservationCount,
    evidenceCeiling: 'static_tool',
  };
}

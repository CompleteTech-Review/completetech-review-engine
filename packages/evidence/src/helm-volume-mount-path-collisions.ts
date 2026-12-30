import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS = {
  maxTemplates: 10_000,
  maxDocuments: 10_000,
  maxContainersPerPod: 256,
  maxMountsPerContainer: 256,
  maxFindings: 10_000,
  maxDiagnostics: 10_000,
} as const;

export interface HelmVolumeMountPathCollisionTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmVolumeMountPathCollisionContainer {
  readonly group: 'containers' | 'initContainers';
  readonly index: number;
  readonly name?: string;
}

export interface HelmVolumeMountPathCollisionResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmVolumeMountPathCollisionFinding {
  readonly code: 'duplicate-volume-mount-path';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmVolumeMountPathCollisionResource;
  readonly container: HelmVolumeMountPathCollisionContainer;
  readonly mountPath: string;
  readonly mountNames: readonly string[];
  readonly mountIndexes: readonly number[];
}

export type HelmVolumeMountPathCollisionDiagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'malformed-pod-spec' | 'unsupported-volume-mount';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeMountPathCollisionResource;
    }
  | {
      readonly code: 'traversal-limit-exceeded';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeMountPathCollisionResource;
      readonly scope: 'containers' | 'initContainers' | 'volumeMounts';
    };

export interface HelmVolumeMountPathCollisionResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmVolumeMountPathCollisionFinding[];
  readonly diagnostics: readonly HelmVolumeMountPathCollisionDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const mountPathValid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.includes('\0');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function getRecord(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const child = own(value, key);
  return isRecord(child) ? child : undefined;
}

function podSpec(doc: Record<string, unknown>, apiVersion: string, kind: string) {
  if (apiVersion === 'v1' && kind === 'Pod') return getRecord(doc, 'spec');
  if (
    apiVersion === 'apps/v1' &&
    ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind)
  ) {
    return getRecord(getRecord(getRecord(doc, 'spec'), 'template'), 'spec');
  }
  if (apiVersion === 'batch/v1' && kind === 'Job') {
    return getRecord(getRecord(getRecord(doc, 'spec'), 'template'), 'spec');
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    return getRecord(
      getRecord(getRecord(getRecord(getRecord(doc, 'spec'), 'jobTemplate'), 'spec'), 'template'),
      'spec',
    );
  }
  return undefined;
}

const findingKey = (item: HelmVolumeMountPathCollisionFinding) =>
  JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
    item.container.group,
    item.container.index,
    item.mountPath,
    item.mountIndexes,
  ]);

/** Checks caller-decoded Helm documents offline for exact duplicate mountPath strings. */
export function checkHelmVolumeMountPathCollisions(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmVolumeMountPathCollisionTemplate[];
}): HelmVolumeMountPathCollisionResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxTemplates
  ) {
    throw new Error('invalid normalized input');
  }
  const chart = { name: input.chart.name, version: input.chart.version };
  const seen = new Set<string>();
  let totalDocuments = 0;
  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seen.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxDocuments
    )
      throw new Error('invalid normalized input');
    seen.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxDocuments) {
      throw new Error('invalid normalized input');
    }
  }
  const empty = (diagnostic: 'render-failed' | 'render-incomplete') => ({
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings: [],
    diagnostics: [{ code: diagnostic, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.completeness === 'failed') return empty('render-failed');
  if (input.completeness === 'incomplete') return empty('render-incomplete');

  const findings: HelmVolumeMountPathCollisionFinding[] = [];
  const diagnostics: HelmVolumeMountPathCollisionDiagnostic[] = [];
  const pushDiagnostic = (diagnostic: HelmVolumeMountPathCollisionDiagnostic) => {
    if (diagnostics.length >= HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };
  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;
      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) continue;
      const spec = podSpec(doc, apiVersion, kind);
      if (!spec) continue;
      const metadata = getRecord(doc, 'metadata');
      const name = metadata ? own(metadata, 'name') : undefined;
      const namespace = metadata ? own(metadata, 'namespace') : undefined;
      if (!identifier(name) || (namespace !== undefined && !identifier(namespace))) continue;
      const resource = {
        apiVersion,
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      };
      const base = {
        evidenceLevel: 'static_tool' as const,
        chart,
        renderRevision: input.renderRevision,
        templatePath: template.path,
        documentIndex,
        resource,
      };
      for (const group of ['containers', 'initContainers'] as const) {
        const rawContainers = own(spec, group);
        if (rawContainers === undefined) continue;
        if (!Array.isArray(rawContainers)) {
          pushDiagnostic({ ...base, code: 'malformed-pod-spec' });
          continue;
        }
        if (rawContainers.length > HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxContainersPerPod) {
          pushDiagnostic({ ...base, code: 'traversal-limit-exceeded', scope: group });
          continue;
        }
        rawContainers.forEach((rawContainer, index) => {
          if (!isRecord(rawContainer)) {
            pushDiagnostic({ ...base, code: 'malformed-pod-spec' });
            return;
          }
          const containerName = own(rawContainer, 'name');
          const container = {
            group,
            index,
            ...(identifier(containerName) ? { name: containerName } : {}),
          };
          const rawMounts = own(rawContainer, 'volumeMounts');
          if (rawMounts === undefined) return;
          if (!Array.isArray(rawMounts)) {
            pushDiagnostic({ ...base, code: 'malformed-pod-spec' });
            return;
          }
          if (rawMounts.length > HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxMountsPerContainer) {
            pushDiagnostic({ ...base, code: 'traversal-limit-exceeded', scope: 'volumeMounts' });
            return;
          }
          const byPath = new Map<string, { names: string[]; indexes: number[] }>();
          rawMounts.forEach((mount, mountIndex) => {
            if (!isRecord(mount)) {
              pushDiagnostic({ ...base, code: 'unsupported-volume-mount' });
              return;
            }
            const mountName = own(mount, 'name');
            const mountPath = own(mount, 'mountPath');
            if (!identifier(mountName) || !mountPathValid(mountPath)) {
              pushDiagnostic({ ...base, code: 'unsupported-volume-mount' });
              return;
            }
            const groupAtPath = byPath.get(mountPath) ?? { names: [], indexes: [] };
            groupAtPath.names.push(mountName);
            groupAtPath.indexes.push(mountIndex);
            byPath.set(mountPath, groupAtPath);
          });
          for (const [mountPath, mounts] of byPath) {
            if (mounts.indexes.length < 2) continue;
            if (findings.length >= HELM_VOLUME_MOUNT_PATH_COLLISION_LIMITS.maxFindings) {
              throw new Error('resource limit');
            }
            findings.push({
              ...base,
              code: 'duplicate-volume-mount-path',
              container,
              mountPath,
              mountNames: mounts.names,
              mountIndexes: mounts.indexes,
            });
          }
        });
      }
    }
  }
  findings.sort((a, b) => compareText(findingKey(a), findingKey(b)));
  diagnostics.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  return {
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

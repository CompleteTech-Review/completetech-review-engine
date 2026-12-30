import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_VOLUME_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxVolumesPerPod: 512,
  maxContainersPerPod: 256,
  maxMountsPerContainer: 256,
  maxClaimTemplatesPerStatefulSet: 256,
  maxFindings: 10000,
  maxDiagnostics: 10000,
} as const;

export const SUPPORTED_VOLUME_SOURCES = [
  'configMap',
  'csi',
  'downwardAPI',
  'emptyDir',
  'ephemeral',
  'hostPath',
  'nfs',
  'persistentVolumeClaim',
  'projected',
  'secret',
] as const;

const SUPPORTED_SOURCE_SET = new Set<string>(SUPPORTED_VOLUME_SOURCES);

export interface HelmDecodedTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmVolumeResourceIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export type HelmContainerGroup = 'containers' | 'initContainers';

export interface HelmContainerLocation {
  readonly group: HelmContainerGroup;
  readonly index: number;
  readonly name?: string;
}

export interface HelmVolumeReferenceFinding {
  readonly code: 'dangling-volume-mount';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmVolumeResourceIdentity;
  readonly container: HelmContainerLocation;
  readonly mountName: string;
  readonly mountPath?: string;
}

export type HelmVolumeReferenceDiagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'duplicate-volume-name' | 'unsupported-volume-source';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly volumeName: string;
    }
  | {
      readonly code: 'statefulset-claim-excluded';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly container: HelmContainerLocation;
      readonly mountName: string;
    }
  | {
      readonly code: 'traversal-limit-exceeded';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly scope:
        'volumes' | 'containers' | 'initContainers' | 'volumeMounts' | 'volumeClaimTemplates';
    }
  | {
      readonly code: 'malformed-pod-spec' | 'unsupported-volume-mount';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
    };

export interface HelmVolumeReferenceResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmVolumeReferenceFinding[];
  readonly diagnostics: readonly HelmVolumeReferenceDiagnostic[];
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

function extractPodSpec(
  doc: Record<string, unknown>,
  apiVersion: string,
  kind: string,
): { readonly podSpec: Record<string, unknown>; readonly isStatefulSet: boolean } | undefined {
  if (apiVersion === 'v1' && kind === 'Pod') {
    const spec = getRecord(doc, 'spec');
    return spec ? { podSpec: spec, isStatefulSet: false } : undefined;
  }
  if (
    (apiVersion === 'apps/v1' &&
      (kind === 'Deployment' ||
        kind === 'ReplicaSet' ||
        kind === 'DaemonSet' ||
        kind === 'StatefulSet')) ||
    (apiVersion === 'batch/v1' && kind === 'Job')
  ) {
    const spec = getRecord(doc, 'spec');
    const template = getRecord(spec, 'template');
    const podSpec = getRecord(template, 'spec');
    return podSpec
      ? { podSpec, isStatefulSet: apiVersion === 'apps/v1' && kind === 'StatefulSet' }
      : undefined;
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    const spec = getRecord(doc, 'spec');
    const jobTemplate = getRecord(spec, 'jobTemplate');
    const jobSpec = getRecord(jobTemplate, 'spec');
    const template = getRecord(jobSpec, 'template');
    const podSpec = getRecord(template, 'spec');
    return podSpec ? { podSpec, isStatefulSet: false } : undefined;
  }
  return undefined;
}

function sortKey(item: HelmVolumeReferenceFinding): string {
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
    item.container.group,
    item.container.index,
    item.mountName,
    item.mountPath ?? null,
  ]);
}

function diagnosticSortKey(item: HelmVolumeReferenceDiagnostic): string {
  if (!('templatePath' in item)) {
    return JSON.stringify([item.code]);
  }
  const volumeOrMount =
    'volumeName' in item ? item.volumeName : 'mountName' in item ? item.mountName : null;
  const scope = 'scope' in item ? item.scope : null;
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.code,
    item.resource.kind,
    item.resource.name,
    volumeOrMount,
    scope,
  ]);
}

/**
 * Validates pod volume mount references in caller-decoded Helm render documents.
 * Runs strictly offline: never invokes Helm or contacts Kubernetes.
 */
export function validateHelmVolumeReferences(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmDecodedTemplate[];
}): HelmVolumeReferenceResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_VOLUME_LIMITS.maxTemplates
  ) {
    throw new Error('invalid normalized input');
  }

  const chart: HelmChartIdentity = { name: input.chart.name, version: input.chart.version };
  const renderRevision = input.renderRevision;
  const seenTemplatePaths = new Set<string>();
  let totalDocuments = 0;

  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seenTemplatePaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_VOLUME_LIMITS.maxDocuments
    ) {
      throw new Error('invalid normalized input');
    }
    seenTemplatePaths.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_VOLUME_LIMITS.maxDocuments) {
      throw new Error('invalid normalized input');
    }
  }

  if (input.completeness === 'failed') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      findings: [],
      diagnostics: [{ code: 'render-failed', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }
  if (input.completeness === 'incomplete') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      findings: [],
      diagnostics: [{ code: 'render-incomplete', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    };
  }

  const findings: HelmVolumeReferenceFinding[] = [];
  const diagnostics: HelmVolumeReferenceDiagnostic[] = [];

  const pushDiagnostic = (diagnostic: HelmVolumeReferenceDiagnostic) => {
    if (diagnostics.length >= HELM_VOLUME_LIMITS.maxDiagnostics) throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const pushFinding = (finding: HelmVolumeReferenceFinding) => {
    if (findings.length >= HELM_VOLUME_LIMITS.maxFindings) throw new Error('resource limit');
    findings.push(finding);
  };

  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;

      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) continue;

      const extracted = extractPodSpec(doc, apiVersion, kind);
      if (!extracted) continue;

      const metadata = getRecord(doc, 'metadata');
      const name = metadata ? own(metadata, 'name') : undefined;
      if (!identifier(name)) continue;

      const rawNamespace = metadata ? own(metadata, 'namespace') : undefined;
      if (rawNamespace !== undefined && !identifier(rawNamespace)) continue;

      const resource: HelmVolumeResourceIdentity = {
        apiVersion,
        kind,
        name,
        ...(rawNamespace === undefined ? {} : { namespace: rawNamespace }),
      };

      const { podSpec, isStatefulSet } = extracted;
      const baseContext = {
        evidenceLevel: 'static_tool' as const,
        chart,
        renderRevision,
        templatePath: template.path,
        documentIndex,
        resource,
      };

      const rawVolumes = own(podSpec, 'volumes');
      const declaredVolumes = new Set<string>();
      const duplicateVolumes = new Set<string>();
      let suppressMissesForPod = false;

      if (rawVolumes !== undefined) {
        if (!Array.isArray(rawVolumes)) {
          suppressMissesForPod = true;
          pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
        } else if (rawVolumes.length > HELM_VOLUME_LIMITS.maxVolumesPerPod) {
          suppressMissesForPod = true;
          pushDiagnostic({ ...baseContext, code: 'traversal-limit-exceeded', scope: 'volumes' });
        } else {
          for (const entry of rawVolumes) {
            if (!isRecord(entry)) {
              suppressMissesForPod = true;
              pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
              continue;
            }
            const volumeName = own(entry, 'name');
            if (!identifier(volumeName)) {
              suppressMissesForPod = true;
              pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
              continue;
            }
            if (declaredVolumes.has(volumeName)) {
              suppressMissesForPod = true;
              if (!duplicateVolumes.has(volumeName)) {
                duplicateVolumes.add(volumeName);
                pushDiagnostic({
                  ...baseContext,
                  code: 'duplicate-volume-name',
                  volumeName,
                });
              }
              continue;
            }
            declaredVolumes.add(volumeName);

            const sourceKeys = Object.keys(entry).filter((key) => key !== 'name');
            if (
              sourceKeys.length !== 1 ||
              !SUPPORTED_SOURCE_SET.has(sourceKeys[0]!) ||
              !isRecord(own(entry, sourceKeys[0]!))
            ) {
              pushDiagnostic({
                ...baseContext,
                code: 'unsupported-volume-source',
                volumeName,
              });
            }
          }
        }
      }

      const generatedClaims = new Set<string>();
      if (isStatefulSet) {
        const spec = getRecord(doc, 'spec');
        const rawClaims = spec ? own(spec, 'volumeClaimTemplates') : undefined;
        if (rawClaims !== undefined) {
          if (!Array.isArray(rawClaims)) {
            suppressMissesForPod = true;
            pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
          } else if (rawClaims.length > HELM_VOLUME_LIMITS.maxClaimTemplatesPerStatefulSet) {
            suppressMissesForPod = true;
            pushDiagnostic({
              ...baseContext,
              code: 'traversal-limit-exceeded',
              scope: 'volumeClaimTemplates',
            });
          } else {
            for (const claim of rawClaims) {
              const claimMeta = getRecord(claim, 'metadata');
              const claimName = claimMeta ? own(claimMeta, 'name') : undefined;
              if (!identifier(claimName)) {
                suppressMissesForPod = true;
                pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
              } else {
                generatedClaims.add(claimName);
              }
            }
          }
        }
      }

      const groups: readonly HelmContainerGroup[] = ['containers', 'initContainers'];
      for (const group of groups) {
        const rawContainers = own(podSpec, group);
        if (rawContainers === undefined) continue;
        if (!Array.isArray(rawContainers)) {
          pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
          continue;
        }
        if (rawContainers.length > HELM_VOLUME_LIMITS.maxContainersPerPod) {
          pushDiagnostic({ ...baseContext, code: 'traversal-limit-exceeded', scope: group });
          continue;
        }

        for (let index = 0; index < rawContainers.length; index += 1) {
          const container = rawContainers[index];
          if (!isRecord(container)) {
            pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
            continue;
          }
          const rawContainerName = own(container, 'name');
          const containerLocation: HelmContainerLocation = {
            group,
            index,
            ...(identifier(rawContainerName) ? { name: rawContainerName } : {}),
          };

          const rawMounts = own(container, 'volumeMounts');
          if (rawMounts === undefined) continue;
          if (!Array.isArray(rawMounts)) {
            pushDiagnostic({ ...baseContext, code: 'malformed-pod-spec' });
            continue;
          }
          if (rawMounts.length > HELM_VOLUME_LIMITS.maxMountsPerContainer) {
            pushDiagnostic({
              ...baseContext,
              code: 'traversal-limit-exceeded',
              scope: 'volumeMounts',
            });
            continue;
          }

          for (const mount of rawMounts) {
            if (!isRecord(mount)) {
              pushDiagnostic({ ...baseContext, code: 'unsupported-volume-mount' });
              continue;
            }
            const mountName = own(mount, 'name');
            if (!identifier(mountName)) {
              pushDiagnostic({ ...baseContext, code: 'unsupported-volume-mount' });
              continue;
            }
            if (suppressMissesForPod) continue;
            if (declaredVolumes.has(mountName)) continue;
            if (isStatefulSet && generatedClaims.has(mountName)) {
              pushDiagnostic({
                ...baseContext,
                code: 'statefulset-claim-excluded',
                container: containerLocation,
                mountName,
              });
              continue;
            }
            const rawMountPath = own(mount, 'mountPath');
            pushFinding({
              ...baseContext,
              code: 'dangling-volume-mount',
              container: containerLocation,
              mountName,
              ...(mountPathValid(rawMountPath) ? { mountPath: rawMountPath } : {}),
            });
          }
        }
      }
    }
  }

  findings.sort((a, b) => compareText(sortKey(a), sortKey(b)));
  diagnostics.sort((a, b) => compareText(diagnosticSortKey(a), diagnosticSortKey(b)));

  return {
    chart,
    renderRevision,
    completeness: input.completeness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';
import type {
  HelmContainerGroup,
  HelmDecodedTemplate,
  HelmVolumeResourceIdentity,
} from './helm-volume-references.js';

export const HELM_CONTAINER_NAME_CONFLICT_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxContainersPerPod: 256,
  maxFindings: 10000,
  maxDiagnostics: 10000,
} as const;

export interface HelmContainerOccurrence {
  readonly group: HelmContainerGroup;
  readonly index: number;
}

export interface HelmContainerNameConflictFinding {
  readonly code: 'duplicate-container-name';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmVolumeResourceIdentity;
  readonly containerName: string;
  readonly occurrences: readonly HelmContainerOccurrence[];
}

export type HelmContainerNameConflictDiagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'malformed-container-list';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly group: HelmContainerGroup;
    }
  | {
      readonly code: 'malformed-container-entry' | 'invalid-container-name';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly group: HelmContainerGroup;
      readonly index: number;
    }
  | {
      readonly code: 'traversal-limit-exceeded';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmVolumeResourceIdentity;
      readonly scope: HelmContainerGroup;
    };

export interface HelmContainerNameConflictResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmContainerNameConflictFinding[];
  readonly diagnostics: readonly HelmContainerNameConflictDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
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
): Record<string, unknown> | undefined {
  if (apiVersion === 'v1' && kind === 'Pod') {
    return getRecord(doc, 'spec');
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
    return getRecord(template, 'spec');
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    const spec = getRecord(doc, 'spec');
    const jobTemplate = getRecord(spec, 'jobTemplate');
    const jobSpec = getRecord(jobTemplate, 'spec');
    const template = getRecord(jobSpec, 'template');
    return getRecord(template, 'spec');
  }
  return undefined;
}

function findingSortKey(item: HelmContainerNameConflictFinding): string {
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
    item.containerName,
  ]);
}

function diagnosticSortKey(item: HelmContainerNameConflictDiagnostic): string {
  if (!('templatePath' in item)) {
    return JSON.stringify([item.code]);
  }
  const groupOrScope = 'group' in item ? item.group : item.scope;
  const index = 'index' in item ? item.index : null;
  return JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.code,
    item.resource.kind,
    item.resource.name,
    groupOrScope,
    index,
  ]);
}

/**
 * Checks container name uniqueness within each pod template in caller-decoded Helm render documents.
 * Runs strictly offline: never invokes Helm or contacts Kubernetes.
 */
export function findHelmContainerNameConflicts(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmDecodedTemplate[];
}): HelmContainerNameConflictResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxTemplates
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
      template.documents.length > HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxDocuments
    ) {
      throw new Error('invalid normalized input');
    }
    seenTemplatePaths.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxDocuments) {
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

  const findings: HelmContainerNameConflictFinding[] = [];
  const diagnostics: HelmContainerNameConflictDiagnostic[] = [];

  const pushDiagnostic = (diagnostic: HelmContainerNameConflictDiagnostic) => {
    if (diagnostics.length >= HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };
  const pushFinding = (finding: HelmContainerNameConflictFinding) => {
    if (findings.length >= HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxFindings) {
      throw new Error('resource limit');
    }
    findings.push(finding);
  };

  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;

      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) continue;

      const podSpec = extractPodSpec(doc, apiVersion, kind);
      if (!podSpec) continue;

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

      const baseContext = {
        evidenceLevel: 'static_tool' as const,
        chart,
        renderRevision,
        templatePath: template.path,
        documentIndex,
        resource,
      };

      const occurrencesByName = new Map<string, HelmContainerOccurrence[]>();
      const groups: readonly HelmContainerGroup[] = ['containers', 'initContainers'];

      for (const group of groups) {
        const rawContainers = own(podSpec, group);
        if (rawContainers === undefined) continue;
        if (!Array.isArray(rawContainers)) {
          pushDiagnostic({ ...baseContext, code: 'malformed-container-list', group });
          continue;
        }
        if (rawContainers.length > HELM_CONTAINER_NAME_CONFLICT_LIMITS.maxContainersPerPod) {
          pushDiagnostic({ ...baseContext, code: 'traversal-limit-exceeded', scope: group });
          continue;
        }

        for (let index = 0; index < rawContainers.length; index += 1) {
          const container = rawContainers[index];
          if (!isRecord(container)) {
            pushDiagnostic({ ...baseContext, code: 'malformed-container-entry', group, index });
            continue;
          }
          const containerName = own(container, 'name');
          if (!identifier(containerName)) {
            pushDiagnostic({ ...baseContext, code: 'invalid-container-name', group, index });
            continue;
          }
          const list = occurrencesByName.get(containerName);
          if (list) {
            list.push({ group, index });
          } else {
            occurrencesByName.set(containerName, [{ group, index }]);
          }
        }
      }

      for (const [containerName, occurrences] of occurrencesByName) {
        if (occurrences.length < 2) continue;
        pushFinding({
          ...baseContext,
          code: 'duplicate-container-name',
          containerName,
          occurrences,
        });
      }
    }
  }

  findings.sort((a, b) => compareText(findingSortKey(a), findingSortKey(b)));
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

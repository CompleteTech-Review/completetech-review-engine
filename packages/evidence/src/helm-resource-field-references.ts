import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_RESOURCE_FIELD_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxContainersPerPod: 256,
  maxEnvPerContainer: 256,
  maxFindings: 10000,
  maxDiagnostics: 10000,
} as const;

export interface HelmResourceFieldTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmResourceFieldResourceIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmResourceFieldFinding {
  readonly code: 'missing-container' | 'ambiguous-container';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: HelmResourceFieldResourceIdentity;
  readonly container: {
    readonly group: 'containers' | 'initContainers';
    readonly index: number;
    readonly name?: string;
  };
  readonly envName: string;
  readonly referencedContainerName: string;
}

export type HelmResourceFieldDiagnostic =
  | { readonly code: 'render-failed' | 'render-incomplete'; readonly evidenceLevel: 'static_tool' }
  | {
      readonly code: 'malformed-pod-spec' | 'traversal-limit-exceeded';
      readonly evidenceLevel: 'static_tool';
      readonly chart: HelmChartIdentity;
      readonly renderRevision: string;
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: HelmResourceFieldResourceIdentity;
      readonly scope?: 'containers' | 'initContainers' | 'env';
    };

export interface HelmResourceFieldReferenceResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmResourceFieldFinding[];
  readonly diagnostics: readonly HelmResourceFieldDiagnostic[];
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

function extractPodSpec(doc: Record<string, unknown>, apiVersion: string, kind: string) {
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

const findingKey = (item: HelmResourceFieldFinding) =>
  JSON.stringify([
    item.templatePath,
    item.documentIndex,
    item.resource.apiVersion,
    item.resource.kind,
    item.resource.name,
    item.resource.namespace ?? null,
    item.container.group,
    item.container.index,
    item.envName,
    item.referencedContainerName,
  ]);
const diagnosticKey = (item: HelmResourceFieldDiagnostic) => JSON.stringify(item);

/** Checks resourceFieldRef.containerName targets in caller-decoded Helm render documents. */
export function validateHelmResourceFieldReferences(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmResourceFieldTemplate[];
}): HelmResourceFieldReferenceResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_RESOURCE_FIELD_LIMITS.maxTemplates
  )
    throw new Error('invalid normalized input');

  const seenPaths = new Set<string>();
  let totalDocuments = 0;
  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      seenPaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_RESOURCE_FIELD_LIMITS.maxDocuments
    ) {
      throw new Error('invalid normalized input');
    }
    seenPaths.add(template.path);
    totalDocuments += template.documents.length;
    if (totalDocuments > HELM_RESOURCE_FIELD_LIMITS.maxDocuments)
      throw new Error('invalid normalized input');
  }
  const chart = { name: input.chart.name, version: input.chart.version };
  const renderRevision = input.renderRevision;
  if (input.completeness !== 'complete') {
    return {
      chart,
      renderRevision,
      completeness: input.completeness,
      findings: [],
      diagnostics: [
        {
          code: input.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const findings: HelmResourceFieldFinding[] = [];
  const diagnostics: HelmResourceFieldDiagnostic[] = [];
  const addDiagnostic = (item: HelmResourceFieldDiagnostic) => {
    if (diagnostics.length >= HELM_RESOURCE_FIELD_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(item);
  };
  const addFinding = (item: HelmResourceFieldFinding) => {
    if (findings.length >= HELM_RESOURCE_FIELD_LIMITS.maxFindings)
      throw new Error('resource limit');
    findings.push(item);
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
        renderRevision,
        templatePath: template.path,
        documentIndex,
        resource,
      };
      const groups = ['containers', 'initContainers'] as const;
      const containers: {
        group: (typeof groups)[number];
        index: number;
        value: Record<string, unknown>;
        name?: string;
      }[] = [];
      let incomplete = false;
      for (const group of groups) {
        const raw = own(podSpec, group);
        if (raw === undefined) continue;
        if (!Array.isArray(raw)) {
          incomplete = true;
          addDiagnostic({ ...base, code: 'malformed-pod-spec' });
          continue;
        }
        if (raw.length > HELM_RESOURCE_FIELD_LIMITS.maxContainersPerPod) {
          incomplete = true;
          addDiagnostic({ ...base, code: 'traversal-limit-exceeded', scope: group });
          continue;
        }
        raw.forEach((value, index) => {
          if (!isRecord(value)) {
            incomplete = true;
            addDiagnostic({ ...base, code: 'malformed-pod-spec' });
          } else {
            const rawName = own(value, 'name');
            containers.push({
              group,
              index,
              value,
              ...(identifier(rawName) ? { name: rawName } : {}),
            });
            if (!identifier(rawName)) {
              incomplete = true;
              addDiagnostic({ ...base, code: 'malformed-pod-spec' });
            }
          }
        });
      }
      for (const declaring of containers) {
        const rawEnv = own(declaring.value, 'env');
        if (rawEnv === undefined) continue;
        if (!Array.isArray(rawEnv)) {
          addDiagnostic({ ...base, code: 'malformed-pod-spec' });
          continue;
        }
        if (rawEnv.length > HELM_RESOURCE_FIELD_LIMITS.maxEnvPerContainer) {
          addDiagnostic({ ...base, code: 'traversal-limit-exceeded', scope: 'env' });
          continue;
        }
        for (const env of rawEnv) {
          if (!isRecord(env)) {
            addDiagnostic({ ...base, code: 'malformed-pod-spec' });
            continue;
          }
          const envName = own(env, 'name');
          const valueFrom = getRecord(env, 'valueFrom');
          const resourceFieldRef = getRecord(valueFrom, 'resourceFieldRef');
          if (!resourceFieldRef || !identifier(envName)) continue;
          const explicitName = own(resourceFieldRef, 'containerName');
          if (explicitName === undefined) continue; // Kubernetes defaults to the declaring container.
          if (!identifier(explicitName)) {
            addDiagnostic({ ...base, code: 'malformed-pod-spec' });
            continue;
          }
          if (incomplete) continue;
          const matches = containers.filter((candidate) => candidate.name === explicitName);
          if (matches.length === 1) continue;
          addFinding({
            ...base,
            code: matches.length === 0 ? 'missing-container' : 'ambiguous-container',
            container: {
              group: declaring.group,
              index: declaring.index,
              ...(declaring.name ? { name: declaring.name } : {}),
            },
            envName,
            referencedContainerName: explicitName,
          });
        }
      }
    }
  }
  findings.sort((a, b) => compareText(findingKey(a), findingKey(b)));
  diagnostics.sort((a, b) => compareText(diagnosticKey(a), diagnosticKey(b)));
  return {
    chart,
    renderRevision,
    completeness: input.completeness,
    findings,
    diagnostics,
    evidenceCeiling: 'static_tool',
  };
}

import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

const LIMITS = {
  templates: 10000,
  documents: 10000,
  resources: 10000,
  volumes: 512,
  findings: 10000,
  diagnostics: 10000,
} as const;

export interface HelmPvcVolumeLinkFinding {
  readonly code: 'missing-persistent-volume-claim';
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly resource: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace: string;
  };
  readonly volumeName: string;
  readonly claim: { readonly namespace: string; readonly name: string };
}

export type HelmPvcVolumeLinkDiagnostic =
  | {
      readonly code: 'render-failed' | 'render-incomplete' | 'claim-coverage-incomplete';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code:
        | 'duplicate-persistent-volume-claim'
        | 'statefulset-generated-claim'
        | 'malformed-pvc-volume';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource?: {
        readonly apiVersion: string;
        readonly kind: string;
        readonly name: string;
        readonly namespace: string;
      };
      readonly volumeName?: string;
      readonly claim?: { readonly namespace: string; readonly name: string };
    }
  | {
      readonly code: 'traversal-limit-exceeded';
      readonly evidenceLevel: 'static_tool';
      readonly templatePath: string;
      readonly documentIndex: number;
    };

export interface HelmPvcVolumeLinkResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmPvcVolumeLinkFinding[];
  readonly diagnostics: readonly HelmPvcVolumeLinkDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

type Template = { readonly path: string; readonly documents: readonly unknown[] };
type Coverage = { readonly complete: boolean; readonly includesExternalResources: boolean };
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const get = (value: unknown, key: string): unknown => (record(value) ? value[key] : undefined);
const valid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const namespaceOf = (value: unknown): string =>
  value === undefined ? 'default' : valid(value) ? value : '';
const identityKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const compare = (a: unknown, b: unknown) => JSON.stringify(a).localeCompare(JSON.stringify(b));

function podSpec(
  doc: Record<string, unknown>,
  apiVersion: string,
  kind: string,
): Record<string, unknown> | undefined {
  if (apiVersion === 'v1' && kind === 'Pod')
    return record(get(doc, 'spec')) ? (get(doc, 'spec') as Record<string, unknown>) : undefined;
  if (
    (apiVersion === 'apps/v1' &&
      ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind)) ||
    (apiVersion === 'batch/v1' && kind === 'Job')
  ) {
    const spec = get(doc, 'spec');
    const template = get(spec, 'template');
    return record(get(template, 'spec'))
      ? (get(template, 'spec') as Record<string, unknown>)
      : undefined;
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    const spec = get(doc, 'spec');
    const jobTemplate = get(spec, 'jobTemplate');
    const jobSpec = get(jobTemplate, 'spec');
    const template = get(jobSpec, 'template');
    return record(get(template, 'spec'))
      ? (get(template, 'spec') as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

/** Links normalized rendered PVC inventory to PVC volume references, without cluster access. */
export function validateHelmPvcVolumeLinks(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly claimCoverage: Coverage;
  readonly templates: readonly Template[];
}): HelmPvcVolumeLinkResult {
  if (
    !input ||
    !input.chart ||
    !valid(input.chart.name) ||
    !valid(input.chart.version) ||
    !valid(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !input.claimCoverage ||
    typeof input.claimCoverage.complete !== 'boolean' ||
    typeof input.claimCoverage.includesExternalResources !== 'boolean' ||
    !Array.isArray(input.templates) ||
    input.templates.length > LIMITS.templates
  )
    throw new Error('invalid normalized input');
  const paths = new Set<string>();
  let count = 0;
  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      paths.has(template.path) ||
      !Array.isArray(template.documents)
    )
      throw new Error('invalid normalized input');
    paths.add(template.path);
    count += template.documents.length;
    if (count > LIMITS.documents) throw new Error('invalid normalized input');
  }
  const chart = { name: input.chart.name, version: input.chart.version };
  const base = {
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings: [] as HelmPvcVolumeLinkFinding[],
    diagnostics: [] as HelmPvcVolumeLinkDiagnostic[],
    evidenceCeiling: 'static_tool' as const,
  };
  if (input.completeness !== 'complete')
    return {
      ...base,
      diagnostics: [
        {
          code: input.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
    };

  const pushDiagnostic = (diagnostic: HelmPvcVolumeLinkDiagnostic) => {
    if (base.diagnostics.length >= LIMITS.diagnostics) throw new Error('resource limit');
    base.diagnostics.push(diagnostic);
  };
  const pvcInventory = new Map<
    string,
    {
      readonly templatePath: string;
      readonly documentIndex: number;
      readonly resource: {
        readonly apiVersion: string;
        readonly kind: string;
        readonly name: string;
        readonly namespace: string;
      };
    }[]
  >();
  let inventoryCount = 0;
  for (const template of input.templates)
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (
        !record(doc) ||
        get(doc, 'apiVersion') !== 'v1' ||
        get(doc, 'kind') !== 'PersistentVolumeClaim'
      )
        continue;
      inventoryCount += 1;
      if (inventoryCount > LIMITS.resources) throw new Error('invalid normalized input');
      const metadata = get(doc, 'metadata');
      const name = get(metadata, 'name');
      const namespace = namespaceOf(get(metadata, 'namespace'));
      if (!valid(name) || !namespace) continue;
      const key = identityKey(namespace, name);
      const entries = pvcInventory.get(key) ?? [];
      entries.push({
        templatePath: template.path,
        documentIndex,
        resource: { apiVersion: 'v1', kind: 'PersistentVolumeClaim', name, namespace },
      });
      pvcInventory.set(key, entries);
    }
  const duplicateKeys = new Set(
    [...pvcInventory].filter(([, entries]) => entries.length > 1).map(([key]) => key),
  );
  for (const key of [...duplicateKeys].sort()) {
    const [namespace, name] = JSON.parse(key) as [string, string];
    for (const entry of pvcInventory.get(key) ?? [])
      pushDiagnostic({
        code: 'duplicate-persistent-volume-claim',
        evidenceLevel: 'static_tool',
        ...entry,
        claim: { namespace, name },
      });
  }
  const canReportMissing =
    input.claimCoverage.complete && input.claimCoverage.includesExternalResources;
  if (!canReportMissing)
    pushDiagnostic({ code: 'claim-coverage-incomplete', evidenceLevel: 'static_tool' });

  for (const template of input.templates)
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!record(doc)) continue;
      const apiVersion = get(doc, 'apiVersion');
      const kind = get(doc, 'kind');
      if (!valid(apiVersion) || !valid(kind) || kind === 'PersistentVolumeClaim') continue;
      const spec = podSpec(doc, apiVersion, kind);
      if (!spec) continue;
      const metadata = get(doc, 'metadata');
      const name = get(metadata, 'name');
      const namespace = namespaceOf(get(metadata, 'namespace'));
      if (!valid(name) || !namespace) continue;
      const resource = { apiVersion, kind, name, namespace };
      const volumes = get(spec, 'volumes');
      if (!Array.isArray(volumes)) continue;
      if (volumes.length > LIMITS.volumes) {
        pushDiagnostic({
          code: 'traversal-limit-exceeded',
          evidenceLevel: 'static_tool',
          templatePath: template.path,
          documentIndex,
        });
        continue;
      }
      const claimTemplates =
        kind === 'StatefulSet' ? get(get(doc, 'spec'), 'volumeClaimTemplates') : undefined;
      const generatedNames = Array.isArray(claimTemplates)
        ? claimTemplates.map((entry) => get(get(entry, 'metadata'), 'name')).filter(valid)
        : [];
      for (const volume of volumes) {
        if (
          !record(volume) ||
          !Object.prototype.hasOwnProperty.call(volume, 'persistentVolumeClaim')
        )
          continue;
        const volumeName = get(volume, 'name');
        const claimName = get(get(volume, 'persistentVolumeClaim'), 'claimName');
        if (!valid(volumeName) || !valid(claimName)) {
          pushDiagnostic({
            code: 'malformed-pvc-volume',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            resource,
          });
          continue;
        }
        const claim = { namespace, name: claimName };
        if (
          kind === 'StatefulSet' &&
          generatedNames.some(
            (templateName) =>
              claimName === templateName || claimName.startsWith(`${templateName}-${name}-`),
          )
        ) {
          pushDiagnostic({
            code: 'statefulset-generated-claim',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            resource,
            volumeName,
            claim,
          });
          continue;
        }
        const key = identityKey(namespace, claimName);
        if (duplicateKeys.has(key) || pvcInventory.has(key) || !canReportMissing) continue;
        if (base.findings.length >= LIMITS.findings) throw new Error('resource limit');
        base.findings.push({
          code: 'missing-persistent-volume-claim',
          evidenceLevel: 'static_tool',
          chart,
          renderRevision: input.renderRevision,
          templatePath: template.path,
          documentIndex,
          resource,
          volumeName,
          claim,
        });
      }
    }
  base.findings.sort(compare);
  base.diagnostics.sort(compare);
  return base;
}

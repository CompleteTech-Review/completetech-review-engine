import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_PULL_SECRET_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxReferences: 10000,
  maxFindings: 10000,
} as const;

export interface HelmPullSecretTemplate {
  readonly path: string;
  readonly documents: readonly unknown[];
}

export interface HelmPullSecretNamespace {
  readonly namespace: string;
  readonly status: 'authoritative' | 'external' | 'uncertain';
}

export interface HelmPullSecretIdentity {
  readonly namespace: string;
  readonly name: string;
}

export interface HelmPullSecretInventory {
  readonly namespaces: readonly HelmPullSecretNamespace[];
  readonly secrets: readonly HelmPullSecretIdentity[];
}

export interface HelmPullSecretWorkload {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmPullSecretReferenceEvidence {
  readonly evidenceLevel: 'static_tool';
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly workload: HelmPullSecretWorkload;
  readonly target: { readonly namespace?: string; readonly name: string };
}

export interface HelmPullSecretLinkFinding extends HelmPullSecretReferenceEvidence {
  readonly code: 'missing-secret';
}

export interface HelmPullSecretLinkDiagnostic {
  readonly code: 'render-failed' | 'render-incomplete' | 'malformed-pod-spec';
  readonly evidenceLevel: 'static_tool';
  readonly templatePath?: string;
  readonly documentIndex?: number;
  readonly workload?: HelmPullSecretWorkload;
}

export interface HelmPullSecretLinkResult {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly findings: readonly HelmPullSecretLinkFinding[];
  readonly externalReferences: readonly HelmPullSecretReferenceEvidence[];
  readonly uncertainReferences: readonly HelmPullSecretReferenceEvidence[];
  readonly diagnostics: readonly HelmPullSecretLinkDiagnostic[];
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
const own = (value: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identityKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);
const workloadKey = (workload: HelmPullSecretWorkload) =>
  JSON.stringify([workload.apiVersion, workload.kind, workload.namespace ?? null, workload.name]);

function recordAt(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const result = own(value, key);
  return isRecord(result) ? result : undefined;
}

function podSpec(doc: Record<string, unknown>, apiVersion: string, kind: string) {
  if (apiVersion === 'v1' && kind === 'Pod') return recordAt(doc, 'spec');
  if (
    apiVersion === 'apps/v1' &&
    ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(kind)
  ) {
    return (
      recordAt(recordAt(doc, 'spec'), 'template') &&
      recordAt(recordAt(recordAt(doc, 'spec'), 'template'), 'spec')
    );
  }
  if (apiVersion === 'batch/v1' && kind === 'Job') {
    return recordAt(recordAt(recordAt(doc, 'spec'), 'template'), 'spec');
  }
  if (apiVersion === 'batch/v1' && kind === 'CronJob') {
    return recordAt(
      recordAt(recordAt(recordAt(recordAt(doc, 'spec'), 'jobTemplate'), 'spec'), 'template'),
      'spec',
    );
  }
  return undefined;
}

function exactKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

/** Compares decoded Helm pod template imagePullSecrets to independent identity metadata. */
export function checkHelmPullSecretLinks(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly HelmPullSecretTemplate[];
  readonly inventory: HelmPullSecretInventory;
}): HelmPullSecretLinkResult {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_PULL_SECRET_LIMITS.maxTemplates ||
    !input.inventory ||
    !Array.isArray(input.inventory.namespaces) ||
    input.inventory.namespaces.length > HELM_PULL_SECRET_LIMITS.maxDocuments ||
    !Array.isArray(input.inventory.secrets) ||
    input.inventory.secrets.length > HELM_PULL_SECRET_LIMITS.maxDocuments
  )
    throw new Error('invalid normalized input');

  const namespaces = new Map<string, HelmPullSecretNamespace['status']>();
  for (const entry of input.inventory.namespaces) {
    if (
      !isRecord(entry) ||
      !exactKeys(entry, ['namespace', 'status']) ||
      !identifier(entry.namespace) ||
      !['authoritative', 'external', 'uncertain'].includes(String(entry.status)) ||
      namespaces.has(entry.namespace)
    )
      throw new Error('invalid normalized input');
    namespaces.set(entry.namespace, entry.status as HelmPullSecretNamespace['status']);
  }
  const secrets = new Set<string>();
  for (const secret of input.inventory.secrets) {
    if (
      !isRecord(secret) ||
      !exactKeys(secret, ['namespace', 'name']) ||
      !identifier(secret.namespace) ||
      !identifier(secret.name)
    )
      throw new Error('invalid normalized input');
    const key = identityKey(secret.namespace, secret.name);
    if (secrets.has(key)) throw new Error('invalid normalized input');
    secrets.add(key);
  }

  const seenPaths = new Set<string>();
  let documents = 0;
  for (const template of input.templates) {
    if (
      !isRecord(template) ||
      !exactKeys(template, ['path', 'documents']) ||
      !pathValid(template.path) ||
      seenPaths.has(template.path) ||
      !Array.isArray(template.documents) ||
      template.documents.length > HELM_PULL_SECRET_LIMITS.maxDocuments
    )
      throw new Error('invalid normalized input');
    seenPaths.add(template.path);
    documents += template.documents.length;
    if (documents > HELM_PULL_SECRET_LIMITS.maxDocuments)
      throw new Error('invalid normalized input');
  }

  const chart = { name: input.chart.name, version: input.chart.version };
  const base = {
    chart,
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    findings: [] as HelmPullSecretLinkFinding[],
    externalReferences: [] as HelmPullSecretReferenceEvidence[],
    uncertainReferences: [] as HelmPullSecretReferenceEvidence[],
    diagnostics: [] as HelmPullSecretLinkDiagnostic[],
    evidenceCeiling: 'static_tool' as const,
  };
  if (input.completeness !== 'complete') {
    return {
      ...base,
      diagnostics: [
        {
          code: input.completeness === 'failed' ? 'render-failed' : 'render-incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
    };
  }

  let referenceCount = 0;
  const seenWorkloads = new Set<string>();
  for (const template of input.templates) {
    for (let documentIndex = 0; documentIndex < template.documents.length; documentIndex += 1) {
      const doc = template.documents[documentIndex];
      if (!isRecord(doc)) continue;
      const apiVersion = own(doc, 'apiVersion');
      const kind = own(doc, 'kind');
      if (!identifier(apiVersion) || !identifier(kind)) continue;
      const spec = podSpec(doc, apiVersion, kind);
      if (!spec) continue;
      const metadata = recordAt(doc, 'metadata');
      const name = metadata ? own(metadata, 'name') : undefined;
      const namespace = metadata ? own(metadata, 'namespace') : undefined;
      if (!identifier(name) || (namespace !== undefined && !identifier(namespace))) continue;
      const workload: HelmPullSecretWorkload = {
        apiVersion,
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      };
      const workloadIdentity = workloadKey(workload);
      if (seenWorkloads.has(workloadIdentity)) throw new Error('invalid normalized input');
      seenWorkloads.add(workloadIdentity);
      const refs = own(spec, 'imagePullSecrets');
      if (refs === undefined) continue;
      if (!Array.isArray(refs) || refs.length > HELM_PULL_SECRET_LIMITS.maxReferences) {
        base.diagnostics.push({
          code: 'malformed-pod-spec',
          evidenceLevel: 'static_tool',
          templatePath: template.path,
          documentIndex,
          workload,
        });
        continue;
      }
      referenceCount += refs.length;
      if (referenceCount > HELM_PULL_SECRET_LIMITS.maxReferences)
        throw new Error('invalid normalized input');
      for (const ref of refs) {
        if (!isRecord(ref) || !identifier(own(ref, 'name'))) {
          base.diagnostics.push({
            code: 'malformed-pod-spec',
            evidenceLevel: 'static_tool',
            templatePath: template.path,
            documentIndex,
            workload,
          });
          continue;
        }
        const target = {
          ...(namespace === undefined ? {} : { namespace }),
          name: own(ref, 'name') as string,
        };
        const evidence: HelmPullSecretReferenceEvidence = {
          evidenceLevel: 'static_tool',
          chart,
          renderRevision: input.renderRevision,
          templatePath: template.path,
          documentIndex,
          workload,
          target,
        };
        const status = namespace === undefined ? undefined : namespaces.get(namespace);
        if (secrets.has(identityKey(namespace ?? '', target.name))) continue;
        if (status === 'authoritative') base.findings.push({ code: 'missing-secret', ...evidence });
        else if (status === 'external') base.externalReferences.push(evidence);
        else base.uncertainReferences.push(evidence);
        if (
          base.findings.length + base.externalReferences.length + base.uncertainReferences.length >
          HELM_PULL_SECRET_LIMITS.maxFindings
        ) {
          throw new Error('resource limit');
        }
      }
    }
  }

  const sortEvidence = (a: HelmPullSecretReferenceEvidence, b: HelmPullSecretReferenceEvidence) =>
    compare(
      JSON.stringify([
        a.templatePath,
        a.documentIndex,
        a.workload.apiVersion,
        a.workload.kind,
        a.workload.namespace ?? null,
        a.workload.name,
        a.target.namespace ?? null,
        a.target.name,
      ]),
      JSON.stringify([
        b.templatePath,
        b.documentIndex,
        b.workload.apiVersion,
        b.workload.kind,
        b.workload.namespace ?? null,
        b.workload.name,
        b.target.namespace ?? null,
        b.target.name,
      ]),
    );
  base.findings.sort(sortEvidence);
  base.externalReferences.sort(sortEvidence);
  base.uncertainReferences.sort(sortEvidence);
  base.diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([a.templatePath ?? '', a.documentIndex ?? -1, a.code]),
      JSON.stringify([b.templatePath ?? '', b.documentIndex ?? -1, b.code]),
    ),
  );
  return base;
}

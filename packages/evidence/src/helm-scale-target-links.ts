import type { HelmChartIdentity, HelmRenderCompleteness } from './helm-render-inventory.js';

export const HELM_SCALE_TARGET_LINK_LIMITS = {
  maxTemplates: 10000,
  maxDocuments: 10000,
  maxReferences: 10000,
  maxObservations: 10000,
} as const;

export interface HelmScaleTargetReference {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly hpa: {
    readonly apiVersion: 'autoscaling/v2';
    readonly kind: 'HorizontalPodAutoscaler';
    readonly name: string;
    readonly namespace?: string;
  };
  readonly scaleTargetRef: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
  };
  readonly ownership: 'chart' | 'external';
}

export interface HelmScaleTargetSource {
  readonly templatePath: string;
  readonly documentIndex: number;
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const identityKey = (r: { apiVersion: string; kind: string; name: string; namespace?: string }) =>
  JSON.stringify([r.apiVersion, r.kind, r.name, r.namespace ?? null]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Links caller-decoded HPA references to workload identities in one offline render. */
export function linkHelmScaleTargets(input: {
  readonly chart: HelmChartIdentity;
  readonly renderRevision: string;
  readonly completeness: HelmRenderCompleteness;
  readonly templates: readonly { readonly path: string; readonly documents: readonly unknown[] }[];
  readonly references: readonly HelmScaleTargetReference[];
}) {
  if (
    !input ||
    !input.chart ||
    !identifier(input.chart.name) ||
    !identifier(input.chart.version) ||
    !identifier(input.renderRevision) ||
    !['complete', 'incomplete', 'failed'].includes(input.completeness) ||
    !Array.isArray(input.templates) ||
    input.templates.length > HELM_SCALE_TARGET_LINK_LIMITS.maxTemplates ||
    !Array.isArray(input.references) ||
    input.references.length > HELM_SCALE_TARGET_LINK_LIMITS.maxReferences
  )
    throw new Error('invalid normalized input');

  const paths = new Set<string>();
  const workloads = new Map<string, HelmScaleTargetSource[]>();
  let documentCount = 0;
  for (const template of input.templates) {
    if (
      !template ||
      !pathValid(template.path) ||
      paths.has(template.path) ||
      !Array.isArray(template.documents)
    )
      throw new Error('invalid normalized input');
    paths.add(template.path);
    documentCount += template.documents.length;
    if (documentCount > HELM_SCALE_TARGET_LINK_LIMITS.maxDocuments)
      throw new Error('invalid normalized input');
    const documents: readonly unknown[] = template.documents;
    documents.forEach((doc: unknown, documentIndex: number) => {
      if (!isRecord(doc) || !identifier(doc.apiVersion) || !identifier(doc.kind)) return;
      if (
        !['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(doc.kind) ||
        doc.apiVersion !== 'apps/v1'
      )
        return;
      const metadata = isRecord(doc.metadata) ? doc.metadata : undefined;
      if (
        !metadata ||
        !identifier(metadata.name) ||
        (metadata.namespace !== undefined && !identifier(metadata.namespace))
      )
        return;
      const key = identityKey({
        apiVersion: doc.apiVersion,
        kind: doc.kind,
        name: metadata.name,
        ...(metadata.namespace === undefined ? {} : { namespace: metadata.namespace }),
      });
      const found = workloads.get(key) ?? [];
      found.push({ templatePath: template.path, documentIndex });
      workloads.set(key, found);
    });
  }

  const seenSources = new Set<string>();
  for (const ref of input.references) {
    if (
      !ref ||
      !pathValid(ref.templatePath) ||
      !Number.isSafeInteger(ref.documentIndex) ||
      ref.documentIndex < 0 ||
      !paths.has(ref.templatePath) ||
      ref.documentIndex >=
        input.templates.find((t) => t.path === ref.templatePath)!.documents.length ||
      !ref.hpa ||
      ref.hpa.apiVersion !== 'autoscaling/v2' ||
      ref.hpa.kind !== 'HorizontalPodAutoscaler' ||
      !identifier(ref.hpa.name) ||
      (ref.hpa.namespace !== undefined && !identifier(ref.hpa.namespace)) ||
      !ref.scaleTargetRef ||
      !identifier(ref.scaleTargetRef.apiVersion) ||
      !identifier(ref.scaleTargetRef.kind) ||
      !identifier(ref.scaleTargetRef.name) ||
      !['chart', 'external'].includes(ref.ownership)
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(ref.templatePath, ref.documentIndex);
    if (seenSources.has(key)) throw new Error('invalid normalized input');
    seenSources.add(key);
  }

  const base = {
    chart: { name: input.chart.name, version: input.chart.version },
    renderRevision: input.renderRevision,
    completeness: input.completeness,
    evidenceLevel: 'static_tool' as const,
  };
  const observations = input.references.map((ref) => {
    const source = { templatePath: ref.templatePath, documentIndex: ref.documentIndex };
    const target = {
      ...ref.scaleTargetRef,
      ...(ref.hpa.namespace === undefined ? {} : { namespace: ref.hpa.namespace }),
    };
    let status: 'linked' | 'missing-chart-target' | 'external-target' | 'inconclusive';
    let reason:
      'render-unavailable' | 'namespace-unresolved' | 'duplicate-target-identity' | undefined;
    let targetSource: HelmScaleTargetSource | undefined;
    if (input.completeness !== 'complete') {
      status = 'inconclusive';
      reason = 'render-unavailable';
    } else if (ref.ownership === 'external') status = 'external-target';
    else if (ref.hpa.namespace === undefined) {
      status = 'inconclusive';
      reason = 'namespace-unresolved';
    } else {
      const matches = workloads.get(identityKey(target)) ?? [];
      if (matches.length > 1) {
        status = 'inconclusive';
        reason = 'duplicate-target-identity';
      } else if (matches.length === 1) {
        status = 'linked';
        targetSource = matches[0];
      } else status = 'missing-chart-target';
    }
    return {
      ...base,
      source,
      hpa: ref.hpa,
      target,
      ownership: ref.ownership,
      status,
      ...(reason === undefined ? {} : { reason }),
      ...(targetSource === undefined ? {} : { targetSource }),
    };
  });
  if (observations.length > HELM_SCALE_TARGET_LINK_LIMITS.maxObservations)
    throw new Error('resource limit');
  observations.sort((a, b) => {
    const ak = sourceKey(a.source.templatePath, a.source.documentIndex);
    const bk = sourceKey(b.source.templatePath, b.source.documentIndex);
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  return { ...base, observations, evidenceCeiling: 'static_tool' as const };
}

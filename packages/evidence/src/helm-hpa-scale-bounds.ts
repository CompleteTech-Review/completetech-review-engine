import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Location = { readonly templatePath: string; readonly documentIndex: number };

export interface HelmHpaScaleDocument {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly replicas?: unknown;
  readonly minReplicas?: unknown;
  readonly maxReplicas?: unknown;
  readonly scaleTargetRef?: unknown;
}

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const key = (path: string, index: number) => JSON.stringify([path, index]);
const identity = (apiVersion: string, kind: string, namespace: string | undefined, name: string) =>
  JSON.stringify([namespace ?? null, apiVersion, kind, name]);
const location = (path: string, documentIndex: number): Location => ({
  templatePath: path,
  documentIndex,
});

/** Compares explicit rendered workload replicas with explicit autoscaling/v2 bounds. */
export function inspectHelmHpaScaleBounds(input: {
  readonly inventory: InventoryInput;
  readonly documents: readonly HelmHpaScaleDocument[];
}) {
  if (!input || !Array.isArray(input.documents) || input.documents.length > 10000)
    throw new Error('invalid normalized input');
  const documents = new Map<string, HelmHpaScaleDocument>();
  for (const document of input.documents) {
    if (
      !document ||
      !pathValid(document.templatePath) ||
      !Number.isSafeInteger(document.documentIndex) ||
      document.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const docKey = key(document.templatePath, document.documentIndex);
    if (documents.has(docKey)) throw new Error('invalid normalized input');
    documents.set(docKey, document);
  }

  const projection = projectHelmRenderInventory(input.inventory);
  if (projection.completeness !== 'complete') {
    return {
      status: 'inconclusive' as const,
      findings: [],
      unresolved: [{ code: 'render-unavailable' as const }],
      validationDiagnostics: projection.diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const workloads = projection.resources.filter(
    (resource) =>
      resource.apiVersion === 'apps/v1' &&
      (resource.kind === 'Deployment' || resource.kind === 'StatefulSet'),
  );
  const hpas = projection.resources.filter(
    (resource) =>
      resource.apiVersion === 'autoscaling/v2' && resource.kind === 'HorizontalPodAutoscaler',
  );
  const byIdentity = new Map<string, typeof workloads>();
  for (const workload of workloads) {
    const idKey = identity(workload.apiVersion, workload.kind, workload.namespace, workload.name);
    byIdentity.set(idKey, [...(byIdentity.get(idKey) ?? []), workload]);
  }

  const findings: {
    readonly code: 'replicas-outside-hpa-bounds';
    readonly workload: {
      readonly apiVersion: string;
      readonly kind: string;
      readonly name: string;
      readonly namespace?: string;
    };
    readonly replicas: number;
    readonly minReplicas: number;
    readonly maxReplicas: number;
    readonly workloadLocation: Location;
    readonly hpaLocation: Location;
    readonly evidenceLevel: 'static_tool';
  }[] = [];
  const unresolved: { readonly code: string; readonly location?: Location }[] = [];
  const hpaIdentityCounts = new Map<string, number>();
  for (const hpa of hpas) {
    const hpaKey = identity(hpa.apiVersion, hpa.kind, hpa.namespace, hpa.name);
    hpaIdentityCounts.set(hpaKey, (hpaIdentityCounts.get(hpaKey) ?? 0) + 1);
  }

  for (const hpa of hpas) {
    const hpaLocation = location(hpa.source.templatePath, hpa.source.documentIndex);
    const hpaDoc = documents.get(key(hpaLocation.templatePath, hpaLocation.documentIndex));
    if (
      (hpaIdentityCounts.get(identity(hpa.apiVersion, hpa.kind, hpa.namespace, hpa.name)) ?? 0) > 1
    ) {
      unresolved.push({ code: 'duplicate-hpa-document', location: hpaLocation });
      continue;
    }
    if (!hpaDoc || hpaDoc.minReplicas === undefined || hpaDoc.maxReplicas === undefined) {
      unresolved.push({ code: 'missing-explicit-bound', location: hpaLocation });
      continue;
    }
    const min = hpaDoc.minReplicas;
    const max = hpaDoc.maxReplicas;
    if (
      !Number.isSafeInteger(min) ||
      (min as number) < 0 ||
      !Number.isSafeInteger(max) ||
      (max as number) < 1 ||
      (min as number) > (max as number)
    ) {
      unresolved.push({ code: 'invalid-or-inverted-bounds', location: hpaLocation });
      continue;
    }
    const target = hpaDoc.scaleTargetRef;
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      unresolved.push({ code: 'ambiguous-or-invalid-target', location: hpaLocation });
      continue;
    }
    const ref = target as Record<string, unknown>;
    if (!id(ref.apiVersion) || !id(ref.kind) || !id(ref.name) || !id(hpa.namespace)) {
      unresolved.push({ code: 'ambiguous-or-invalid-target', location: hpaLocation });
      continue;
    }
    const workloadKey = identity(ref.apiVersion, ref.kind, hpa.namespace, ref.name);
    const matches = byIdentity.get(workloadKey) ?? [];
    if (matches.length !== 1) {
      unresolved.push({
        code: matches.length > 1 ? 'ambiguous-target' : 'target-not-found',
        location: hpaLocation,
      });
      continue;
    }
    const workload = matches[0]!;
    const workloadLocation = location(workload.source.templatePath, workload.source.documentIndex);
    const workloadDoc = documents.get(
      key(workloadLocation.templatePath, workloadLocation.documentIndex),
    );
    if (!workloadDoc || workloadDoc.replicas === undefined) {
      unresolved.push({ code: 'missing-explicit-replicas', location: workloadLocation });
      continue;
    }
    if (!Number.isSafeInteger(workloadDoc.replicas) || (workloadDoc.replicas as number) < 0) {
      unresolved.push({ code: 'invalid-explicit-replicas', location: workloadLocation });
      continue;
    }
    const replicas = workloadDoc.replicas as number;
    if (replicas < (min as number) || replicas > (max as number)) {
      findings.push({
        code: 'replicas-outside-hpa-bounds',
        workload: {
          apiVersion: workload.apiVersion,
          kind: workload.kind,
          name: workload.name,
          ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
        },
        replicas,
        minReplicas: min as number,
        maxReplicas: max as number,
        workloadLocation,
        hpaLocation,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    status: 'complete' as const,
    findings,
    unresolved,
    validationDiagnostics: projection.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

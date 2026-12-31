import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);

export type HelmStorageClassLinkCode =
  | 'storage-class-rendered'
  | 'storage-class-external'
  | 'storage-class-absent'
  | 'storage-class-unresolved'
  | 'storage-class-omitted'
  | 'storage-class-empty';

export interface HelmClaimStorageClassObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  /** Required for StatefulSet volumeClaimTemplates; omitted for PersistentVolumeClaim. */
  readonly claimTemplateName?: string;
  /** Omitted when storageClassName is absent, '' when explicitly empty, otherwise a named class. */
  readonly storageClassName?: string;
}

export interface HelmExternalStorageClass {
  readonly name: string;
}

export interface HelmStorageClassDiagnostic {
  readonly code: HelmStorageClassLinkCode;
  readonly chart: HelmRenderInventory['chart'];
  readonly resource: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace: string | null;
  };
  readonly claim: {
    readonly sourceKind: 'PersistentVolumeClaim' | 'StatefulSetVolumeClaimTemplate';
    readonly name: string;
    readonly namespace: string | null;
  };
  readonly storageClassName: string | null;
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly evidenceLevel: 'static_tool';
}

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reviews explicit storageClassName references using only normalized render evidence. */
export function reviewHelmStorageClassLinks(input: {
  readonly inventory: HelmRenderInventory;
  readonly effectiveNamespace?: string;
  /** Normalized claim references extracted from rendered PVCs and StatefulSet claim templates. */
  readonly claims: readonly HelmClaimStorageClassObservation[];
  readonly externalStorageClasses?: readonly HelmExternalStorageClass[];
}): {
  readonly diagnostics: HelmStorageClassDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.inventory ||
    !input.inventory.chart ||
    !identifier(input.inventory.chart.name) ||
    !identifier(input.inventory.chart.version) ||
    !['complete', 'incomplete', 'failed'].includes(input.inventory.completeness) ||
    (input.effectiveNamespace !== undefined && !identifier(input.effectiveNamespace)) ||
    !Array.isArray(input.claims) ||
    input.claims.length > LIMIT ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    (input.externalStorageClasses !== undefined &&
      (!Array.isArray(input.externalStorageClasses) || input.externalStorageClasses.length > LIMIT))
  )
    throw new Error('invalid normalized input');

  const storageClasses = new Set<string>();
  const identities = new Set<string>();
  const bySource = new Map<string, Resource>();
  for (const resource of input.inventory.resources) {
    if (
      !resource ||
      !identifier(resource.apiVersion) ||
      !identifier(resource.kind) ||
      !identifier(resource.name) ||
      (resource.namespace !== undefined && !identifier(resource.namespace)) ||
      !resource.source ||
      typeof resource.source.templatePath !== 'string' ||
      !Number.isSafeInteger(resource.source.documentIndex) ||
      resource.source.documentIndex < 0
    )
      throw new Error('invalid normalized input');

    const identity = JSON.stringify([
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.namespace ?? null,
    ]);
    if (identities.has(identity)) throw new Error('invalid normalized input');
    identities.add(identity);

    const sourceKey = JSON.stringify([resource.source.templatePath, resource.source.documentIndex]);
    if (bySource.has(sourceKey)) throw new Error('invalid normalized input');
    bySource.set(sourceKey, resource);

    if (
      resource.apiVersion === 'storage.k8s.io/v1' &&
      resource.kind === 'StorageClass' &&
      resource.namespace === undefined
    ) {
      storageClasses.add(resource.name);
    }
  }

  const external = new Set<string>();
  for (const storageClass of input.externalStorageClasses ?? []) {
    if (
      !storageClass ||
      !identifier(storageClass.name) ||
      ('namespace' in storageClass &&
        (storageClass as { namespace?: unknown }).namespace !== undefined)
    )
      throw new Error('invalid normalized input');
    if (external.has(storageClass.name)) throw new Error('invalid normalized input');
    external.add(storageClass.name);
  }

  const seenClaims = new Set<string>();
  const diagnostics: HelmStorageClassDiagnostic[] = [];
  for (const observation of input.claims) {
    if (
      !observation ||
      typeof observation.templatePath !== 'string' ||
      !Number.isSafeInteger(observation.documentIndex) ||
      observation.documentIndex < 0
    )
      throw new Error('invalid normalized input');

    const sourceKey = JSON.stringify([observation.templatePath, observation.documentIndex]);
    const resource = bySource.get(sourceKey);
    if (!resource) throw new Error('invalid normalized input');

    const isPvc = resource.apiVersion === 'v1' && resource.kind === 'PersistentVolumeClaim';
    const isStatefulSet = resource.apiVersion === 'apps/v1' && resource.kind === 'StatefulSet';
    if (!isPvc && !isStatefulSet) throw new Error('invalid normalized input');

    if (isPvc && observation.claimTemplateName !== undefined)
      throw new Error('invalid normalized input');
    if (isStatefulSet && !identifier(observation.claimTemplateName))
      throw new Error('invalid normalized input');

    const claimKey = JSON.stringify([
      observation.templatePath,
      observation.documentIndex,
      observation.claimTemplateName ?? null,
    ]);
    if (seenClaims.has(claimKey)) throw new Error('invalid normalized input');
    seenClaims.add(claimKey);

    let code: HelmStorageClassLinkCode;
    let storageClassName: string | null;
    if (observation.storageClassName === undefined) {
      code = 'storage-class-omitted';
      storageClassName = null;
    } else if (observation.storageClassName === '') {
      code = 'storage-class-empty';
      storageClassName = '';
    } else {
      const name = observation.storageClassName;
      if (!identifier(name)) throw new Error('invalid normalized input');
      storageClassName = name;
      if (input.inventory.completeness !== 'complete') code = 'storage-class-unresolved';
      else if (storageClasses.has(name)) code = 'storage-class-rendered';
      else if (external.has(name)) code = 'storage-class-external';
      else
        code =
          input.externalStorageClasses === undefined
            ? 'storage-class-unresolved'
            : 'storage-class-absent';
    }

    const namespace = resource.namespace ?? input.effectiveNamespace ?? null;
    diagnostics.push({
      code,
      chart: input.inventory.chart,
      resource: {
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        name: resource.name,
        namespace,
      },
      claim: isPvc
        ? { sourceKind: 'PersistentVolumeClaim', name: resource.name, namespace }
        : {
            sourceKind: 'StatefulSetVolumeClaimTemplate',
            name: observation.claimTemplateName!,
            namespace,
          },
      storageClassName,
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
      evidenceLevel: 'static_tool',
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.templatePath, b.templatePath) ||
      a.documentIndex - b.documentIndex ||
      compareStrings(a.claim.name, b.claim.name),
  );

  return { diagnostics, evidenceCeiling: 'static_tool' };
}

import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];

export const HELM_CONTAINER_VOLUME_SUBPATH_LIMITS = {
  maxDocuments: 10_000,
  maxVolumesPerDocument: 512,
  maxMountsPerDocument: 65_536,
  maxProjectionsPerVolume: 512,
  maxItemsPerProjection: 500,
  maxFindings: 10_000,
} as const;

type Location = { readonly templatePath: string; readonly documentIndex: number };
type ContainerGroup = 'containers' | 'initContainers';

export interface HelmContainerVolumeSubpathProjection {
  readonly sourceKind: 'configMap' | 'secret' | 'other';
  readonly itemInventoryStatus: 'complete' | 'unavailable';
  readonly items?: readonly { readonly key: string; readonly path?: string }[];
}

export interface HelmContainerVolumeSubpathWorkload extends Location {
  readonly mountInventoryStatus: 'complete' | 'unavailable';
  readonly volumeInventoryStatus: 'complete' | 'unavailable';
  readonly volumes: readonly {
    readonly name: string;
    readonly projections: readonly HelmContainerVolumeSubpathProjection[];
  }[];
  readonly mounts: readonly {
    readonly volumeName: string;
    readonly containerGroup: ContainerGroup;
    readonly containerIndex: number;
    readonly mountIndex: number;
    readonly subPath?: string;
    readonly subPathExpr?: string;
  }[];
}

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasValueField = (value: Record<string, unknown>) =>
  ['data', 'binaryData', 'stringData', 'value', 'values', 'secret', 'secretName'].some((key) =>
    Object.prototype.hasOwnProperty.call(value, key),
  );
const relativePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const docKey = (path: string, index: number) => JSON.stringify([path, index]);
const podWorkload = (resource: Resource) =>
  (resource.apiVersion === 'v1' && resource.kind === 'Pod') ||
  (resource.apiVersion === 'apps/v1' &&
    ['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(resource.kind)) ||
  (resource.apiVersion === 'batch/v1' && ['Job', 'CronJob'].includes(resource.kind));

/** Finds literal subPaths absent from explicitly projected ConfigMap or Secret item paths. */
export function inspectHelmContainerVolumeSubpaths(input: {
  readonly inventory: Inventory;
  readonly workloads: readonly HelmContainerVolumeSubpathWorkload[];
}) {
  if (
    !input ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxDocuments
  )
    throw new Error('invalid normalized input');
  const inventory = input.inventory;
  if (
    !inventory ||
    !inventory.chart ||
    !Array.isArray(inventory.resources) ||
    inventory.resources.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxDocuments
  )
    throw new Error('invalid normalized input');
  const docs = new Map<string, HelmContainerVolumeSubpathWorkload>();
  for (const workload of input.workloads) {
    if (
      !isRecord(workload) ||
      hasValueField(workload) ||
      !workload ||
      !relativePath(workload.templatePath) ||
      !Number.isSafeInteger(workload.documentIndex) ||
      workload.documentIndex < 0 ||
      !['complete', 'unavailable'].includes(workload.mountInventoryStatus) ||
      !['complete', 'unavailable'].includes(workload.volumeInventoryStatus) ||
      !Array.isArray(workload.volumes) ||
      workload.volumes.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxVolumesPerDocument ||
      !Array.isArray(workload.mounts) ||
      workload.mounts.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxMountsPerDocument
    )
      throw new Error('invalid normalized input');
    const key = docKey(workload.templatePath, workload.documentIndex);
    const resource = inventory.resources.find(
      (entry) => docKey(entry.source.templatePath, entry.source.documentIndex) === key,
    );
    if (!resource || !podWorkload(resource) || docs.has(key))
      throw new Error('invalid normalized input');
    const volumeNames = new Set<string>();
    for (const volume of workload.volumes) {
      if (
        !isRecord(volume) ||
        hasValueField(volume) ||
        !id(volume.name) ||
        volumeNames.has(volume.name) ||
        !Array.isArray(volume.projections) ||
        volume.projections.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxProjectionsPerVolume
      )
        throw new Error('invalid normalized input');
      volumeNames.add(volume.name);
      for (const projection of volume.projections) {
        if (
          !isRecord(projection) ||
          hasValueField(projection) ||
          !['configMap', 'secret', 'other'].includes(projection.sourceKind) ||
          !['complete', 'unavailable'].includes(projection.itemInventoryStatus) ||
          (projection.items !== undefined &&
            (!Array.isArray(projection.items) ||
              projection.items.length > HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxItemsPerProjection))
        )
          throw new Error('invalid normalized input');
        if (projection.itemInventoryStatus === 'complete') {
          if (!Array.isArray(projection.items)) throw new Error('invalid normalized input');
          for (const item of projection.items)
            if (
              !isRecord(item) ||
              hasValueField(item) ||
              !id(item.key) ||
              (item.path !== undefined && !relativePath(item.path))
            )
              throw new Error('invalid normalized input');
        }
      }
    }
    const mountKeys = new Set<string>();
    for (const mount of workload.mounts) {
      if (
        !isRecord(mount) ||
        hasValueField(mount) ||
        !id(mount.volumeName) ||
        !['containers', 'initContainers'].includes(mount.containerGroup) ||
        !Number.isSafeInteger(mount.containerIndex) ||
        mount.containerIndex < 0 ||
        !Number.isSafeInteger(mount.mountIndex) ||
        mount.mountIndex < 0 ||
        (mount.subPath !== undefined && !relativePath(mount.subPath)) ||
        (mount.subPathExpr !== undefined && typeof mount.subPathExpr !== 'string')
      )
        throw new Error('invalid normalized input');
      const mk = JSON.stringify([mount.containerGroup, mount.containerIndex, mount.mountIndex]);
      if (mountKeys.has(mk)) throw new Error('invalid normalized input');
      mountKeys.add(mk);
    }
    docs.set(key, workload);
  }

  const expected = inventory.resources.filter(podWorkload);
  if (
    expected.some(
      (resource) => !docs.has(docKey(resource.source.templatePath, resource.source.documentIndex)),
    )
  ) {
    return {
      status: 'inconclusive' as const,
      findings: [],
      diagnostics: [
        { code: 'document-inventory-unavailable' as const, evidenceLevel: 'static_tool' as const },
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  }
  if (inventory.completeness !== 'complete') {
    return {
      status: 'inconclusive' as const,
      findings: [],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const findings = [] as {
    code: 'missing-projected-subpath';
    evidenceLevel: 'static_tool';
    workload: { apiVersion: string; kind: string; name: string; namespace?: string };
    workloadLocation: Location;
    containerGroup: ContainerGroup;
    containerIndex: number;
    mountIndex: number;
    volumeName: string;
    subPath: string;
  }[];
  const diagnostics = [] as {
    code:
      | 'mount-inventory-unavailable'
      | 'volume-inventory-unavailable'
      | 'projection-inventory-unavailable';
    workloadLocation: Location;
    evidenceLevel: 'static_tool';
  }[];
  for (const resource of expected) {
    const location = {
      templatePath: resource.source.templatePath,
      documentIndex: resource.source.documentIndex,
    };
    const doc = docs.get(docKey(location.templatePath, location.documentIndex))!;
    if (doc.mountInventoryStatus !== 'complete')
      diagnostics.push({
        code: 'mount-inventory-unavailable',
        workloadLocation: location,
        evidenceLevel: 'static_tool',
      });
    if (doc.volumeInventoryStatus !== 'complete')
      diagnostics.push({
        code: 'volume-inventory-unavailable',
        workloadLocation: location,
        evidenceLevel: 'static_tool',
      });
    if (doc.mountInventoryStatus !== 'complete' || doc.volumeInventoryStatus !== 'complete')
      continue;
    const volumes = new Map(doc.volumes.map((volume) => [volume.name, volume]));
    for (const mount of doc.mounts) {
      if (mount.subPathExpr !== undefined || mount.subPath === undefined) continue;
      const volume = volumes.get(mount.volumeName);
      if (!volume) continue;
      const projected = volume.projections.filter(
        (projection) => projection.sourceKind === 'configMap' || projection.sourceKind === 'secret',
      );
      if (projected.some((projection) => projection.itemInventoryStatus !== 'complete')) {
        diagnostics.push({
          code: 'projection-inventory-unavailable',
          workloadLocation: location,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (projected.length === 0) continue;
      const paths = projected.flatMap((projection) =>
        projection.items!.map((item) => item.path ?? item.key),
      );
      if (paths.some((path) => path === mount.subPath || path.startsWith(`${mount.subPath}/`)))
        continue;
      if (findings.length >= HELM_CONTAINER_VOLUME_SUBPATH_LIMITS.maxFindings)
        throw new Error('resource limit');
      findings.push({
        code: 'missing-projected-subpath',
        evidenceLevel: 'static_tool',
        workload: {
          apiVersion: resource.apiVersion,
          kind: resource.kind,
          name: resource.name,
          ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        },
        workloadLocation: location,
        containerGroup: mount.containerGroup,
        containerIndex: mount.containerIndex,
        mountIndex: mount.mountIndex,
        volumeName: mount.volumeName,
        subPath: mount.subPath,
      });
    }
  }
  findings.sort((a, b) =>
    JSON.stringify([
      a.workloadLocation,
      a.containerGroup,
      a.containerIndex,
      a.mountIndex,
    ]).localeCompare(
      JSON.stringify([b.workloadLocation, b.containerGroup, b.containerIndex, b.mountIndex]),
    ),
  );
  return {
    status: diagnostics.length ? ('inconclusive' as const) : ('complete' as const),
    findings,
    diagnostics,
    validationDiagnostics: inventory.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}

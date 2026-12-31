import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const LIMIT = 10000;
const RBAC_API_GROUP = 'rbac.authorization.k8s.io';
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const key = (...parts: unknown[]) => JSON.stringify(parts);

export interface HelmRoleBindingReference {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly namespace?: string;
  readonly roleRef: {
    readonly apiGroup: string;
    readonly kind: string;
    readonly name: string;
  };
}

export interface HelmExternalRoleTarget {
  readonly kind: 'Role' | 'ClusterRole';
  readonly name: string;
  readonly namespace?: string;
}

/** Reviews normalized roleRef metadata against one chart's normalized render inventory. */
export function reviewHelmRoleBindingLinks(input: {
  readonly inventory: HelmRenderInventory;
  readonly effectiveNamespace: string;
  readonly bindings: readonly HelmRoleBindingReference[];
  readonly externalTargets?: readonly HelmExternalRoleTarget[];
  readonly externalInventoryComplete: boolean;
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.bindings) ||
    input.bindings.length > LIMIT ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    (input.externalTargets !== undefined &&
      (!Array.isArray(input.externalTargets) || input.externalTargets.length > LIMIT)) ||
    typeof input.externalInventoryComplete !== 'boolean'
  ) {
    throw new Error('invalid normalized input');
  }

  const bySource = new Map<string, Resource>();
  const renderedTargets = new Set<string>();
  const seenResources = new Set<string>();
  for (const resource of input.inventory.resources) {
    const resourceId = key(
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.namespace ?? null,
    );
    const sourceId = key(resource.source.templatePath, resource.source.documentIndex);
    if (seenResources.has(resourceId) || bySource.has(sourceId))
      throw new Error('invalid normalized input');
    seenResources.add(resourceId);
    bySource.set(sourceId, resource);
    if (!resource.apiVersion.startsWith(`${RBAC_API_GROUP}/`)) continue;
    if (resource.kind === 'Role') {
      renderedTargets.add(
        key('Role', resource.namespace ?? input.effectiveNamespace, resource.name),
      );
    } else if (resource.kind === 'ClusterRole') {
      renderedTargets.add(key('ClusterRole', null, resource.name));
    }
  }

  const externalTargets = new Set<string>();
  for (const target of input.externalTargets ?? []) {
    if (!target || !identifier(target.name)) throw new Error('invalid normalized input');
    let identity: string;
    if (target.kind === 'Role' && identifier(target.namespace)) {
      identity = key('Role', target.namespace, target.name);
    } else if (target.kind === 'ClusterRole' && target.namespace === undefined) {
      identity = key('ClusterRole', null, target.name);
    } else {
      throw new Error('invalid normalized input');
    }
    if (externalTargets.has(identity)) throw new Error('invalid normalized input');
    externalTargets.add(identity);
  }

  const seenBindings = new Set<string>();
  const diagnostics = [];
  for (const reference of input.bindings) {
    if (
      !reference ||
      typeof reference.templatePath !== 'string' ||
      !Number.isSafeInteger(reference.documentIndex) ||
      reference.documentIndex < 0 ||
      (reference.namespace !== undefined && !identifier(reference.namespace)) ||
      !reference.roleRef ||
      !identifier(reference.roleRef.apiGroup) ||
      !identifier(reference.roleRef.kind) ||
      !identifier(reference.roleRef.name)
    ) {
      throw new Error('invalid normalized input');
    }
    const sourceId = key(reference.templatePath, reference.documentIndex);
    const binding = bySource.get(sourceId);
    if (
      !binding ||
      binding.apiVersion !== `${RBAC_API_GROUP}/v1` ||
      !['RoleBinding', 'ClusterRoleBinding'].includes(binding.kind) ||
      seenBindings.has(sourceId)
    ) {
      throw new Error('invalid normalized input');
    }
    seenBindings.add(sourceId);

    const clusterBinding = binding.kind === 'ClusterRoleBinding';
    const namespace = clusterBinding ? undefined : (binding.namespace ?? input.effectiveNamespace);
    if (reference.namespace !== undefined && reference.namespace !== namespace)
      throw new Error('invalid normalized input');
    const target = {
      kind: reference.roleRef.kind,
      name: reference.roleRef.name,
      ...(clusterBinding || reference.roleRef.kind === 'ClusterRole' ? {} : { namespace }),
    };
    let status:
      'rendered' | 'external' | 'absent' | 'unresolved' | 'unresolved-scope' | 'invalid-kind';
    if (
      reference.roleRef.apiGroup !== RBAC_API_GROUP ||
      (reference.roleRef.kind !== 'Role' && reference.roleRef.kind !== 'ClusterRole')
    ) {
      status = 'invalid-kind';
    } else if (clusterBinding && reference.roleRef.kind === 'Role') {
      status = 'unresolved-scope';
    } else {
      const targetId =
        reference.roleRef.kind === 'Role'
          ? key('Role', namespace, reference.roleRef.name)
          : key('ClusterRole', null, reference.roleRef.name);
      if (input.inventory.completeness !== 'complete') status = 'unresolved';
      else if (renderedTargets.has(targetId)) status = 'rendered';
      else if (externalTargets.has(targetId)) status = 'external';
      else if (input.externalInventoryComplete) status = 'absent';
      else status = 'unresolved';
    }

    diagnostics.push({
      code: `role-target-${status}` as const,
      chart: input.inventory.chart,
      binding: {
        apiVersion: binding.apiVersion,
        kind: binding.kind,
        name: binding.name,
        ...(namespace === undefined ? {} : { namespace }),
      },
      templatePath: binding.source.templatePath,
      documentIndex: binding.source.documentIndex,
      target,
      evidenceLevel: 'static_tool' as const,
    });
  }

  return { diagnostics, evidenceCeiling: 'static_tool' as const };
}

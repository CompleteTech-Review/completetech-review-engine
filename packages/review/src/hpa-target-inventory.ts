import { z } from 'zod';

const headShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

const nonemptyString = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0);

const scalingSupportSchema = z.enum(['supported', 'unsupported', 'unknown']);

const targetObservationSchema = z.strictObject({
  namespace: nonemptyString(253),
  apiVersion: nonemptyString(253),
  kind: nonemptyString(253),
  name: nonemptyString(253),
  scaleSubresource: scalingSupportSchema.optional(),
});

const inputSchema = z.strictObject({
  headSha: headShaSchema,
  clusterScope: nonemptyString(256),
  changes: z
    .array(
      z.strictObject({
        file: nonemptyString(1024),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(100),
  inventory: z.strictObject({
    headSha: headShaSchema,
    clusterScope: nonemptyString(256),
    complete: z.boolean(),
    targets: z.array(targetObservationSchema).max(1000),
  }),
});

export type ScalingSupport = z.infer<typeof scalingSupportSchema>;

export type HpaTargetInventoryCode =
  | 'invalid-target'
  | 'missing-namespace'
  | 'target-declared'
  | 'target-absent'
  | 'coverage-unknown'
  | 'inventory-conflict';

export interface HpaTargetIdentity {
  namespace: string;
  apiVersion: string;
  kind: string;
  name: string;
}

export interface HpaTargetInventoryObservation {
  code: HpaTargetInventoryCode;
  file: string;
  line?: number;
  headSha: string;
  clusterScope: string;
  evidenceLevel: 'model_inferred';
  scalingSupport: ScalingSupport;
  explanation: string;
  recommendation: string;
  target?: HpaTargetIdentity;
}

const advice: Record<HpaTargetInventoryCode, { explanation: string; recommendation: string }> = {
  'invalid-target': {
    explanation: 'The scale target identity is incomplete or invalid.',
    recommendation: 'Supply a nonempty apiVersion, kind and name in scaleTargetRef.',
  },
  'missing-namespace': {
    explanation:
      'The HPA manifest omits metadata.namespace; no default namespace is assumed for inventory comparison.',
    recommendation:
      'Provide an explicit metadata.namespace bound to the target cluster scope before comparing inventory.',
  },
  'target-declared': {
    explanation:
      'The target identity matches a unique entry in the caller-supplied inventory for this head and cluster scope.',
    recommendation:
      'Confirm scaling support and runtime readiness in the deployment environment when scalingSupport is unknown or unsupported.',
  },
  'target-absent': {
    explanation:
      'The target identity was not found in the caller-supplied complete inventory for this head and cluster scope.',
    recommendation:
      'Confirm the target namespace, apiVersion, kind and name, or verify that the target is included in the deployment inventory.',
  },
  'coverage-unknown': {
    explanation:
      'The target identity was not found, and the caller-supplied inventory is incomplete or contains conflicting identities.',
    recommendation:
      'Supply a complete, conflict-free inventory bound to the same head and cluster scope before treating the target as absent.',
  },
  'inventory-conflict': {
    explanation:
      'Multiple inventory entries share this exact target identity, so coverage and scaling support are unknown.',
    recommendation:
      'Deduplicate or reconcile the caller-supplied inventory entries for this exact namespace, apiVersion, kind and name.',
  },
};

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const identityKey = (target: HpaTargetIdentity): string =>
  JSON.stringify([target.namespace, target.apiVersion, target.kind, target.name]);

/**
 * Compare already decoded autoscaling/v2 HPA changes against a caller-supplied
 * target inventory bound to the same review head and cluster scope.
 * Never connects to Kubernetes, applies manifests, or changes replica policy.
 */
export function compareHpaTargetInventory(input: unknown): {
  observations: HpaTargetInventoryObservation[];
} {
  const { headSha, clusterScope, changes, inventory } = inputSchema.parse(input);

  if (inventory.headSha !== headSha) {
    throw new Error('Inventory headSha does not match review headSha.');
  }
  if (inventory.clusterScope !== clusterScope) {
    throw new Error('Inventory clusterScope does not match review clusterScope.');
  }

  const byKey = new Map<string, Array<z.infer<typeof targetObservationSchema>>>();
  const conflictingKeys = new Set<string>();
  for (const entry of inventory.targets) {
    const key = identityKey(entry);
    const existing = byKey.get(key);
    if (existing) {
      existing.push(entry);
      conflictingKeys.add(key);
    } else {
      byKey.set(key, [entry]);
    }
  }

  const hasConflicts = conflictingKeys.size > 0;
  const observations: HpaTargetInventoryObservation[] = [];

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler') {
      continue;
    }

    const add = (
      code: HpaTargetInventoryCode,
      scalingSupport: ScalingSupport,
      target?: HpaTargetIdentity,
    ) => {
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        headSha,
        clusterScope,
        evidenceLevel: 'model_inferred',
        scalingSupport,
        ...advice[code],
        ...(target === undefined ? {} : { target }),
      });
    };

    const spec = object(manifest.spec);
    const ref = object(spec.scaleTargetRef);
    if (!nonempty(ref.apiVersion) || !nonempty(ref.kind) || !nonempty(ref.name)) {
      add('invalid-target', 'unknown');
      continue;
    }

    const metadata = object(manifest.metadata);
    if (!nonempty(metadata.namespace)) {
      add('missing-namespace', 'unknown');
      continue;
    }

    const target: HpaTargetIdentity = {
      namespace: metadata.namespace,
      apiVersion: ref.apiVersion,
      kind: ref.kind,
      name: ref.name,
    };

    const matches = byKey.get(identityKey(target));
    if (matches && matches.length > 1) {
      add('inventory-conflict', 'unknown', target);
    } else if (matches && matches.length === 1) {
      const support = matches[0]?.scaleSubresource ?? 'unknown';
      add('target-declared', support, target);
    } else if (inventory.complete && !hasConflicts) {
      add('target-absent', 'unknown', target);
    } else {
      add('coverage-unknown', 'unknown', target);
    }
  }

  return { observations };
}

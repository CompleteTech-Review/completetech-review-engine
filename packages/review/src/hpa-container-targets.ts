import { z } from 'zod';

const headShaSchema = z.string().regex(/^[a-f0-9]{40}$/);
const nonempty = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0);

const workloadSchema = z.strictObject({
  namespace: nonempty(253),
  apiVersion: nonempty(253),
  kind: nonempty(253),
  name: nonempty(253),
});

const inputSchema = z.strictObject({
  headSha: headShaSchema,
  changes: z
    .array(
      z.strictObject({
        file: nonempty(1024),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(100),
  inventory: z.strictObject({
    headSha: headShaSchema,
    complete: z.boolean(),
    workload: workloadSchema,
    containers: z
      .array(
        z.strictObject({
          name: nonempty(253),
          requests: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .max(1000),
  }),
});

type Code =
  | 'workload-unresolved'
  | 'inventory-mismatch'
  | 'inventory-unavailable'
  | 'inventory-ambiguous'
  | 'container-absent'
  | 'request-missing'
  | 'invalid-container-target';

type Resource = 'cpu' | 'memory';

const advice: Record<Code, { explanation: string; recommendation: string }> = {
  'workload-unresolved': {
    explanation: 'The HPA target workload identity or namespace is incomplete.',
    recommendation:
      'Supply an explicit namespace and complete scaleTargetRef before comparing containers.',
  },
  'inventory-mismatch': {
    explanation: 'The supplied container inventory is for a different exact workload or namespace.',
    recommendation:
      'Provide container evidence for the HPA target workload in its stated namespace.',
  },
  'inventory-unavailable': {
    explanation:
      'The caller-supplied container inventory is incomplete, so absence and requests cannot be established.',
    recommendation: 'Supply a complete container inventory for this workload and review head.',
  },
  'inventory-ambiguous': {
    explanation:
      'The inventory contains multiple entries for the named container, so its requests are ambiguous.',
    recommendation:
      'Reconcile duplicate container entries before assessing the target or its resource requests.',
  },
  'container-absent': {
    explanation:
      'The named target container is absent from the complete inventory for this exact workload.',
    recommendation:
      'Check the HPA container name or provide the complete inventory for the target workload.',
  },
  'request-missing': {
    explanation:
      'The target container has no declared request for the targeted resource in the complete inventory.',
    recommendation: 'Declare a resource request for this container and resource.',
  },
  'invalid-container-target': {
    explanation:
      'The ContainerResource metric has an unsupported resource or invalid utilization target.',
    recommendation:
      'Use CPU or memory with a positive 32-bit integer Utilization target and a named container.',
  },
};

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const declaredRequest = (value: unknown): boolean =>
  nonblank(value) || (typeof value === 'number' && Number.isFinite(value));
const identityKey = (target: {
  namespace: string;
  apiVersion: string;
  kind: string;
  name: string;
}) => JSON.stringify([target.namespace, target.apiVersion, target.kind, target.name]);
const positiveInt32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;

/** Assess explicit autoscaling/v2 ContainerResource metrics against caller-bound offline evidence. */
export function assessHpaContainerTargets(input: unknown) {
  const { headSha, changes, inventory } = inputSchema.parse(input);
  if (inventory.headSha !== headSha)
    throw new Error('Inventory headSha does not match review headSha.');

  type Observation = {
    code: Code;
    file: string;
    line?: number;
    headSha: string;
    evidenceLevel: 'model_inferred';
    explanation: string;
    recommendation: string;
    container?: string;
    resource?: Resource;
  };
  const observations: Observation[] = [];

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const spec = object(manifest.spec);
    if (!Array.isArray(spec.metrics)) continue;

    const add = (code: Code, container?: string, resource?: Resource) => {
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        headSha,
        evidenceLevel: 'model_inferred',
        ...advice[code],
        ...(container === undefined ? {} : { container }),
        ...(resource === undefined ? {} : { resource }),
      });
    };

    const ref = object(spec.scaleTargetRef);
    const metadata = object(manifest.metadata);
    if (
      !nonblank(ref.apiVersion) ||
      !nonblank(ref.kind) ||
      !nonblank(ref.name) ||
      !nonblank(metadata.namespace)
    ) {
      for (const rawMetric of spec.metrics) {
        if (object(rawMetric).type === 'ContainerResource') add('workload-unresolved');
      }
      continue;
    }
    const targetWorkload = {
      namespace: metadata.namespace,
      apiVersion: ref.apiVersion,
      kind: ref.kind,
      name: ref.name,
    };
    if (identityKey(targetWorkload) !== identityKey(inventory.workload)) {
      for (const rawMetric of spec.metrics) {
        if (object(rawMetric).type === 'ContainerResource') add('inventory-mismatch');
      }
      continue;
    }

    for (const rawMetric of spec.metrics) {
      const metric = object(rawMetric);
      if (metric.type !== 'ContainerResource') continue;
      const source = object(metric.containerResource);
      const resourceName = source.name;
      const container = source.container;
      const target = object(source.target);
      if (
        !nonblank(container) ||
        (resourceName !== 'cpu' && resourceName !== 'memory') ||
        target.type !== 'Utilization' ||
        !positiveInt32(target.averageUtilization)
      ) {
        add(
          'invalid-container-target',
          nonblank(container) ? container : undefined,
          resourceName === 'cpu' || resourceName === 'memory' ? resourceName : undefined,
        );
        continue;
      }
      const matches = inventory.containers.filter((entry) => entry.name === container);
      if (matches.length > 1) {
        add('inventory-ambiguous', container, resourceName);
      } else if (!inventory.complete) {
        add('inventory-unavailable', container, resourceName);
      } else if (matches.length === 0) {
        add('container-absent', container, resourceName);
      } else {
        const request = matches[0]?.requests?.[resourceName];
        if (!declaredRequest(request)) add('request-missing', container, resourceName);
      }
    }
  }

  return { observations };
}

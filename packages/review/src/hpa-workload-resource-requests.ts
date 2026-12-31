import { z } from 'zod';
import {
  assessHpaResourceMetrics,
  type HpaResourceMetricObservation,
} from './hpa-resource-metrics.js';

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
  | 'request-missing';
type Resource = 'cpu' | 'memory';

export interface HpaWorkloadResourceRequestObservation {
  code: Code;
  status: 'invalid' | 'unknown' | 'valid';
  file: string;
  line?: number;
  metricIndex?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  container?: string;
  resource?: Resource;
  explanation: string;
  recommendation: string;
}

const advice: Record<
  Code,
  { status: 'invalid' | 'unknown' | 'valid'; explanation: string; recommendation: string }
> = {
  'workload-unresolved': {
    status: 'unknown',
    explanation: 'The HPA target workload identity or namespace is incomplete.',
    recommendation:
      'Supply an explicit namespace and complete scaleTargetRef before comparing container requests.',
  },
  'inventory-mismatch': {
    status: 'unknown',
    explanation: 'The supplied container inventory is for a different exact workload or namespace.',
    recommendation:
      'Provide container evidence for the HPA target workload in its stated namespace.',
  },
  'inventory-unavailable': {
    status: 'unknown',
    explanation:
      'The container inventory is partial, so missing resource requests cannot be confirmed.',
    recommendation: 'Supply a complete container inventory for this workload and review head.',
  },
  'inventory-ambiguous': {
    status: 'unknown',
    explanation:
      'Multiple inventory entries share this container name, so its resource requests are ambiguous.',
    recommendation: 'Reconcile duplicate container entries before assessing resource requests.',
  },
  'request-missing': {
    status: 'invalid',
    explanation:
      'A regular container in the complete workload inventory has no request for the targeted resource.',
    recommendation: 'Declare the matching resource request for this container.',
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
const identity = (value: { namespace: string; apiVersion: string; kind: string; name: string }) =>
  JSON.stringify([value.namespace, value.apiVersion, value.kind, value.name]);

/**
 * Validate Resource metric targets, then compare valid Utilization requests against
 * caller-supplied regular-container inventory bound to the same head and workload.
 */
export function assessHpaWorkloadResourceRequests(input: unknown): {
  observations: Array<HpaResourceMetricObservation | HpaWorkloadResourceRequestObservation>;
} {
  const { headSha, changes, inventory } = inputSchema.parse(input);
  if (inventory.headSha !== headSha)
    throw new Error('Inventory headSha does not match review headSha.');

  const metricResult = assessHpaResourceMetrics({ headSha, changes });
  const observations: Array<HpaResourceMetricObservation | HpaWorkloadResourceRequestObservation> =
    [...metricResult.observations];

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const spec = object(manifest.spec);
    if (!Array.isArray(spec.metrics)) continue;

    const ref = object(spec.scaleTargetRef);
    const metadata = object(manifest.metadata);
    const unresolved =
      !nonblank(metadata.namespace) ||
      !nonblank(ref.apiVersion) ||
      !nonblank(ref.kind) ||
      !nonblank(ref.name);
    const target = unresolved
      ? undefined
      : {
          namespace: metadata.namespace as string,
          apiVersion: ref.apiVersion as string,
          kind: ref.kind as string,
          name: ref.name as string,
        };
    const mismatch = target !== undefined && identity(target) !== identity(inventory.workload);

    const add = (code: Code, metricIndex: number, container?: string, resource?: Resource) => {
      observations.push({
        code,
        status: advice[code].status,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        metricIndex,
        headSha,
        evidenceLevel: 'model_inferred',
        ...(container === undefined ? {} : { container }),
        ...(resource === undefined ? {} : { resource }),
        explanation: advice[code].explanation,
        recommendation: advice[code].recommendation,
      });
    };

    const changeMetricResult = assessHpaResourceMetrics({ headSha, changes: [change] });
    for (let index = 0; index < spec.metrics.length; index += 1) {
      const metric = object(spec.metrics[index]);
      if (metric.type !== 'Resource') continue;
      const resource = object(metric.resource);
      const resourceName = resource.name;
      if (resourceName !== 'cpu' && resourceName !== 'memory') continue;
      const targetSpec = object(resource.target);
      if (targetSpec.type !== 'Utilization') continue;
      const isValid = changeMetricResult.observations.some(
        (entry) =>
          entry.file === change.file &&
          entry.line === change.line &&
          entry.metricIndex === index &&
          entry.code === 'resource-metric-valid',
      );
      if (!isValid) continue;

      if (unresolved) {
        add('workload-unresolved', index, undefined, resourceName);
      } else if (mismatch) {
        add('inventory-mismatch', index, undefined, resourceName);
      } else if (!inventory.complete) {
        add('inventory-unavailable', index, undefined, resourceName);
      } else {
        const seen = new Set<string>();
        const counts = new Map<string, number>();
        for (const container of inventory.containers) {
          counts.set(container.name, (counts.get(container.name) ?? 0) + 1);
        }
        for (const container of inventory.containers) {
          if (seen.has(container.name)) continue;
          if ((counts.get(container.name) ?? 0) > 1) {
            add('inventory-ambiguous', index, container.name, resourceName);
          } else if (!declaredRequest(container.requests?.[resourceName])) {
            add('request-missing', index, container.name, resourceName);
          }
          seen.add(container.name);
        }
      }
    }
  }

  return { observations };
}

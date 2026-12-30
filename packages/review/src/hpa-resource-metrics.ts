import { z } from 'zod';

const MAX_CHANGES = 100;
const MAX_METRICS_PER_MANIFEST = 100;
const MAX_INT32 = 2147483647;

const headShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

const nonemptyString = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0);

const inputSchema = z.strictObject({
  headSha: headShaSchema,
  changes: z
    .array(
      z.strictObject({
        file: nonemptyString(1024),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(MAX_CHANGES),
});

export type HpaResourceMetricStatus = 'valid' | 'invalid' | 'unknown';

export type HpaResourceMetricCode =
  | 'metrics-omitted'
  | 'invalid-metrics'
  | 'metrics-limit-exceeded'
  | 'invalid-metric'
  | 'missing-metric-type'
  | 'unsupported-metric-type'
  | 'missing-resource'
  | 'missing-resource-name'
  | 'missing-target'
  | 'missing-target-type'
  | 'unsupported-target-type'
  | 'inconsistent-target-fields'
  | 'missing-average-utilization'
  | 'invalid-average-utilization'
  | 'missing-target-value'
  | 'invalid-quantity'
  | 'quantity-syntax-unknown'
  | 'resource-metric-valid';

export interface HpaResourceMetricObservation {
  code: HpaResourceMetricCode;
  status: HpaResourceMetricStatus;
  file: string;
  line?: number;
  metricIndex?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  metricType?: string;
  resourceName?: string;
  targetType?: string;
  explanation: string;
  recommendation: string;
}

const advice: Record<
  HpaResourceMetricCode,
  { status: HpaResourceMetricStatus; explanation: string; recommendation: string }
> = {
  'metrics-omitted': {
    status: 'unknown',
    explanation:
      'spec.metrics is omitted or null; effective scaling metrics depend on cluster defaulting and cannot be determined offline.',
    recommendation:
      'Provide explicit spec.metrics entries or verify the effective default metrics in the deployment environment.',
  },
  'invalid-metrics': {
    status: 'invalid',
    explanation: 'spec.metrics must be an array of metric specifications.',
    recommendation: 'Replace spec.metrics with an array of autoscaling/v2 MetricSpec objects.',
  },
  'metrics-limit-exceeded': {
    status: 'unknown',
    explanation: `spec.metrics exceeds the offline inspection limit of ${MAX_METRICS_PER_MANIFEST} entries; remaining entries were not inspected.`,
    recommendation: 'Review the remaining metric entries separately or reduce the batch size.',
  },
  'invalid-metric': {
    status: 'invalid',
    explanation: 'The metric entry is not an object.',
    recommendation: 'Provide an autoscaling/v2 MetricSpec object with type and target fields.',
  },
  'missing-metric-type': {
    status: 'invalid',
    explanation: 'The metric entry is missing a nonempty type field.',
    recommendation: 'Specify a valid autoscaling/v2 metric type such as Resource.',
  },
  'unsupported-metric-type': {
    status: 'unknown',
    explanation:
      'This metric kind is outside the offline Resource metric review contract and its target semantics are unknown here.',
    recommendation:
      'Verify this metric configuration using the appropriate specialist check or deployment environment tooling.',
  },
  'missing-resource': {
    status: 'invalid',
    explanation: 'A Resource metric entry is missing its resource object.',
    recommendation: 'Add a resource object with nonempty name and target fields.',
  },
  'missing-resource-name': {
    status: 'invalid',
    explanation: 'The Resource metric is missing a nonempty resource.name.',
    recommendation: 'Specify the target resource name (for example cpu or memory).',
  },
  'missing-target': {
    status: 'invalid',
    explanation: 'The Resource metric is missing its resource.target object.',
    recommendation: 'Add a resource.target object with a type and matching value field.',
  },
  'missing-target-type': {
    status: 'invalid',
    explanation: 'The Resource metric target is missing a nonempty type field.',
    recommendation: 'Specify Utilization, AverageValue, or Value in resource.target.type.',
  },
  'unsupported-target-type': {
    status: 'unknown',
    explanation:
      'The Resource metric target type is not recognized by this offline check; its validity is unknown.',
    recommendation:
      'Confirm the target type against the target Kubernetes autoscaling/v2 API version.',
  },
  'inconsistent-target-fields': {
    status: 'invalid',
    explanation:
      'The Resource metric target sets value fields that do not match its declared target type.',
    recommendation:
      'Keep only averageUtilization for Utilization, averageValue for AverageValue, or value for Value.',
  },
  'missing-average-utilization': {
    status: 'invalid',
    explanation: 'A Utilization target is missing averageUtilization.',
    recommendation: 'Specify a positive 32-bit integer averageUtilization percentage.',
  },
  'invalid-average-utilization': {
    status: 'invalid',
    explanation:
      'averageUtilization must be a positive 32-bit integer (values above 100 are permitted).',
    recommendation: 'Set averageUtilization to a positive integer within the 32-bit range.',
  },
  'missing-target-value': {
    status: 'invalid',
    explanation: 'The Resource metric target is missing its required quantity field.',
    recommendation:
      'Specify a positive Kubernetes resource quantity in averageValue (for AverageValue) or value (for Value).',
  },
  'invalid-quantity': {
    status: 'invalid',
    explanation: 'The Resource metric target quantity is empty or not strictly positive.',
    recommendation: 'Specify a strictly positive Kubernetes resource quantity (for example 500m).',
  },
  'quantity-syntax-unknown': {
    status: 'unknown',
    explanation:
      'The Resource metric target quantity uses syntax that cannot be resolved by this offline check.',
    recommendation:
      'Resolve templates or verify the quantity against Kubernetes resource.ParseQuantity before deployment.',
  },
  'resource-metric-valid': {
    status: 'valid',
    explanation:
      'The explicit autoscaling/v2 Resource metric target satisfies the offline structural and value checks.',
    recommendation:
      'Runtime metric availability, requests, and scaling behavior remain unverified offline.',
  },
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isPresent = (value: unknown): boolean => value !== undefined && value !== null;

const isPositiveInt32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_INT32;

// Canonical Kubernetes resource.Quantity forms (exponent and suffix cannot be combined).
const QUANTITY_SUFFIX_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)$/;
const QUANTITY_EXPONENT_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))[eE]([+-]?\d+)$/;
const QUANTITY_PLAIN_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/;

type QuantityCheck = 'valid' | 'invalid' | 'unknown';

function checkQuantity(value: unknown): QuantityCheck {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return 'invalid';
    return 'valid';
  }
  if (typeof value !== 'string') {
    return 'unknown';
  }
  if (value.trim().length === 0) {
    return 'invalid';
  }
  const suffixMatch = QUANTITY_SUFFIX_RE.exec(value);
  const exponentMatch = suffixMatch ? null : QUANTITY_EXPONENT_RE.exec(value);
  const plainMatch = suffixMatch || exponentMatch ? null : QUANTITY_PLAIN_RE.exec(value);
  const match = suffixMatch ?? exponentMatch ?? plainMatch;
  if (!match || match[1] === undefined) {
    return 'unknown';
  }
  const mantissa = Number(match[1]);
  if (!Number.isFinite(mantissa)) {
    return 'unknown';
  }
  if (mantissa <= 0) {
    return 'invalid';
  }
  return 'valid';
}

/**
 * Assess explicit autoscaling/v2 Resource metrics in already decoded HPA manifests.
 * Never queries a cluster, duplicates target resolution, or changes replica policy.
 */
export function assessHpaResourceMetrics(input: unknown): {
  observations: HpaResourceMetricObservation[];
} {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: HpaResourceMetricObservation[] = [];

  for (const change of changes) {
    if (!isPlainObject(change.manifest)) continue;
    const manifest = change.manifest;
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler') {
      continue;
    }

    const add = (
      code: HpaResourceMetricCode,
      extra?: {
        metricIndex?: number;
        metricType?: string;
        resourceName?: string;
        targetType?: string;
      },
    ) => {
      observations.push({
        code,
        status: advice[code].status,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        ...(extra?.metricIndex === undefined ? {} : { metricIndex: extra.metricIndex }),
        headSha,
        evidenceLevel: 'model_inferred',
        ...(extra?.metricType === undefined ? {} : { metricType: extra.metricType }),
        ...(extra?.resourceName === undefined ? {} : { resourceName: extra.resourceName }),
        ...(extra?.targetType === undefined ? {} : { targetType: extra.targetType }),
        explanation: advice[code].explanation,
        recommendation: advice[code].recommendation,
      });
    };

    const spec = isPlainObject(manifest.spec) ? manifest.spec : {};
    const metrics = spec.metrics;

    if (metrics === undefined || metrics === null) {
      add('metrics-omitted');
      continue;
    }
    if (!Array.isArray(metrics)) {
      add('invalid-metrics');
      continue;
    }

    const limit = Math.min(metrics.length, MAX_METRICS_PER_MANIFEST);
    for (let index = 0; index < limit; index += 1) {
      const entry = metrics[index];
      if (!isPlainObject(entry)) {
        add('invalid-metric', { metricIndex: index });
        continue;
      }

      const rawType = entry.type;
      if (!nonempty(rawType)) {
        add('missing-metric-type', { metricIndex: index });
        continue;
      }

      if (rawType !== 'Resource') {
        add('unsupported-metric-type', { metricIndex: index, metricType: rawType });
        continue;
      }

      const resource = entry.resource;
      if (!isPlainObject(resource)) {
        add('missing-resource', { metricIndex: index, metricType: rawType });
        continue;
      }

      const resourceName = nonempty(resource.name) ? resource.name : undefined;
      let hasIssue = false;

      if (resourceName === undefined) {
        add('missing-resource-name', { metricIndex: index, metricType: rawType });
        hasIssue = true;
      }

      const target = resource.target;
      if (!isPlainObject(target)) {
        add('missing-target', {
          metricIndex: index,
          metricType: rawType,
          ...(resourceName === undefined ? {} : { resourceName }),
        });
        continue;
      }

      const rawTargetType = target.type;
      if (!nonempty(rawTargetType)) {
        add('missing-target-type', {
          metricIndex: index,
          metricType: rawType,
          ...(resourceName === undefined ? {} : { resourceName }),
        });
        continue;
      }

      const context = {
        metricIndex: index,
        metricType: rawType,
        ...(resourceName === undefined ? {} : { resourceName }),
        targetType: rawTargetType,
      };

      const hasUtilization = isPresent(target.averageUtilization);
      const hasAverageValue = isPresent(target.averageValue);
      const hasValue = isPresent(target.value);

      if (rawTargetType === 'Utilization') {
        if (hasAverageValue || hasValue) {
          add('inconsistent-target-fields', context);
          hasIssue = true;
        }
        if (!hasUtilization) {
          add('missing-average-utilization', context);
          hasIssue = true;
        } else if (!isPositiveInt32(target.averageUtilization)) {
          add('invalid-average-utilization', context);
          hasIssue = true;
        }
      } else if (rawTargetType === 'AverageValue') {
        if (hasUtilization || hasValue) {
          add('inconsistent-target-fields', context);
          hasIssue = true;
        }
        if (!hasAverageValue) {
          add('missing-target-value', context);
          hasIssue = true;
        } else {
          const check = checkQuantity(target.averageValue);
          if (check === 'invalid') {
            add('invalid-quantity', context);
            hasIssue = true;
          } else if (check === 'unknown') {
            add('quantity-syntax-unknown', context);
            hasIssue = true;
          }
        }
      } else if (rawTargetType === 'Value') {
        if (hasUtilization || hasAverageValue) {
          add('inconsistent-target-fields', context);
          hasIssue = true;
        }
        if (!hasValue) {
          add('missing-target-value', context);
          hasIssue = true;
        } else {
          const check = checkQuantity(target.value);
          if (check === 'invalid') {
            add('invalid-quantity', context);
            hasIssue = true;
          } else if (check === 'unknown') {
            add('quantity-syntax-unknown', context);
            hasIssue = true;
          }
        }
      } else {
        add('unsupported-target-type', context);
        hasIssue = true;
      }

      if (!hasIssue) {
        add('resource-metric-valid', context);
      }
    }

    if (metrics.length > MAX_METRICS_PER_MANIFEST) {
      add('metrics-limit-exceeded');
    }
  }

  return { observations };
}

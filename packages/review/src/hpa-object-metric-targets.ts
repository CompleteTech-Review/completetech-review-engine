import { z } from 'zod';

const MAX_METRICS_PER_MANIFEST = 100;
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
    .max(100),
});

export type HpaObjectMetricStatus = 'valid' | 'invalid' | 'unknown';
export type HpaObjectMetricCode =
  | 'metrics-omitted'
  | 'invalid-metrics'
  | 'metrics-limit-exceeded'
  | 'invalid-metric'
  | 'missing-metric-type'
  | 'missing-object'
  | 'invalid-described-object'
  | 'missing-described-object-field'
  | 'missing-metric-name'
  | 'missing-target'
  | 'missing-target-type'
  | 'unsupported-target-type'
  | 'inconsistent-target-fields'
  | 'missing-target-value'
  | 'invalid-quantity'
  | 'quantity-syntax-unknown'
  | 'object-metric-valid';

export interface HpaObjectMetricObservation {
  code: HpaObjectMetricCode;
  status: HpaObjectMetricStatus;
  file: string;
  line?: number;
  metricIndex?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  metricName?: string;
  targetType?: string;
  explanation: string;
  recommendation: string;
}

const advice: Record<
  HpaObjectMetricCode,
  { status: HpaObjectMetricStatus; explanation: string; recommendation: string }
> = {
  'metrics-omitted': {
    status: 'unknown',
    explanation:
      'spec.metrics is omitted, null, or empty; effective scaling metrics depend on cluster defaulting.',
    recommendation:
      'Provide explicit spec.metrics entries or verify effective metrics in the deployment environment.',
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
    recommendation: 'Specify a valid autoscaling/v2 metric type such as Object.',
  },
  'missing-object': {
    status: 'invalid',
    explanation: 'An Object metric entry is missing its object source.',
    recommendation: 'Add an object source with describedObject, metric, and target fields.',
  },
  'invalid-described-object': {
    status: 'invalid',
    explanation: 'The Object metric describedObject must be an object.',
    recommendation: 'Provide describedObject with apiVersion, kind, and name identity fields.',
  },
  'missing-described-object-field': {
    status: 'invalid',
    explanation: 'The Object metric describedObject identity is incomplete.',
    recommendation: 'Specify nonempty apiVersion, kind, and name fields on describedObject.',
  },
  'missing-metric-name': {
    status: 'invalid',
    explanation: 'The Object metric is missing a nonempty metric.name.',
    recommendation: 'Specify the name of the metric used by the Object target.',
  },
  'missing-target': {
    status: 'invalid',
    explanation: 'The Object metric is missing its target object.',
    recommendation: 'Add a target with type and its matching value quantity.',
  },
  'missing-target-type': {
    status: 'invalid',
    explanation: 'The Object target is missing a nonempty type field.',
    recommendation: 'Specify Value or AverageValue in the Object target type.',
  },
  'unsupported-target-type': {
    status: 'unknown',
    explanation: 'The Object target type is not recognized by this offline check.',
    recommendation:
      'Confirm the target type against the target Kubernetes autoscaling/v2 API version.',
  },
  'inconsistent-target-fields': {
    status: 'invalid',
    explanation: 'The Object target sets value fields that do not match its declared type.',
    recommendation: 'Keep only value for Value or averageValue for AverageValue.',
  },
  'missing-target-value': {
    status: 'invalid',
    explanation: 'The Object target is missing the quantity field required by its type.',
    recommendation: 'Specify a positive value or averageValue quantity matching the target type.',
  },
  'invalid-quantity': {
    status: 'invalid',
    explanation: 'The Object target quantity is empty or not strictly positive.',
    recommendation: 'Specify a strictly positive Kubernetes quantity.',
  },
  'quantity-syntax-unknown': {
    status: 'unknown',
    explanation: 'The Object target quantity uses syntax this offline check cannot resolve.',
    recommendation:
      'Resolve templates or verify the quantity against Kubernetes resource.ParseQuantity before deployment.',
  },
  'object-metric-valid': {
    status: 'valid',
    explanation:
      'The explicit autoscaling/v2 Object metric target passes offline structural and value checks.',
    recommendation:
      'Object existence, metric availability, and scaling behavior remain unverified offline.',
  },
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const isPresent = (value: unknown): boolean => value !== undefined && value !== null;

// Canonical quantity forms; unsupported but potentially valid forms remain unknown.
const QUANTITY_SUFFIX_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)$/;
const QUANTITY_EXPONENT_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))[eE]([+-]?\d+)$/;
const QUANTITY_PLAIN_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/;
type QuantityCheck = 'valid' | 'invalid' | 'unknown';

function checkQuantity(value: unknown): QuantityCheck {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? 'valid' : 'invalid';
  if (typeof value !== 'string') return 'unknown';
  if (value.trim().length === 0) return 'invalid';
  const suffixMatch = QUANTITY_SUFFIX_RE.exec(value);
  const exponentMatch = suffixMatch ? null : QUANTITY_EXPONENT_RE.exec(value);
  const plainMatch = suffixMatch || exponentMatch ? null : QUANTITY_PLAIN_RE.exec(value);
  const match = suffixMatch ?? exponentMatch ?? plainMatch;
  if (!match || match[1] === undefined) return 'unknown';
  const mantissa = Number(match[1]);
  if (!Number.isFinite(mantissa)) return 'unknown';
  return mantissa > 0 ? 'valid' : 'invalid';
}

/** Assess caller-parsed autoscaling/v2 Object metrics without contacting Kubernetes. */
export function assessHpaObjectMetricTargets(input: unknown): {
  observations: HpaObjectMetricObservation[];
} {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: HpaObjectMetricObservation[] = [];

  for (const change of changes) {
    if (!isPlainObject(change.manifest)) continue;
    const manifest = change.manifest;
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const spec = isPlainObject(manifest.spec) ? manifest.spec : {};
    const metrics = spec.metrics;
    if (
      metrics === undefined ||
      metrics === null ||
      (Array.isArray(metrics) && metrics.length === 0)
    ) {
      const code = 'metrics-omitted';
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        headSha,
        evidenceLevel: 'model_inferred',
        ...advice[code],
      });
      continue;
    }
    if (!Array.isArray(metrics)) {
      if (isPresent(metrics)) {
        observations.push({
          code: 'invalid-metrics',
          file: change.file,
          ...(change.line === undefined ? {} : { line: change.line }),
          headSha,
          evidenceLevel: 'model_inferred',
          ...advice['invalid-metrics'],
        });
      }
      continue;
    }
    const add = (
      code: HpaObjectMetricCode,
      metricIndex?: number,
      metricName?: string,
      targetType?: string,
    ) => {
      observations.push({
        code,
        file: change.file,
        ...(change.line === undefined ? {} : { line: change.line }),
        ...(metricIndex === undefined ? {} : { metricIndex }),
        headSha,
        evidenceLevel: 'model_inferred',
        ...(metricName === undefined ? {} : { metricName }),
        ...(targetType === undefined ? {} : { targetType }),
        ...advice[code],
      });
    };
    for (let index = 0; index < Math.min(metrics.length, MAX_METRICS_PER_MANIFEST); index += 1) {
      const entry = metrics[index];
      if (!isPlainObject(entry)) {
        add('invalid-metric', index);
        continue;
      }
      if (!nonempty(entry.type)) {
        add('missing-metric-type', index);
        continue;
      }
      if (entry.type !== 'Object') continue;
      const source = entry.object;
      if (!isPlainObject(source)) {
        add('missing-object', index);
        continue;
      }
      const described = source.describedObject;
      if (!isPlainObject(described)) {
        add('invalid-described-object', index);
        continue;
      }
      if (
        !nonempty(described.apiVersion) ||
        !nonempty(described.kind) ||
        !nonempty(described.name)
      ) {
        add('missing-described-object-field', index);
        continue;
      }
      const metric = source.metric;
      const metricName = isPlainObject(metric) && nonempty(metric.name) ? metric.name : undefined;
      if (metricName === undefined) {
        add('missing-metric-name', index);
        continue;
      }
      const target = source.target;
      if (!isPlainObject(target)) {
        add('missing-target', index, metricName);
        continue;
      }
      if (!nonempty(target.type)) {
        add('missing-target-type', index, metricName);
        continue;
      }
      const targetType = target.type;
      const hasValue = isPresent(target.value);
      const hasAverageValue = isPresent(target.averageValue);
      if (targetType !== 'Value' && targetType !== 'AverageValue') {
        add('unsupported-target-type', index, metricName, targetType);
        continue;
      }
      const selected = targetType === 'Value' ? target.value : target.averageValue;
      const otherPresent = targetType === 'Value' ? hasAverageValue : hasValue;
      if (otherPresent) add('inconsistent-target-fields', index, metricName, targetType);
      if (!isPresent(selected)) {
        add('missing-target-value', index, metricName, targetType);
        continue;
      }
      const quantity = checkQuantity(selected);
      if (quantity === 'invalid') add('invalid-quantity', index, metricName, targetType);
      else if (quantity === 'unknown')
        add('quantity-syntax-unknown', index, metricName, targetType);
      else if (!otherPresent) add('object-metric-valid', index, metricName, targetType);
    }
    if (metrics.length > MAX_METRICS_PER_MANIFEST) add('metrics-limit-exceeded');
  }
  return { observations };
}

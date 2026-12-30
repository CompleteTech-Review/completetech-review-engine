import { z } from 'zod';

const MAX_CHANGES = 100;
const MAX_METRICS = 100;
const inputSchema = z.strictObject({
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
  changes: z
    .array(
      z.strictObject({
        file: z
          .string()
          .max(1024)
          .refine((file) => file.trim().length > 0),
        line: z.number().int().positive().safe().optional(),
        manifest: z.unknown(),
      }),
    )
    .max(MAX_CHANGES),
});

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export type HpaExternalMetricTargetCode =
  | 'invalid-metric-name'
  | 'unsupported-target-type'
  | 'conflicting-target-quantities'
  | 'missing-target-quantity'
  | 'incorrect-target-field'
  | 'unsupported-target-quantity';

export interface HpaExternalMetricTargetObservation {
  code: HpaExternalMetricTargetCode;
  file: string;
  line?: number;
  headSha: string;
  namespace: string;
  resource: string;
  metricIndex: number;
  metricName?: string;
  evidenceLevel: 'model_inferred';
  explanation: string;
  recommendation: string;
}

const advice: Record<HpaExternalMetricTargetCode, { explanation: string; recommendation: string }> =
  {
    'invalid-metric-name': {
      explanation: 'An External metric must declare a nonempty metric name.',
      recommendation: 'Set external.metric.name to a nonempty metric identifier.',
    },
    'unsupported-target-type': {
      explanation: 'An External metric target type must be Value or AverageValue.',
      recommendation: 'Set target.type to Value or AverageValue for an External metric.',
    },
    'conflicting-target-quantities': {
      explanation: 'The target supplies both value and averageValue quantities.',
      recommendation: 'Supply only value for Value, or only averageValue for AverageValue.',
    },
    'missing-target-quantity': {
      explanation: 'The quantity required by the External metric target type is missing.',
      recommendation: 'Supply value for Value or averageValue for AverageValue.',
    },
    'incorrect-target-field': {
      explanation: 'The target quantity is supplied under the field for the other target type.',
      recommendation: 'Use value for Value or averageValue for AverageValue.',
    },
    'unsupported-target-quantity': {
      explanation: 'The target quantity is outside the supported positive decimal quantity subset.',
      recommendation:
        'Use a positive decimal quantity with an optional supported decimal SI suffix.',
    },
  };

// Supported Kubernetes Quantity subset: positive plain decimals and decimal SI suffixes.
// Binary suffixes and exponent notation are intentionally left inconclusive.
const DECIMAL_QUANTITY = /^\+?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:n|u|m|k|K|M|G|T|P|E)?$/;
const positiveDecimal = (value: string): boolean => /[1-9]/.test(value);
const isSupportedQuantity = (value: unknown): boolean => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0;
  if (typeof value !== 'string' || value.length > 128 || !DECIMAL_QUANTITY.test(value))
    return false;
  const numericPart = value.replace(/(?:n|u|m|k|K|M|G|T|P|E)$/, '').replace(/^\+/, '');
  return positiveDecimal(numericPart);
};

/** Inspect External metric target shape on bounded, already decoded HPA manifests. */
export function assessHpaExternalMetricTargets(input: unknown): {
  observations: HpaExternalMetricTargetObservation[];
} {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: HpaExternalMetricTargetObservation[] = [];

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;
    const metadata = object(manifest.metadata);
    if (!nonempty(metadata.namespace) || !nonempty(metadata.name)) continue;
    const metrics = object(manifest.spec).metrics;
    if (!Array.isArray(metrics)) continue;
    if (metrics.length > MAX_METRICS)
      throw new Error(`HPA metrics exceed the limit of ${MAX_METRICS}.`);

    metrics.forEach((rawMetric: unknown, metricIndex: number) => {
      const entry = object(rawMetric);
      if (entry.type !== 'External') return;
      const external = object(entry.external);
      const externalMetric = object(external.metric);
      const metricName = nonempty(externalMetric.name) ? externalMetric.name : undefined;
      const target = object(external.target);
      const add = (code: HpaExternalMetricTargetCode) =>
        observations.push({
          code,
          file: change.file,
          ...(change.line === undefined ? {} : { line: change.line }),
          headSha,
          namespace: metadata.namespace as string,
          resource: metadata.name as string,
          metricIndex,
          ...(metricName === undefined ? {} : { metricName }),
          evidenceLevel: 'model_inferred',
          ...advice[code],
        });

      if (metricName === undefined) add('invalid-metric-name');
      if (target.type !== 'Value' && target.type !== 'AverageValue') {
        add('unsupported-target-type');
        return;
      }
      const hasValue = target.value !== undefined && target.value !== null;
      const hasAverageValue = target.averageValue !== undefined && target.averageValue !== null;
      if (hasValue && hasAverageValue) {
        add('conflicting-target-quantities');
        return;
      }
      const expected = target.type === 'Value' ? 'value' : 'averageValue';
      const supplied = target.type === 'Value' ? hasValue : hasAverageValue;
      const wrongSupplied = target.type === 'Value' ? hasAverageValue : hasValue;
      if (!supplied) {
        add(wrongSupplied ? 'incorrect-target-field' : 'missing-target-quantity');
        return;
      }
      if (!isSupportedQuantity(target[expected])) add('unsupported-target-quantity');
    });
  }

  return { observations };
}

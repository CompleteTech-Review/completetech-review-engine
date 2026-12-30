import { z } from 'zod';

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
    .max(100),
});

export type HpaPodsMetricTargetCode =
  | 'invalid-metric-identity'
  | 'wrong-target-type'
  | 'missing-average-value'
  | 'nonpositive-average-value'
  | 'unsupported-average-value'
  | 'valid-average-value';

export interface HpaPodsMetricTargetObservation {
  code: HpaPodsMetricTargetCode;
  file: string;
  line?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  metricIndex: number;
  metricName?: string;
  averageValue?: string;
  explanation: string;
  recommendation: string;
}

const advice: Record<HpaPodsMetricTargetCode, { explanation: string; recommendation: string }> = {
  'invalid-metric-identity': {
    explanation: 'The Pods metric name is missing or invalid.',
    recommendation: 'Supply a nonempty name in spec.metrics[].pods.metric.name.',
  },
  'wrong-target-type': {
    explanation: 'The Pods metric target type is not AverageValue.',
    recommendation: 'Use target.type: AverageValue for a Pods metric.',
  },
  'missing-average-value': {
    explanation: 'The AverageValue target has no averageValue quantity.',
    recommendation: 'Supply a positive averageValue quantity.',
  },
  'nonpositive-average-value': {
    explanation: 'The AverageValue target quantity is zero or negative.',
    recommendation: 'Supply a positive averageValue quantity.',
  },
  'unsupported-average-value': {
    explanation:
      'The averageValue quantity is outside the decimal and milli forms this check interprets.',
    recommendation:
      'Confirm the quantity against Kubernetes quantity rules and use a supported decimal or milli form for this check.',
  },
  'valid-average-value': {
    explanation:
      'The Pods metric has a nonempty metric name and a supported positive AverageValue quantity.',
    recommendation:
      'Confirm runtime metric availability and scaling behavior in the deployment environment.',
  },
};

const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

// Deliberately accepts only plain decimal strings, optionally suffixed with milli.
const supportedQuantity = /^-?(?:0|[1-9]\d*)(?:\.\d+)?m?$/;
const positiveQuantity = (value: string): boolean => {
  const unsigned = value.startsWith('-') ? value.slice(1) : value;
  const numeric = unsigned.endsWith('m') ? unsigned.slice(0, -1) : unsigned;
  return /[1-9]/.test(numeric) && !value.startsWith('-');
};

/** Inspect parsed autoscaling/v2 Pods metric targets without querying a metrics server. */
export function assessHpaPodsMetricTargets(input: unknown): {
  observations: HpaPodsMetricTargetObservation[];
} {
  const { headSha, changes } = inputSchema.parse(input);
  const observations: HpaPodsMetricTargetObservation[] = [];

  for (const change of changes) {
    const manifest = object(change.manifest);
    if (manifest.apiVersion !== 'autoscaling/v2' || manifest.kind !== 'HorizontalPodAutoscaler')
      continue;

    const metrics = object(manifest.spec).metrics;
    if (!Array.isArray(metrics)) continue;

    metrics.forEach((entry, metricIndex) => {
      const metric = object(entry);
      if (metric.type !== 'Pods') return;

      const pods = object(metric.pods);
      const name = object(pods.metric).name;
      const add = (code: HpaPodsMetricTargetCode, averageValue?: string) => {
        observations.push({
          code,
          file: change.file,
          ...(change.line === undefined ? {} : { line: change.line }),
          headSha,
          evidenceLevel: 'model_inferred',
          metricIndex,
          ...(nonempty(name) ? { metricName: name } : {}),
          ...(averageValue === undefined ? {} : { averageValue }),
          ...advice[code],
        });
      };

      if (!nonempty(name)) {
        add('invalid-metric-identity');
        return;
      }

      const target = object(pods.target);
      if (target.type !== 'AverageValue') {
        add('wrong-target-type');
        return;
      }
      const rawValue = target.averageValue;
      if (rawValue === undefined || rawValue === null || rawValue === '') {
        add('missing-average-value');
        return;
      }
      if (typeof rawValue !== 'string' || !supportedQuantity.test(rawValue)) {
        add('unsupported-average-value');
        return;
      }
      if (!positiveQuantity(rawValue)) {
        add('nonpositive-average-value', rawValue);
        return;
      }
      add('valid-average-value', rawValue);
    });
  }

  return { observations };
}

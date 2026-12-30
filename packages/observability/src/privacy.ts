import {
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  ValueType,
  type Attributes,
  type HrTime,
  type SpanContext,
} from '@opentelemetry/api';
import { type Resource } from '@opentelemetry/resources';
import { type ReadableSpan } from '@opentelemetry/sdk-trace';
import {
  AggregationTemporality,
  DataPointType,
  type DataPoint,
  type Histogram,
  type MetricData,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { DELIVERY_APPS, DELIVERY_OUTCOMES } from './delivery-metrics.js';

export const EXPORT_LIMITS = Object.freeze({
  spans: 64,
  scopes: 2,
  metrics: 16,
  points: 128,
  buckets: 64,
});

const scopes = new Set(['ctr-runtime', 'ctr-review']);
const spanNames = new Set([
  'ctr.http.request',
  'ctr.review.execution',
  'review.run',
  'gen_ai.chat',
]);
const categories: Readonly<Record<string, ReadonlySet<string>>> = {
  route: new Set(['webhook_review', 'webhook_planner', 'health', 'readiness', 'other']),
  method: new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER']),
  status_class: new Set(['1xx', '2xx', '3xx', '4xx', '5xx', 'none']),
  outcome: new Set([
    'ok',
    'error',
    'aborted',
    'published',
    'replayed',
    'failed',
    'cancelled',
    'incomplete',
    'completed',
    'blocking',
    'non_blocking',
  ]),
  'gen_ai.system': new Set(['ctr-mock', 'anthropic', 'openai', 'bedrock']),
  'gen_ai.operation.name': new Set(['chat']),
  'ctr.review.outcome': new Set(['blocking', 'non_blocking', 'incomplete']),
  'ctr.review.workflow_state': new Set([
    'approved',
    'approved_with_notes',
    'changes_requested',
    'disputed',
    'human_review',
    'incomplete',
    'failed',
  ]),
};

const deliveryCategories = {
  app: new Set<string>(DELIVERY_APPS),
  outcome: new Set<string>(DELIVERY_OUTCOMES),
} as const;

/** Unknown values are dropped, never converted to strings or "sanitized" as text. */
export function projectAttributes(attributes: Attributes): Attributes {
  const result: Attributes = {};
  for (const [key, allowed] of Object.entries(categories)) {
    const value = attributes[key];
    if (typeof value === 'string' && allowed.has(value)) result[key] = value;
  }
  for (const key of ['blocking', 'ctr.review.blocking']) {
    if (typeof attributes[key] === 'boolean') result[key] = attributes[key];
  }
  return result;
}

/** Delivery labels have their own bounded vocabulary and never widen other streams. */
export function projectDeliveryAttributes(attributes: Attributes): Attributes {
  const result: Attributes = {};
  for (const [key, allowed] of Object.entries(deliveryCategories)) {
    const value = attributes[key];
    if (typeof value === 'string' && allowed.has(value)) result[key] = value;
  }
  return result;
}

function time(value: HrTime): HrTime | undefined {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !Number.isSafeInteger(value[0]) ||
    value[0] < 0 ||
    !Number.isSafeInteger(value[1]) ||
    value[1] < 0 ||
    value[1] >= 1_000_000_000
  )
    return undefined;
  return [value[0], value[1]];
}

function context(value: SpanContext): SpanContext | undefined {
  if (
    !/^[0-9a-f]{32}$/.test(value.traceId) ||
    /^0+$/.test(value.traceId) ||
    !/^[0-9a-f]{16}$/.test(value.spanId) ||
    /^0+$/.test(value.spanId)
  )
    return undefined;
  return {
    traceId: value.traceId,
    spanId: value.spanId,
    traceFlags: value.traceFlags & TraceFlags.SAMPLED,
  };
}

/**
 * `resource` is the host's separately constructed static service resource. The
 * incoming span's resource, scope metadata, errors, events, links and tracestate
 * are deliberately not forwarded. A fresh context snapshot avoids late reads.
 */
export function projectSpans(spans: readonly ReadableSpan[], resource: Resource): ReadableSpan[] {
  const result: ReadableSpan[] = [];
  for (const span of spans.slice(0, EXPORT_LIMITS.spans)) {
    if (!scopes.has(span.instrumentationScope.name) || !spanNames.has(span.name)) continue;
    const ownContext = context(span.spanContext());
    const startTime = time(span.startTime),
      endTime = time(span.endTime),
      duration = time(span.duration);
    if (!ownContext || !startTime || !endTime || !duration || !span.ended) continue;
    const parentSpanContext = span.parentSpanContext ? context(span.parentSpanContext) : undefined;
    result.push({
      name: span.name,
      kind:
        Number.isInteger(span.kind) &&
        span.kind >= SpanKind.INTERNAL &&
        span.kind <= SpanKind.CONSUMER
          ? span.kind
          : SpanKind.INTERNAL,
      spanContext: () => ({ ...ownContext }),
      ...(parentSpanContext ? { parentSpanContext } : {}),
      startTime,
      endTime,
      duration,
      status: {
        code:
          span.status.code === SpanStatusCode.ERROR
            ? SpanStatusCode.ERROR
            : span.status.code === SpanStatusCode.OK
              ? SpanStatusCode.OK
              : SpanStatusCode.UNSET,
      },
      attributes: projectAttributes(span.attributes),
      links: [],
      events: [],
      ended: true,
      resource,
      instrumentationScope: { name: span.instrumentationScope.name, version: '0.0.0' },
      droppedAttributesCount: 0,
      droppedEventsCount: 0,
      droppedLinksCount: 0,
    });
  }
  return result;
}

const descriptors: Readonly<
  Record<string, { unit: string; description: string; kind: 'counter' | 'histogram' }>
> = {
  'ctr.review.runs': { unit: '1', description: 'Observed review run outcomes', kind: 'counter' },
  'ctr.model.calls': { unit: '1', description: 'Observed model call outcomes', kind: 'counter' },
  'ctr.model.tokens': {
    unit: '{token}',
    description: 'Observed model token usage',
    kind: 'histogram',
  },
  'ctr.runtime.http.requests': {
    unit: '1',
    description: 'Observed HTTP request outcomes',
    kind: 'counter',
  },
  'ctr.runtime.http.duration': {
    unit: 's',
    description: 'Observed HTTP request duration',
    kind: 'histogram',
  },
  'ctr.runtime.execution.total': {
    unit: '1',
    description: 'Observed confirmed execution outcomes',
    kind: 'counter',
  },
  'ctr.runtime.execution.duration': {
    unit: 's',
    description: 'Observed confirmed execution duration',
    kind: 'histogram',
  },
  'ctr.runtime.measurement.invalid': {
    unit: '1',
    description: 'Rejected runtime measurements',
    kind: 'counter',
  },
  'ctr.recovery.sweep.missed_pull_requests': {
    unit: '{pull_request}',
    description: 'Observed missed pull requests per completed recovery sweep',
    kind: 'histogram',
  },
  'ctr.delivery.sweep.total': {
    unit: '{item}',
    description: 'Observed per-app delivery sweep totals',
    kind: 'histogram',
  },
};

function scalar(value: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

function histogram(value: Histogram): Histogram | undefined {
  if (
    !value ||
    !Number.isSafeInteger(value.count) ||
    value.count < 0 ||
    !Array.isArray(value.buckets?.boundaries) ||
    !Array.isArray(value.buckets.counts)
  )
    return undefined;
  const { boundaries, counts } = value.buckets;
  if (
    boundaries.length > EXPORT_LIMITS.buckets ||
    counts.length !== boundaries.length + 1 ||
    !boundaries.every(
      (bound, index) => scalar(bound) && (index === 0 || bound > boundaries[index - 1]!),
    ) ||
    !counts.every((count) => Number.isSafeInteger(count) && count >= 0) ||
    counts.reduce((total, count) => total + count, 0) !== value.count
  )
    return undefined;
  if ([value.sum, value.min, value.max].some((entry) => entry !== undefined && !scalar(entry)))
    return undefined;
  if (value.min !== undefined && value.max !== undefined && value.min > value.max) return undefined;
  return {
    buckets: { boundaries: [...boundaries], counts: [...counts] },
    count: value.count,
    ...(value.sum !== undefined ? { sum: value.sum } : {}),
    ...(value.min !== undefined ? { min: value.min } : {}),
    ...(value.max !== undefined ? { max: value.max } : {}),
  };
}

function point<T>(
  input: DataPoint<unknown>,
  value: T,
  attributeProjection: (attributes: Attributes) => Attributes = projectAttributes,
): DataPoint<T> | undefined {
  const startTime = time(input.startTime),
    endTime = time(input.endTime);
  return startTime && endTime
    ? { startTime, endTime, attributes: attributeProjection(input.attributes), value }
    : undefined;
}

function projectMetric(metric: MetricData): MetricData | undefined {
  const name = metric.descriptor.name;
  if (!Object.hasOwn(descriptors, name)) return undefined;
  const specification = descriptors[name]!;
  if (
    metric.aggregationTemporality !== AggregationTemporality.CUMULATIVE &&
    metric.aggregationTemporality !== AggregationTemporality.DELTA
  )
    return undefined;
  const descriptor = {
    name,
    description: specification.description,
    unit: specification.unit,
    valueType: ValueType.DOUBLE,
  };
  if (
    specification.kind === 'counter' &&
    metric.dataPointType === DataPointType.SUM &&
    metric.isMonotonic === true
  ) {
    const dataPoints = metric.dataPoints.slice(0, EXPORT_LIMITS.points).flatMap((input) => {
      const output = scalar(input.value) ? point(input, input.value) : undefined;
      return output ? [output] : [];
    });
    return dataPoints.length
      ? {
          descriptor,
          aggregationTemporality: metric.aggregationTemporality,
          dataPointType: DataPointType.SUM,
          isMonotonic: true,
          dataPoints,
        }
      : undefined;
  }
  if (specification.kind === 'histogram' && metric.dataPointType === DataPointType.HISTOGRAM) {
    const attributeProjection =
      name === 'ctr.delivery.sweep.total' ? projectDeliveryAttributes : projectAttributes;
    const dataPoints = metric.dataPoints.slice(0, EXPORT_LIMITS.points).flatMap((input) => {
      const value = histogram(input.value),
        output = value ? point(input, value, attributeProjection) : undefined;
      return output ? [output] : [];
    });
    return dataPoints.length
      ? {
          descriptor,
          aggregationTemporality: metric.aggregationTemporality,
          dataPointType: DataPointType.HISTOGRAM,
          dataPoints,
        }
      : undefined;
  }
  return undefined;
}

/** Only the host's explicitly bucketed histogram and counter streams are exported. */
export function projectMetrics(metrics: ResourceMetrics, resource: Resource): ResourceMetrics {
  const scopeMetrics: ResourceMetrics['scopeMetrics'] = [];
  let remaining: number = EXPORT_LIMITS.metrics;
  const seen = new Set<string>();
  for (const input of metrics.scopeMetrics.slice(0, EXPORT_LIMITS.scopes * 8)) {
    if (!scopes.has(input.scope.name) || seen.has(input.scope.name)) continue;
    seen.add(input.scope.name);
    const output: MetricData[] = [];
    for (const metric of input.metrics.slice(0, remaining)) {
      const projected = projectMetric(metric);
      if (projected) {
        output.push(projected);
        remaining--;
      }
    }
    if (output.length)
      scopeMetrics.push({ scope: { name: input.scope.name, version: '0.0.0' }, metrics: output });
    if (scopeMetrics.length === EXPORT_LIMITS.scopes || remaining === 0) break;
  }
  return { resource, scopeMetrics };
}

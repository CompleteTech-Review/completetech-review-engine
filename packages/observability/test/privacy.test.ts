import {
  SpanKind,
  SpanStatusCode,
  ValueType,
  createTraceState,
  type Attributes,
} from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  DataPointType,
  type HistogramMetricData,
  type MetricData,
  type ResourceMetrics,
  type SumMetricData,
} from '@opentelemetry/sdk-metrics';
import { type ReadableSpan } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import {
  EXPORT_LIMITS,
  projectAttributes,
  projectDeliveryAttributes,
  projectMetrics,
  projectSpans,
} from '../src/privacy.js';

const canary = 'private-source-prompt-response-cookie-key-user-repository';
const privateResource = resourceFromAttributes({
  'service.name': 'ctr-api',
  'service.version': '0.0.0',
});
const leakyResource = resourceFromAttributes({
  'process.command_line': canary,
  'service.name': canary,
});
const leakyAttributes: Attributes = {
  route: 'webhook_review',
  method: 'POST',
  status_class: '2xx',
  outcome: 'ok',
  blocking: false,
  'gen_ai.system': 'ctr-mock',
  'gen_ai.operation.name': 'chat',
  'ctr.review.outcome': 'non_blocking',
  'ctr.review.workflow_state': 'approved',
  'ctr.tenant_id': canary,
  'ctr.run_id': canary,
  'ctr.repository': canary,
  'ctr.head_sha': canary,
  'gen_ai.request.model': canary,
  'gen_ai.prompt': canary,
  'gen_ai.response': canary,
  'http.url': `https://example.invalid/?code=${canary}`,
  'http.request.header.cookie': canary,
  'exception.message': canary,
};

function span(overrides: Partial<ReadableSpan> = {}): ReadableSpan {
  return {
    name: 'ctr.http.request',
    kind: SpanKind.SERVER,
    spanContext: () => ({
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      traceFlags: 1,
      traceState: createTraceState(`private=${canary}`),
    }),
    parentSpanContext: {
      traceId: 'c'.repeat(32),
      spanId: 'd'.repeat(16),
      traceFlags: 1,
      traceState: createTraceState(`private=${canary}`),
      isRemote: true,
    },
    startTime: [100, 0],
    endTime: [101, 0],
    duration: [1, 0],
    status: { code: SpanStatusCode.ERROR, message: canary },
    attributes: { ...leakyAttributes },
    events: [{ name: canary, time: [100, 0], attributes: { 'exception.stacktrace': canary } }],
    links: [
      {
        context: { traceId: 'e'.repeat(32), spanId: 'f'.repeat(16), traceFlags: 1 },
        attributes: { content: canary },
      },
    ],
    ended: true,
    resource: leakyResource,
    instrumentationScope: { name: 'ctr-runtime', version: canary, schemaUrl: canary },
    droppedAttributesCount: 7,
    droppedEventsCount: 8,
    droppedLinksCount: 9,
    ...overrides,
  };
}

function counter(name = 'ctr.runtime.http.requests'): SumMetricData {
  return {
    descriptor: { name, description: canary, unit: canary, valueType: ValueType.DOUBLE },
    aggregationTemporality: AggregationTemporality.CUMULATIVE,
    dataPointType: DataPointType.SUM,
    isMonotonic: true,
    dataPoints: [
      { startTime: [100, 0], endTime: [101, 0], attributes: { ...leakyAttributes }, value: 3 },
    ],
  };
}

function histogram(): HistogramMetricData {
  return {
    descriptor: {
      name: 'ctr.runtime.http.duration',
      description: canary,
      unit: canary,
      valueType: ValueType.DOUBLE,
    },
    aggregationTemporality: AggregationTemporality.DELTA,
    dataPointType: DataPointType.HISTOGRAM,
    dataPoints: [
      {
        startTime: [100, 0],
        endTime: [101, 0],
        attributes: { ...leakyAttributes },
        value: {
          buckets: { boundaries: [0.1, 1], counts: [1, 1, 1] },
          count: 3,
          sum: 3.5,
          min: 0.05,
          max: 3,
        },
      },
    ],
  };
}

function metrics(values: MetricData[] = [counter(), histogram()]): ResourceMetrics {
  return {
    resource: leakyResource,
    scopeMetrics: [
      { scope: { name: 'ctr-runtime', version: canary, schemaUrl: canary }, metrics: values },
    ],
  };
}

describe('telemetry export privacy projection', () => {
  it('retains only fixed attribute categories and booleans', () => {
    expect(projectAttributes(leakyAttributes)).toEqual({
      route: 'webhook_review',
      method: 'POST',
      status_class: '2xx',
      outcome: 'ok',
      blocking: false,
      'gen_ai.system': 'ctr-mock',
      'gen_ai.operation.name': 'chat',
      'ctr.review.outcome': 'non_blocking',
      'ctr.review.workflow_state': 'approved',
    });
    expect(
      projectAttributes({
        route: canary,
        method: ['POST'],
        outcome: 1,
        blocking: 'false',
        'gen_ai.system': canary,
      }),
    ).toEqual({});
  });

  it('projects delivery labels from their dedicated app and outcome sets', () => {
    expect(
      projectDeliveryAttributes({ app: 'planner', outcome: 'accepted_requests', route: canary }),
    ).toEqual({ app: 'planner', outcome: 'accepted_requests' });
    expect(
      projectDeliveryAttributes({ app: canary, outcome: 'accepted_requests', secret: canary }),
    ).toEqual({ outcome: 'accepted_requests' });
    expect(projectDeliveryAttributes({ app: 'review', outcome: canary })).toEqual({
      app: 'review',
    });
  });

  it('constructs spans without private resources, arbitrary text, events, links or tracestate', () => {
    const input = span();
    const output = projectSpans([input], privateResource);
    expect(output).toHaveLength(1);
    expect(JSON.stringify(output)).not.toContain(canary);
    expect(output[0]?.resource).toBe(privateResource);
    expect(output[0]?.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(output[0]?.events).toEqual([]);
    expect(output[0]?.links).toEqual([]);
    expect(output[0]?.instrumentationScope).toEqual({ name: 'ctr-runtime', version: '0.0.0' });
    expect(output[0]?.spanContext()).toEqual({
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      traceFlags: 1,
    });
    expect(output[0]?.parentSpanContext).toEqual({
      traceId: 'c'.repeat(32),
      spanId: 'd'.repeat(16),
      traceFlags: 1,
    });
    expect(input.events[0]?.name).toBe(canary);
  });

  it('does not export unknown span names or instrumentation scopes', () => {
    expect(
      projectSpans(
        [span({ name: canary }), span({ instrumentationScope: { name: canary } })],
        privateResource,
      ),
    ).toEqual([]);
    expect(
      projectSpans(
        [
          span({ name: 'review.run', instrumentationScope: { name: 'ctr-review' } }),
          span({ name: 'gen_ai.chat', instrumentationScope: { name: 'ctr-review' } }),
        ],
        privateResource,
      ),
    ).toHaveLength(2);
  });

  it('rejects malformed contexts, unfinished spans and invalid times without retaining references', () => {
    expect(
      projectSpans(
        [
          span({ spanContext: () => ({ traceId: canary, spanId: 'b'.repeat(16), traceFlags: 1 }) }),
          span({
            spanContext: () => ({ traceId: '0'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 }),
          }),
          span({ ended: false }),
          span({ duration: [0, 1_000_000_000] }),
          span({ startTime: [-1, 0] }),
        ],
        privateResource,
      ),
    ).toEqual([]);
    const input = span(),
      output = projectSpans([input], privateResource)[0]!;
    input.attributes['route'] = canary;
    input.startTime[0] = 9;
    expect(output.attributes['route']).toBe('webhook_review');
    expect(output.startTime).toEqual([100, 0]);
    const snapshot = output.spanContext();
    snapshot.traceId = canary;
    expect(output.spanContext().traceId).toBe('a'.repeat(32));
  });

  it('bounds exported spans', () => {
    expect(
      projectSpans(
        Array.from({ length: EXPORT_LIMITS.spans + 10 }, () => span()),
        privateResource,
      ),
    ).toHaveLength(EXPORT_LIMITS.spans);
  });

  it('constructs counters and histograms with fixed descriptors and no private metadata', () => {
    const input = metrics();
    Object.assign(input.scopeMetrics[0]!.metrics[0]!.dataPoints[0]!, {
      exemplars: [{ filteredAttributes: { body: canary } }],
      extra: canary,
    });
    const output = projectMetrics(input, privateResource);
    expect(JSON.stringify(output)).not.toContain(canary);
    expect(output.resource).toBe(privateResource);
    expect(output.scopeMetrics[0]?.scope).toEqual({ name: 'ctr-runtime', version: '0.0.0' });
    const first = output.scopeMetrics[0]?.metrics[0];
    expect(first?.descriptor).toEqual({
      name: 'ctr.runtime.http.requests',
      description: 'Observed HTTP request outcomes',
      unit: '1',
      valueType: ValueType.DOUBLE,
    });
    expect(first?.dataPoints[0]?.value).toBe(3);
    const expectedAttributes = {
      route: 'webhook_review',
      method: 'POST',
      status_class: '2xx',
      outcome: 'ok',
      blocking: false,
      'gen_ai.system': 'ctr-mock',
      'gen_ai.operation.name': 'chat',
      'ctr.review.outcome': 'non_blocking',
      'ctr.review.workflow_state': 'approved',
    };
    expect(first?.dataPoints[0]?.attributes).toEqual(expectedAttributes);
    expect(Object.keys(first!.dataPoints[0]!)).toEqual([
      'startTime',
      'endTime',
      'attributes',
      'value',
    ]);
    const projectedHistogram = output.scopeMetrics[0]?.metrics[1];
    expect(projectedHistogram?.dataPointType).toBe(DataPointType.HISTOGRAM);
    expect(projectedHistogram?.dataPoints[0]?.attributes).toEqual(expectedAttributes);
    expect(projectedHistogram?.dataPoints[0]?.value).toEqual({
      buckets: { boundaries: [0.1, 1], counts: [1, 1, 1] },
      count: 3,
      sum: 3.5,
      min: 0.05,
      max: 3,
    });
  });

  it('drops unknown scopes, streams and unsupported aggregation kinds', () => {
    const input = metrics([
      counter(canary),
      { ...counter(), dataPointType: DataPointType.GAUGE } as unknown as MetricData,
    ]);
    input.scopeMetrics.unshift({ scope: { name: canary }, metrics: [counter()] });
    expect(projectMetrics(input, privateResource).scopeMetrics).toEqual([]);
    const review = metrics([counter('ctr.review.runs'), counter('ctr.model.calls')]);
    review.scopeMetrics[0]!.scope = { name: 'ctr-review' };
    expect(projectMetrics(review, privateResource).scopeMetrics[0]?.metrics).toHaveLength(2);
  });

  it('projects the recovery sweep histogram with fixed descriptor and no private metadata', () => {
    const recovery: HistogramMetricData = {
      descriptor: {
        name: 'ctr.recovery.sweep.missed_pull_requests',
        description: canary,
        unit: canary,
        valueType: ValueType.DOUBLE,
      },
      aggregationTemporality: AggregationTemporality.CUMULATIVE,
      dataPointType: DataPointType.HISTOGRAM,
      dataPoints: [
        {
          startTime: [100, 0],
          endTime: [101, 0],
          attributes: { 'ctr.tenant_id': canary },
          value: {
            buckets: { boundaries: [0, 1, 2], counts: [1, 0, 1, 0] },
            count: 2,
            sum: 2,
            min: 0,
            max: 2,
          },
        },
      ],
    };
    const output = projectMetrics(metrics([recovery]), privateResource);
    expect(JSON.stringify(output)).not.toContain(canary);
    const projected = output.scopeMetrics[0]?.metrics[0];
    expect(projected?.descriptor).toEqual({
      name: 'ctr.recovery.sweep.missed_pull_requests',
      description: 'Observed missed pull requests per completed recovery sweep',
      unit: '{pull_request}',
      valueType: ValueType.DOUBLE,
    });
    expect(projected?.dataPointType).toBe(DataPointType.HISTOGRAM);
    expect(projected?.dataPoints[0]?.attributes).toEqual({});
    expect(projected?.dataPoints[0]?.value).toEqual({
      buckets: { boundaries: [0, 1, 2], counts: [1, 0, 1, 0] },
      count: 2,
      sum: 2,
      min: 0,
      max: 2,
    });
  });

  it('projects delivery sweep histograms with bounded labels and fixed metadata', () => {
    const delivery: HistogramMetricData = {
      descriptor: {
        name: 'ctr.delivery.sweep.total',
        description: canary,
        unit: canary,
        valueType: ValueType.DOUBLE,
      },
      aggregationTemporality: AggregationTemporality.CUMULATIVE,
      dataPointType: DataPointType.HISTOGRAM,
      dataPoints: [
        {
          startTime: [100, 0],
          endTime: [101, 0],
          attributes: { app: 'review', outcome: 'observed_failures', 'ctr.tenant_id': canary },
          value: {
            buckets: { boundaries: [0, 1, 2], counts: [1, 0, 1, 0] },
            count: 2,
            sum: 2,
          },
        },
        {
          startTime: [100, 0],
          endTime: [101, 0],
          attributes: { app: canary, outcome: 'alert_conditions' },
          value: { buckets: { boundaries: [0], counts: [1, 0] }, count: 1, sum: 0 },
        },
      ],
    };
    const output = projectMetrics(metrics([delivery]), privateResource);
    expect(JSON.stringify(output)).not.toContain(canary);
    const projected = output.scopeMetrics[0]?.metrics[0];
    expect(projected?.descriptor).toEqual({
      name: 'ctr.delivery.sweep.total',
      description: 'Observed per-app delivery sweep totals',
      unit: '{item}',
      valueType: ValueType.DOUBLE,
    });
    expect(projected?.dataPoints.map((point) => point.attributes)).toEqual([
      { app: 'review', outcome: 'observed_failures' },
      { outcome: 'alert_conditions' },
    ]);
    expect(projected?.dataPoints.map((point) => point.value)).toEqual([
      { buckets: { boundaries: [0, 1, 2], counts: [1, 0, 1, 0] }, count: 2, sum: 2 },
      { buckets: { boundaries: [0], counts: [1, 0] }, count: 1, sum: 0 },
    ]);
  });

  it('rejects nonfinite/negative scalars and malformed histogram values', () => {
    for (const value of [Number.NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
      const input = counter();
      input.dataPoints[0] = { ...input.dataPoints[0]!, value };
      expect(projectMetrics(metrics([input]), privateResource).scopeMetrics).toEqual([]);
    }
    for (const value of [
      { buckets: { boundaries: [1, 0.1], counts: [1, 1, 1] }, count: 3 },
      { buckets: { boundaries: [1], counts: [1, 1] }, count: 9 },
      { buckets: { boundaries: [1], counts: [1, -1] }, count: 0 },
      { buckets: { boundaries: [1], counts: [1, 1] }, count: 2, sum: Number.NaN },
      { buckets: { boundaries: [1], counts: [1, 1] }, count: 2, min: 3, max: 1 },
    ]) {
      const input = histogram();
      input.dataPoints[0] = { ...input.dataPoints[0]!, value };
      expect(projectMetrics(metrics([input]), privateResource).scopeMetrics).toEqual([]);
    }
  });

  it('copies histogram buckets and applies per-export limits', () => {
    const input = histogram(),
      original = input.dataPoints[0]!.value;
    input.dataPoints.splice(
      0,
      input.dataPoints.length,
      ...Array.from({ length: EXPORT_LIMITS.points + 10 }, () => input.dataPoints[0]!),
    );
    const output = projectMetrics(
      metrics(Array.from({ length: EXPORT_LIMITS.metrics + 5 }, () => input)),
      privateResource,
    );
    expect(output.scopeMetrics[0]?.metrics).toHaveLength(EXPORT_LIMITS.metrics);
    expect(output.scopeMetrics[0]?.metrics[0]?.dataPoints).toHaveLength(EXPORT_LIMITS.points);
    original.buckets.boundaries[0] = 99;
    expect(
      (output.scopeMetrics[0]!.metrics[0] as HistogramMetricData).dataPoints[0]!.value.buckets
        .boundaries,
    ).toEqual([0.1, 1]);
  });
});

import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { metrics, trace } from '@opentelemetry/api';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  TracerProvider,
  AlwaysOnSampler,
  type ReadableSpan,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  AggregationTemporality,
  AggregationType,
  type PushMetricExporter,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base';
import {
  projectAttributes,
  projectDeliveryAttributes,
  projectMetrics,
  projectSpans,
} from './privacy.js';
import {
  parseObservabilityConfiguration,
  rejectAmbientOtlpConfiguration,
  type ObservabilityConfiguration,
} from './config.js';
import {
  createRuntimeMeasurements,
  DISABLED_MEASUREMENTS,
  type RecoveryRuntimeMeasurements,
} from './measurements.js';

export interface RuntimeTelemetryHealth {
  readonly invalidMeasurements: number;
  readonly traceExportFailures: number;
  readonly metricExportFailures: number;
}
export interface RuntimeTelemetry {
  readonly enabled: boolean;
  readonly measurements: RecoveryRuntimeMeasurements;
  health(): RuntimeTelemetryHealth;
  /** False means export failed; it never turns a business operation into a telemetry error. */
  flush(): Promise<boolean>;
  shutdown(): Promise<boolean>;
}
export class ObservabilityStartupError extends Error {
  constructor() {
    super('Observability SDK registration failed');
    this.name = 'ObservabilityStartupError';
  }
}
let active = false;
const HTTP_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 8, 9, 10, 15, 30];
const REVIEW_BUCKETS = [1, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 21600, 86400, 2592000];
const RECOVERY_SWEEP_BUCKETS = [0, 1, 2, 5, 10, 25, 50, 100, 250, 1000];

/**
 * Register real trace/metric SDK providers explicitly. There are no automatic HTTP,
 * filesystem, cloud-resource, process-resource or log detectors/instrumentations.
 * Runtime OTEL_* settings cannot select another endpoint, add headers or resource data.
 */
export async function startRuntimeTelemetry(
  configuration: ObservabilityConfiguration,
): Promise<RuntimeTelemetry> {
  const config = parseObservabilityConfiguration(configuration.service, {
    CTR_OBSERVABILITY_MODE: configuration.mode,
    ...(configuration.mode === 'disabled'
      ? {}
      : { CTR_OBSERVABILITY_COLLECTOR_URL: configuration.collectorUrl }),
  });
  const health = { invalidMeasurements: 0, traceExportFailures: 0, metricExportFailures: 0 };
  if (config.mode === 'disabled')
    return {
      enabled: false,
      measurements: DISABLED_MEASUREMENTS,
      health: () => ({ ...health }),
      flush: async () => true,
      shutdown: async () => true,
    };
  rejectAmbientOtlpConfiguration(process.env);
  if (active) throw new ObservabilityStartupError();
  active = true;
  const resource = resourceFromAttributes({
    'service.name': `ctr-${config.service}`,
    'service.version': '0.0.0',
  });
  // Separate owned agents prevent unlimited idle sockets and are destroyed on every shutdown.
  const traceAgent =
    config.mode === 'local_reference'
      ? new HttpAgent({ keepAlive: false, maxSockets: 1, maxFreeSockets: 0 })
      : new HttpsAgent({ keepAlive: false, maxSockets: 1, maxFreeSockets: 0 });
  const metricAgent =
    config.mode === 'local_reference'
      ? new HttpAgent({ keepAlive: false, maxSockets: 1, maxFreeSockets: 0 })
      : new HttpsAgent({ keepAlive: false, maxSockets: 1, maxFreeSockets: 0 });
  try {
    const exporterOptions = {
      headers: {},
      compression: CompressionAlgorithm.NONE,
      concurrencyLimit: 1,
      timeoutMillis: 1000,
      keepAlive: false,
    };
    const traceTransport = new OTLPTraceExporter({
      ...exporterOptions,
      // BSP drains up to four queued batches concurrently with one automatic
      // export. Permit that bounded drain; the owned agent still uses one socket.
      concurrencyLimit: 5,
      url: `${config.collectorUrl}/v1/traces`,
      httpAgentOptions: () => traceAgent,
    });
    const metricTransport = new OTLPMetricExporter({
      ...exporterOptions,
      url: `${config.collectorUrl}/v1/metrics`,
      httpAgentOptions: () => metricAgent,
      temporalityPreference: AggregationTemporality.CUMULATIVE,
    });
    function callback(signal: 'trace' | 'metric', done: (result: ExportResult) => void) {
      let called = false;
      return (result: ExportResult): void => {
        if (called) return;
        called = true;
        if (result.code !== ExportResultCode.SUCCESS) {
          if (signal === 'trace') health.traceExportFailures++;
          else health.metricExportFailures++;
          done({ code: ExportResultCode.FAILED, error: new Error('Telemetry export failed') });
        } else done({ code: ExportResultCode.SUCCESS });
      };
    }
    const spanExporter: SpanExporter = {
      export(spans: ReadableSpan[], done) {
        const finish = callback('trace', done);
        try {
          traceTransport.export(projectSpans(spans, resource), finish);
        } catch {
          finish({ code: ExportResultCode.FAILED });
        }
      },
      shutdown: () => traceTransport.shutdown(),
      forceFlush: () => traceTransport.forceFlush(),
    };
    const metricExporter: PushMetricExporter = {
      export(data: ResourceMetrics, done) {
        const finish = callback('metric', done);
        try {
          metricTransport.export(projectMetrics(data, resource), finish);
        } catch {
          finish({ code: ExportResultCode.FAILED });
        }
      },
      shutdown: () => metricTransport.shutdown(),
      forceFlush: () => metricTransport.forceFlush(),
      selectAggregationTemporality: () => AggregationTemporality.CUMULATIVE,
      // Applied only when no allowlisted view matches. A wildcard DROP view would
      // collide with the allowed stream's descriptor and suppress its data.
      selectAggregation: () => ({ type: AggregationType.DROP }),
    };
    const reader = new PeriodicExportingMetricReader({
      exporter: metricExporter,
      exportIntervalMillis: 15000,
      exportTimeoutMillis: 2000,
    });
    const histogramBuckets: Readonly<Record<string, readonly number[]>> = {
      'ctr.runtime.http.duration': HTTP_BUCKETS,
      'ctr.runtime.execution.duration': REVIEW_BUCKETS,
      'ctr.recovery.sweep.missed_pull_requests': RECOVERY_SWEEP_BUCKETS,
      'ctr.delivery.sweep.total': RECOVERY_SWEEP_BUCKETS,
      'ctr.model.tokens': [1, 100, 1000, 10000, 100000, 1000000],
    };
    const instrumentNames = [
      'ctr.runtime.http.requests',
      'ctr.runtime.http.duration',
      'ctr.runtime.execution.total',
      'ctr.runtime.execution.duration',
      'ctr.runtime.measurement.invalid',
      'ctr.recovery.sweep.missed_pull_requests',
      'ctr.delivery.sweep.total',
      'ctr.review.runs',
      'ctr.model.calls',
      'ctr.model.tokens',
    ];
    const unattributedInstruments = new Set([
      'ctr.runtime.measurement.invalid',
      'ctr.recovery.sweep.missed_pull_requests',
    ]);
    const meter = new MeterProvider({
      resource,
      readers: [reader],
      views: [
        ...instrumentNames.map((name) => ({
          instrumentName: name,
          meterName:
            name.startsWith('ctr.runtime.') ||
            name === 'ctr.recovery.sweep.missed_pull_requests' ||
            name === 'ctr.delivery.sweep.total'
              ? 'ctr-runtime'
              : 'ctr-review',
          aggregationCardinalityLimit: 128,
          attributesProcessors: [
            {
              process:
                name === 'ctr.delivery.sweep.total'
                  ? projectDeliveryAttributes
                  : unattributedInstruments.has(name)
                    ? () => ({})
                    : projectAttributes,
            },
          ],
          ...(histogramBuckets[name] === undefined
            ? {}
            : {
                aggregation: {
                  type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM as const,
                  options: { boundaries: [...histogramBuckets[name]!] },
                },
              }),
        })),
      ],
    });
    const spans = new BatchSpanProcessor({
      exporter: spanExporter,
      maxQueueSize: 64,
      maxExportBatchSize: 16,
      scheduledDelayMillis: 1000,
      exportTimeoutMillis: 2000,
    });
    const tracer = new TracerProvider({
      resource,
      sampler: new AlwaysOnSampler(),
      spanProcessors: [spans],
      spanLimits: {
        attributeCountLimit: 16,
        attributeValueLengthLimit: 128,
        eventCountLimit: 0,
        linkCountLimit: 0,
        attributePerEventCountLimit: 0,
        attributePerLinkCountLimit: 0,
      },
    });
    let traceRegistered = false;
    let meterRegistered = false;
    let closed = false;
    let closing: Promise<boolean> | undefined;
    async function shutdown(): Promise<boolean> {
      if (closing) return closing;
      closed = true;
      closing = (async () => {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              Promise.allSettled([tracer.shutdown(), meter.shutdown({ timeoutMillis: 4000 })]),
              new Promise<undefined>((resolve) => {
                timer = setTimeout(() => resolve(undefined), 4000);
              }),
            ]);
            return (
              result !== undefined &&
              result.every((value) => value.status === 'fulfilled') &&
              health.traceExportFailures === 0 &&
              health.metricExportFailures === 0
            );
          } finally {
            if (timer) clearTimeout(timer);
          }
        } finally {
          traceAgent.destroy();
          metricAgent.destroy();
          if (traceRegistered) trace.disable();
          if (meterRegistered) metrics.disable();
          active = false;
        }
      })();
      return closing;
    }
    try {
      traceRegistered = trace.setGlobalTracerProvider(tracer);
      if (!traceRegistered) throw new ObservabilityStartupError();
      meterRegistered = metrics.setGlobalMeterProvider(meter);
      if (!meterRegistered) throw new ObservabilityStartupError();
      const measurements = createRuntimeMeasurements(
        meter.getMeter('ctr-runtime'),
        tracer.getTracer('ctr-runtime'),
        health,
      );
      return {
        enabled: true,
        measurements,
        health: () => ({ ...health }),
        shutdown,
        async flush() {
          if (closed) return false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const completed = await Promise.race([
              (async () => {
                await Promise.all([
                  tracer.forceFlush({ timeoutMillis: 4000 }),
                  meter.forceFlush({ timeoutMillis: 4000 }),
                ]);
                // BSP forceFlush only drains its buffer. An automatic export
                // already in flight is owned by the transport, not that buffer.
                await Promise.all([traceTransport.forceFlush(), metricTransport.forceFlush()]);
                return true;
              })(),
              new Promise<false>((resolve) => {
                timer = setTimeout(() => resolve(false), 4000);
              }),
            ]);
            return (
              completed && health.traceExportFailures === 0 && health.metricExportFailures === 0
            );
          } catch {
            return false;
          } finally {
            if (timer) clearTimeout(timer);
          }
        },
      };
    } catch {
      await shutdown();
      throw new ObservabilityStartupError();
    }
  } catch {
    traceAgent.destroy();
    metricAgent.destroy();
    active = false;
    throw new ObservabilityStartupError();
  }
}

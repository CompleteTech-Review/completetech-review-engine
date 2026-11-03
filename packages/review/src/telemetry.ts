import {
  SpanStatusCode,
  metrics,
  trace,
  type Attributes,
  type Counter,
  type Histogram,
  type Meter,
  type Span,
  type Tracer,
} from '@opentelemetry/api';

/** Scalar values are safe to serialize into structured logs. */
export type LogAttributeValue = string | number | boolean;

export interface ReviewLogRecord {
  readonly level: 'info' | 'warn' | 'error';
  readonly event: string;
  readonly runId: string;
  readonly tenantId: string;
  readonly timestamp: string;
  readonly attributes?: Readonly<Record<string, LogAttributeValue>>;
}

export type ReviewLogSink = (record: ReviewLogRecord) => void;

export interface ReviewTelemetrySpan {
  setAttribute(key: string, value: string | number | boolean): void;
  setStatus(status: 'ok' | 'error', message?: string): void;
  /** Record only the error name; messages may contain prompt or response text. */
  recordException(errorName: string): void;
  end(): void;
}

/**
 * Telemetry seam for a review run and its model calls. The default implementation
 * uses the OpenTelemetry API's global tracer/meter, so it is a no-op until the host
 * application registers an SDK provider. Tests inject a recording implementation.
 */
export interface ReviewTelemetry {
  startSpan(name: string, attributes: Attributes): ReviewTelemetrySpan;
  recordCounter(name: string, value: number, attributes?: Attributes): void;
  recordHistogram(name: string, value: number, attributes?: Attributes): void;
  log(record: ReviewLogRecord): void;
}

export interface OtelReviewTelemetryOptions {
  readonly tracer?: Tracer;
  readonly meter?: Meter;
  readonly logSink?: ReviewLogSink;
  readonly serviceName?: string;
}

class OpenTelemetrySpan implements ReviewTelemetrySpan {
  constructor(private readonly span: Span) {}

  setAttribute(key: string, value: string | number | boolean): void {
    this.span.setAttribute(key, value);
  }

  setStatus(status: 'ok' | 'error', message?: string): void {
    this.span.setStatus({
      code: status === 'ok' ? SpanStatusCode.OK : SpanStatusCode.ERROR,
      ...(message === undefined ? {} : { message }),
    });
  }

  recordException(errorName: string): void {
    this.span.recordException(new Error(errorName));
  }

  end(): void {
    this.span.end();
  }
}

/**
 * OpenTelemetry-backed telemetry. Spans use the GenAI semantic attribute names
 * (`gen_ai.*`) for model calls and `ctr.*` for the review run. Structured logs go to
 * stderr by default so the CLI's JSON summary on stdout stays parseable.
 */
export class OtelReviewTelemetry implements ReviewTelemetry {
  private readonly tracer: Tracer;
  private readonly meter: Meter;
  private readonly logSink: ReviewLogSink;
  private readonly counters = new Map<string, Counter>();
  private readonly histograms = new Map<string, Histogram>();

  constructor(options: OtelReviewTelemetryOptions = {}) {
    const serviceName = options.serviceName ?? 'ctr-review';
    this.tracer = options.tracer ?? trace.getTracer(serviceName);
    this.meter = options.meter ?? metrics.getMeter(serviceName);
    this.logSink =
      options.logSink ??
      ((record) => {
        if (process.env['CTR_TELEMETRY_LOG'] === 'stderr') {
          process.stderr.write(`${JSON.stringify(record)}\n`);
        }
      });
  }

  startSpan(name: string, attributes: Attributes): ReviewTelemetrySpan {
    return new OpenTelemetrySpan(this.tracer.startSpan(name, { attributes }));
  }

  recordCounter(name: string, value: number, attributes: Attributes = {}): void {
    let counter = this.counters.get(name);
    if (counter === undefined) {
      counter = this.meter.createCounter(name);
      this.counters.set(name, counter);
    }
    counter.add(value, attributes);
  }

  recordHistogram(name: string, value: number, attributes: Attributes = {}): void {
    let histogram = this.histograms.get(name);
    if (histogram === undefined) {
      histogram = this.meter.createHistogram(name);
      this.histograms.set(name, histogram);
    }
    histogram.record(value, attributes);
  }

  log(record: ReviewLogRecord): void {
    this.logSink(record);
  }
}

export function createReviewTelemetry(options: OtelReviewTelemetryOptions = {}): ReviewTelemetry {
  return new OtelReviewTelemetry(options);
}

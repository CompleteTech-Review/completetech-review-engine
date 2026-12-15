import {
  SpanStatusCode,
  type Attributes,
  type Meter,
  type Tracer,
  type Span,
} from '@opentelemetry/api';

import type { RecoverySweepSummary } from './recovery-sweeps.js';

export const HTTP_ROUTES = [
  'webhook_review',
  'webhook_planner',
  'health',
  'readiness',
  'other',
] as const;
export type HttpRoute = (typeof HTTP_ROUTES)[number];
export type ExecutionOutcome = 'completed' | 'failed' | 'cancelled' | 'incomplete' | 'replayed';
export type HttpOutcome = 'ok' | 'error' | 'aborted';
export interface MeasurementHealth {
  invalidMeasurements: number;
}
export interface RuntimeMeasurements {
  beginHttp(
    route: HttpRoute,
    method: string,
  ): {
    finish(statusCode: number | undefined, outcome?: HttpOutcome): void;
  };
  beginExecution(): { finish(outcome: ExecutionOutcome): void };
}
export interface RecoveryRuntimeMeasurements extends RuntimeMeasurements {
  recordRecoverySweep(summary: RecoverySweepSummary): void;
}
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const EXECUTIONS = new Set<ExecutionOutcome>([
  'completed',
  'failed',
  'cancelled',
  'incomplete',
  'replayed',
]);
const OUTCOMES = new Set<HttpOutcome>(['ok', 'error', 'aborted']);
/** Fixed-cardinality measurements. No caller strings become dimensions or span text. */
export function createRuntimeMeasurements(
  meter: Meter,
  tracer: Tracer,
  health: MeasurementHealth,
  now: () => number = () => performance.now(),
): RecoveryRuntimeMeasurements {
  const requests = meter.createCounter('ctr.runtime.http.requests', { unit: '{request}' });
  const httpDuration = meter.createHistogram('ctr.runtime.http.duration', { unit: 's' });
  const executions = meter.createCounter('ctr.runtime.execution.total', { unit: '{execution}' });
  const executionDuration = meter.createHistogram('ctr.runtime.execution.duration', { unit: 's' });
  const missed = meter.createHistogram('ctr.recovery.sweep.missed_pull_requests', {
    unit: '{pull_request}',
  });
  const invalid = meter.createCounter('ctr.runtime.measurement.invalid', { unit: '{measurement}' });
  const invalidMeasurement = (): void => {
    health.invalidMeasurements++;
    try {
      invalid.add(1);
    } catch {
      /* Telemetry failure cannot change business results. */
    }
  };
  const safeSpan = (name: string, attributes: Attributes = {}): Span | undefined => {
    try {
      return tracer.startSpan(name, { attributes });
    } catch {
      invalidMeasurement();
      return undefined;
    }
  };
  const endSpan = (span: Span | undefined): void => {
    try {
      span?.end();
    } catch {
      invalidMeasurement();
    }
  };
  const elapsed = (start: number): number | undefined => {
    const duration = (now() - start) / 1000;
    if (Number.isFinite(duration) && duration >= 0) return duration;
    invalidMeasurement();
  };
  return {
    recordRecoverySweep(summary) {
      if (summary?.evidence === 'incomplete' || summary?.evidence === 'unavailable') return;
      if (
        summary?.evidence !== 'complete' ||
        !Number.isSafeInteger(summary.missedPullRequests) ||
        summary.missedPullRequests < 0
      ) {
        invalidMeasurement();
        return;
      }
      try {
        missed.record(summary.missedPullRequests);
      } catch {
        invalidMeasurement();
      }
    },
    beginHttp(route, inputMethod) {
      // The public type also has a runtime guard because request/plugin values are untrusted.
      const category = HTTP_ROUTES.includes(route) ? route : 'other';
      const method = METHODS.has(inputMethod) ? inputMethod : 'OTHER';
      const start = now();
      const span = safeSpan('ctr.http.request', { route: category, method });
      let ended = false;
      return {
        finish(statusCode, inputOutcome) {
          if (ended) return;
          ended = true;
          const status =
            Number.isInteger(statusCode) && statusCode! >= 100 && statusCode! <= 599
              ? `${Math.floor(statusCode! / 100)}xx`
              : 'none';
          const proposed = inputOutcome ?? (status === '5xx' || status === 'none' ? 'error' : 'ok');
          const outcome = OUTCOMES.has(proposed) ? proposed : 'error';
          const attributes: Attributes = { route: category, method, status_class: status, outcome };
          try {
            span?.setAttributes(attributes);
            span?.setStatus({ code: outcome === 'ok' ? SpanStatusCode.OK : SpanStatusCode.ERROR });
            requests.add(1, attributes);
            const seconds = elapsed(start);
            if (seconds !== undefined) httpDuration.record(seconds, attributes);
          } catch {
            invalidMeasurement();
          } finally {
            endSpan(span);
          }
        },
      };
    },
    beginExecution() {
      const start = now();
      const span = safeSpan('ctr.review.execution');
      let ended = false;
      return {
        finish(inputOutcome) {
          if (ended) return;
          ended = true;
          const outcome = EXECUTIONS.has(inputOutcome) ? inputOutcome : 'failed';
          try {
            span?.setAttribute('outcome', outcome);
            span?.setStatus({
              code:
                outcome === 'completed' || outcome === 'replayed'
                  ? SpanStatusCode.OK
                  : SpanStatusCode.ERROR,
            });
            executions.add(1, { outcome });
            const seconds = elapsed(start);
            if (seconds !== undefined) executionDuration.record(seconds, { outcome });
          } catch {
            invalidMeasurement();
          } finally {
            endSpan(span);
          }
        },
      };
    },
  };
}

/** Disabled mode does not register an SDK or initiate any export. */
export const DISABLED_MEASUREMENTS: RecoveryRuntimeMeasurements = Object.freeze({
  recordRecoverySweep: () => undefined,
  beginHttp: () => ({ finish: () => undefined }),
  beginExecution: () => ({ finish: () => undefined }),
});

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { HttpRoute, RuntimeMeasurements } from '@ctr/observability';

function routeCategory(request: FastifyRequest): HttpRoute {
  const route = request.routeOptions.url;
  if (
    route === '/github/webhooks/:app' &&
    typeof request.params === 'object' &&
    request.params !== null &&
    'app' in request.params
  ) {
    if (request.params.app === 'review') return 'webhook_review';
    if (request.params.app === 'planner') return 'webhook_planner';
  }
  if (route === '/healthz') return 'health';
  if (route === '/readyz') return 'readiness';
  return 'other';
}

/** No HTTP instrumentation library receives raw request URLs, headers or bodies. */
export function registerApiTelemetry(
  app: FastifyInstance,
  measurements: RuntimeMeasurements,
): void {
  const active = new WeakMap<FastifyRequest, ReturnType<RuntimeMeasurements['beginHttp']>>();
  app.addHook('onRequest', async (request, reply) => {
    const measurement = measurements.beginHttp(routeCategory(request), request.method);
    active.set(request, measurement);
    const aborted = (): void => measurement.finish(undefined, 'aborted');
    const closed = (): void => {
      if (!reply.raw.writableFinished) aborted();
    };
    request.raw.once('aborted', aborted);
    reply.raw.once('close', closed);
    reply.raw.once('finish', () => {
      request.raw.off('aborted', aborted);
      reply.raw.off('close', closed);
    });
  });
  app.addHook('onResponse', async (request, reply) => {
    active.get(request)?.finish(reply.statusCode);
    active.delete(request);
  });
}

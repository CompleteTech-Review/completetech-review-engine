import type { FastifyInstance, FastifyRequest } from 'fastify';

export interface ProviderConnectionTestPorts {
  /** Verify current identity, CSRF protection and an explicit grant for this tenant and model. */
  authorize(
    request: FastifyRequest,
    tenantId: string,
    reference: ModelReference,
    signal: AbortSignal,
  ): Promise<boolean>;
  /** Trusted composition must use RegistryRuntime.probe, including its registry and terms gates. */
  probe(tenantId: string, reference: ModelReference, signal: AbortSignal): Promise<unknown>;
}
interface ModelReference {
  modelId: string;
  modelVersion: number;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function registerProviderConnectionTest(
  app: FastifyInstance,
  ports: ProviderConnectionTestPorts,
): void {
  let active = 0;
  app.post(
    '/provider-connections/test',
    {
      logLevel: 'silent',
      bodyLimit: 1024,
      config: {
        authorization: {
          kind: 'protected',
          action: 'session',
          target: (request) => ({
            tenantId:
              typeof request.headers['x-tenant-id'] === 'string'
                ? request.headers['x-tenant-id']
                : '',
            scope: 'tenant',
          }),
        },
      },
      errorHandler: (_error, _request, reply) => {
        void reply.code(400).send({ error: 'invalid_request' });
      },
    },
    async (request, reply) => {
      const value = request.body;
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).sort().join(',') !== 'modelId,modelVersion'
      )
        return reply.code(400).send({ error: 'invalid_request' });
      const { modelId, modelVersion } = value as Record<string, unknown>;
      if (
        typeof modelId !== 'string' ||
        !uuid.test(modelId) ||
        !Number.isSafeInteger(modelVersion) ||
        (modelVersion as number) < 1
      )
        return reply.code(400).send({ error: 'invalid_request' });
      if (active >= 16) return reply.code(503).send({ error: 'probe_unavailable' });
      const tenantId = request.headers['x-tenant-id'] as string;
      const reference = Object.freeze({ modelId, modelVersion: modelVersion as number });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      const abort = () => controller.abort();
      request.raw.once('aborted', abort);
      active++;
      const work = (async () => {
        if ((await ports.authorize(request, tenantId, reference, controller.signal)) !== true)
          return false;
        if (controller.signal.aborted) throw new Error();
        await ports.probe(tenantId, reference, controller.signal);
        if (controller.signal.aborted) throw new Error();
        return true;
      })();
      void work.then(
        () => {
          active--;
        },
        () => {
          active--;
        },
      );
      try {
        const allowed = await Promise.race([
          work,
          new Promise<never>((_, reject) =>
            controller.signal.addEventListener('abort', () => reject(new Error()), { once: true }),
          ),
        ]);
        return allowed
          ? reply.send({ status: 'passed' })
          : reply.code(403).send({ error: 'access_denied' });
      } catch {
        return reply.code(503).send({ error: 'probe_unavailable' });
      } finally {
        clearTimeout(timer);
        request.raw.off('aborted', abort);
        controller.abort();
      }
    },
  );
}

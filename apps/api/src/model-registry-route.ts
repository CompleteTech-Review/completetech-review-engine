import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifiedPrincipal } from './authorization.js';
import type { CatalogItem } from './model-registry-catalog.js';

export interface ModelRegistryCatalog {
  list(signal?: AbortSignal): Promise<CatalogItem[]>;
}

/**
 * The implementation must hold the actor/tenant grant lock for the whole callback,
 * serialize it with grant revocation, and durably record either outcome before return.
 */
export interface ModelRegistryRouteAuthority {
  serializedRead(input: {
    tenantId: string;
    actorId: string;
    signal: AbortSignal;
    read: () => Promise<CatalogItem[]>;
  }): Promise<{ committed: true; items: CatalogItem[] }>;
  denial(input: {
    tenantId: string;
    actorId: string;
    signal: AbortSignal;
  }): Promise<{ committed: true }>;
}

export interface ModelRegistryRouteOptions {
  readonly catalog: ModelRegistryCatalog;
  readonly authority: ModelRegistryRouteAuthority;
}

/** Register only on an explicitly constructed test app; production composition does not call this. */
export function registerModelRegistryRoute(
  app: FastifyInstance,
  options: ModelRegistryRouteOptions,
): void {
  app.get(
    '/model-registry',
    {
      config: {
        authorization: {
          kind: 'protected',
          action: 'session',
          target: (request: FastifyRequest) => ({
            tenantId: String(request.headers['x-tenant-id'] ?? ''),
            scope: 'tenant',
          }),
        },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const principal = verifiedPrincipal(request);
      const tenantId = request.headers['x-tenant-id'];
      if (
        !principal ||
        typeof tenantId !== 'string' ||
        principal.tenantId !== tenantId ||
        principal.actor.type !== 'user'
      )
        return reply.code(503).send({ error: 'catalog_unavailable' });
      const controller = new AbortController();
      const disconnected = () => controller.abort();
      request.raw.once('aborted', disconnected);
      reply.raw.once('close', disconnected);
      try {
        const result = await options.authority.serializedRead({
          tenantId: principal.tenantId,
          actorId: principal.actor.id,
          signal: controller.signal,
          read: () => options.catalog.list(controller.signal),
        });
        if (!result || result.committed !== true || !Array.isArray(result.items)) throw new Error();
        return reply.code(200).send({ models: result.items });
      } catch {
        try {
          const audited = await options.authority.denial({
            tenantId: principal.tenantId,
            actorId: principal.actor.id,
            signal: controller.signal,
          });
          if (!audited || audited.committed !== true) throw new Error();
          return reply.code(403).send({ error: 'access_denied' });
        } catch {
          return reply.code(503).send({ error: 'catalog_unavailable' });
        }
      } finally {
        request.raw.removeListener('aborted', disconnected);
        reply.raw.removeListener('close', disconnected);
      }
    },
  );
}

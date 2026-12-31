import type { FastifyInstance } from 'fastify';
import { openAuthorizationAuditStore, openIdentitySessionStore } from '@ctr/db';
import { buildApp, type BuildAppOptions } from './app.js';
import { createGitHubUserClient } from './github-user-client.js';
import { createIdentityCipher } from './identity-crypto.js';
import { createIdentityService } from './identity-service.js';
import type { IdentityServerConfiguration } from './identity-config.js';

/**
 * Production composition for a mounted private identity bundle. Every pool is opened
 * from an explicit credential; DATABASE_URL is never a session or audit fallback.
 */
export async function buildIdentityApplication(
  identity: IdentityServerConfiguration,
  options: Omit<BuildAppOptions, 'authorization'>,
): Promise<FastifyInstance> {
  let sessionStore: ReturnType<typeof openIdentitySessionStore> | undefined;
  let audit: ReturnType<typeof openAuthorizationAuditStore> | undefined;
  let app: FastifyInstance | undefined;
  let service: ReturnType<typeof createIdentityService> | undefined;
  try {
    const cipher = createIdentityCipher(identity.sessionKeys);
    const client = createGitHubUserClient({
      clientId: identity.github.clientId,
      clientSecret: identity.github.clientSecret,
      redirectUri: `${identity.publicOrigin}/auth/github/callback`,
    });
    sessionStore = openIdentitySessionStore({
      connectionString: identity.database.identityUrl,
      schema: identity.database.schema,
      includeRouting: identity.database.includeRouting === true,
      includePullRequestNumber: identity.database.includePullRequestNumber === true,
      appNamespace: identity.github.namespace,
      githubAppId: identity.github.appId,
    });
    audit = openAuthorizationAuditStore({
      tenantConnectionString: identity.database.tenantAuditUrl,
      securityConnectionString: identity.database.securityAuditUrl,
      schema: identity.database.schema,
    });
    service = createIdentityService({
      publicOrigin: identity.publicOrigin,
      clientId: identity.github.clientId,
      appNamespace: identity.github.namespace,
      githubAppId: identity.github.appId,
      cipher,
      client,
      store: sessionStore,
      audit,
    });
    app = buildApp({ ...options, authorization: service.authorization });
    service.register(app);
    return app;
  } catch {
    // Construction can fail after a pool or the ingress runtime was allocated.
    if (app) await app.close().catch(() => {});
    if (service) await service.close().catch(() => {});
    else await Promise.allSettled([sessionStore?.close(), audit?.close()]);
    throw new Error('Identity application unavailable');
  }
}

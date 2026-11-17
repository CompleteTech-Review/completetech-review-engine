import { createAppJwt } from './app-auth.js';
import type { App } from './app-auth.js';
import { cachedToken, invalidateToken, storeToken, type TokenScope } from './token-cache.js';

export type InstallationBinding = Readonly<{
  app: App;
  installationId: number;
  repositoryId: number;
  owner: string;
  repo: string;
}>;
export type InstallationOperation =
  | { kind: 'app' }
  | { kind: 'pull'; number: number }
  | { kind: 'compare'; baseSha: string; headSha: string; format: 'json' | 'diff' }
  | { kind: 'blob'; sha: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'tree'; sha: string };
export type TransportReason =
  'configuration' | 'transport' | 'timeout' | 'cancelled' | 'http' | 'response' | 'closed';

export class SnapshotTransportError extends Error {
  constructor(
    public readonly reason: TransportReason,
    public readonly status?: number,
  ) {
    super(`Snapshot request failed: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'SnapshotTransportError';
  }
}

const fail = (reason: TransportReason): never => {
  throw new SnapshotTransportError(reason);
};
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const sha = /^[a-f0-9]{40}$/;
const segment = /^[A-Za-z0-9_.-]{1,100}$/;
const maxBody = 2 * 1024 * 1024;

async function read(response: Response, json: boolean, signal: AbortSignal): Promise<unknown> {
  if (!response.body) return fail('response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (signal.aborted) return fail('cancelled');
      const item = await reader.read();
      if (signal.aborted) return fail('cancelled');
      if (item.done) break;
      size += item.value.length;
      if (size > maxBody) return fail('response');
      chunks.push(item.value);
    }
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks),
    );
    return json ? (JSON.parse(value) as unknown) : value;
  } catch (error) {
    if (error instanceof SnapshotTransportError) throw error;
    return fail('response');
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
}

function tokenResponse(value: unknown, repositoryId: number): { value: string; expires: number } {
  if (!value || typeof value !== 'object') return fail('response');
  const v = value as Record<string, unknown>;
  if (
    typeof v.token !== 'string' ||
    // Installation credentials are opaque, including GitHub's stateless format.
    // Bound header-safe visible ASCII without assuming an alphabet or JWT shape.
    !/^[\x21-\x7e]{1,4096}$/.test(v.token) ||
    typeof v.expires_at !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v.expires_at)
  )
    return fail('response');
  const expires = Date.parse(v.expires_at);
  if (
    !Number.isFinite(expires) ||
    new Date(expires).toISOString() !==
      (v.expires_at.includes('.') ? v.expires_at : v.expires_at.replace('Z', '.000Z')) ||
    expires <= Date.now() + 60000 ||
    expires > Date.now() + 65 * 60000
  )
    return fail('response');
  if (!v.permissions || typeof v.permissions !== 'object' || Array.isArray(v.permissions))
    return fail('response');
  const permissions = v.permissions as Record<string, unknown>;
  if (
    permissions.contents !== 'read' ||
    permissions.pull_requests !== 'read' ||
    Object.entries(permissions).some(
      ([key, level]) =>
        !['contents', 'pull_requests', 'metadata'].includes(key) || level !== 'read',
    )
  )
    return fail('response');
  // GitHub need not return a repositories list. The explicit request is the scope
  // authority; when a response includes a list, reject any contradictory scope.
  if (
    v.repositories !== undefined &&
    (!Array.isArray(v.repositories) ||
      v.repositories.length !== 1 ||
      !v.repositories[0] ||
      typeof v.repositories[0] !== 'object' ||
      (v.repositories[0] as Record<string, unknown>).id !== repositoryId)
  )
    return fail('response');
  return { value: v.token, expires };
}

/** Internal transport: never exported from the package or returns a credential. */
export function createInstallationClient(
  input: InstallationBinding,
  environment: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
) {
  const binding = { ...input };
  if (
    (binding.app !== 'review' && binding.app !== 'planner') ||
    !positive(binding.installationId) ||
    !positive(binding.repositoryId) ||
    typeof binding.owner !== 'string' ||
    typeof binding.repo !== 'string' ||
    !segment.test(binding.owner) ||
    !segment.test(binding.repo) ||
    binding.owner === '.' ||
    binding.owner === '..' ||
    binding.repo === '.' ||
    binding.repo === '..'
  )
    return fail('configuration');
  const prefix = binding.app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
  const env = {
    [`${prefix}_CLIENT_ID`]: environment[`${prefix}_CLIENT_ID`],
    [`${prefix}_PRIVATE_KEY_PATH`]: environment[`${prefix}_PRIVATE_KEY_PATH`],
  };
  // Fixed least-privilege scope for this call path; shared with any other client
  // holding the identical binding through the process-wide installation cache.
  const scope: TokenScope = {
    app: binding.app,
    clientId: env[`${prefix}_CLIENT_ID`],
    keyPath: env[`${prefix}_PRIVATE_KEY_PATH`],
    installationId: binding.installationId,
    repositories: [binding.repositoryId],
    permissions: { contents: 'read', pull_requests: 'read' },
  };
  let closed = false;
  const lifetime = new AbortController();

  async function exchange(
    path: string,
    credential: string,
    json: boolean,
    signal: AbortSignal,
    data?: object,
  ): Promise<unknown> {
    if (closed) return fail('closed');
    if (signal.aborted) return fail('cancelled');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    lifetime.signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 10000);
    try {
      const response = await transport(new URL(path, 'https://api.github.com'), {
        method: data ? 'POST' : 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: json ? 'application/vnd.github+json' : 'application/vnd.github.diff',
          Authorization: `Bearer ${credential}`,
          'User-Agent': 'ctr-pr-snapshot',
          'X-GitHub-Api-Version': '2026-03-10',
          ...(data ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      if (controller.signal.aborted) {
        await response.body?.cancel().catch(() => {});
        return fail('cancelled');
      }
      if (response.status !== (data ? 201 : 200)) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401) invalidateToken(transport, scope, credential);
        throw new SnapshotTransportError('http', response.status);
      }
      const result = await read(response, json, controller.signal);
      if (controller.signal.aborted) return fail('cancelled');
      return result;
    } catch (error) {
      if (closed) return fail('closed');
      if (timedOut) return fail('timeout');
      if (signal.aborted) return fail('cancelled');
      if (error instanceof SnapshotTransportError) throw error;
      return fail('transport');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      lifetime.signal.removeEventListener('abort', abort);
    }
  }

  return {
    async request(
      operation: InstallationOperation,
      signal: AbortSignal = new AbortController().signal,
    ): Promise<unknown> {
      if (closed) return fail('closed');
      if (signal.aborted) return fail('cancelled');
      if (!operation || typeof operation !== 'object') return fail('configuration');
      const json = operation.kind !== 'compare' || operation.format === 'json';
      let path: string;
      if (operation.kind === 'app') {
        let jwt: string;
        try {
          jwt = await createAppJwt(binding.app, env);
        } catch {
          return fail('configuration');
        }
        if (closed) return fail('closed');
        if (signal.aborted) return fail('cancelled');
        return exchange('/app', jwt, true, signal);
      } else if (operation.kind === 'pull' && positive(operation.number)) {
        path = `/repos/${binding.owner}/${binding.repo}/pulls/${operation.number}`;
      } else if (
        operation.kind === 'compare' &&
        typeof operation.baseSha === 'string' &&
        typeof operation.headSha === 'string' &&
        sha.test(operation.baseSha) &&
        sha.test(operation.headSha) &&
        (operation.format === 'json' || operation.format === 'diff')
      ) {
        path = `/repos/${binding.owner}/${binding.repo}/compare/${operation.baseSha}...${operation.headSha}?per_page=1`;
      } else if (
        (operation.kind === 'commit' || operation.kind === 'tree') &&
        typeof operation.sha === 'string' &&
        sha.test(operation.sha)
      ) {
        path = `/repos/${binding.owner}/${binding.repo}/git/${operation.kind === 'commit' ? 'commits' : 'trees'}/${operation.sha}`;
      } else if (
        operation.kind === 'blob' &&
        typeof operation.sha === 'string' &&
        sha.test(operation.sha)
      ) {
        path = `/repos/${binding.owner}/${binding.repo}/git/blobs/${operation.sha}`;
      } else return fail('configuration');
      let credential = cachedToken(transport, scope);
      if (!credential) {
        let jwt: string;
        try {
          jwt = await createAppJwt(binding.app, env);
        } catch {
          return fail('configuration');
        }
        if (closed) return fail('closed');
        if (signal.aborted) return fail('cancelled');
        const minted = tokenResponse(
          await exchange(
            `/app/installations/${binding.installationId}/access_tokens`,
            jwt,
            true,
            signal,
            { repository_ids: [binding.repositoryId], permissions: { ...scope.permissions } },
          ),
          binding.repositoryId,
        );
        if (closed) return fail('closed');
        if (signal.aborted) return fail('cancelled');
        storeToken(transport, scope, minted);
        credential = minted.value;
      }
      return exchange(path, credential, json, signal);
    },
    close(): void {
      // Closing ends this client only; the shared cache entry expires on its own
      // and remains scoped to the identical binding.
      closed = true;
      lifetime.abort();
    },
  };
}

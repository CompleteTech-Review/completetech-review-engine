import { createAppJwt } from './app-auth.js';
import {
  cachedToken,
  evictInstallation,
  invalidateToken,
  storeToken,
  type TokenScope,
} from './token-cache.js';

export interface LifecycleBinding {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly organizationGithubId: string;
  readonly installationId: string;
  readonly githubInstallationId: string;
  readonly app: 'review' | 'planner';
  readonly githubAppId: string;
  readonly revision: string;
  readonly state: 'active' | 'suspended' | 'deleted';
}
export interface LifecycleRepository {
  readonly id: string;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly archived: boolean;
  readonly ownerId: string;
}
export interface LifecycleObservation {
  readonly state: 'active' | 'suspended' | 'deleted';
  /** GitHub installation ID, not the internal installation UUID. */
  readonly installationId: string;
  readonly appId: string;
  readonly accountId: string;
  readonly suspendedAt: string | null;
  readonly repositories: readonly LifecycleRepository[];
}
export type LifecycleCaptureReason =
  | 'configuration'
  | 'cancelled'
  | 'timeout'
  | 'transport'
  | 'http'
  | 'response'
  | 'changed'
  | 'limit';
export class LifecycleCaptureError extends Error {
  constructor(
    public readonly reason: LifecycleCaptureReason,
    public readonly status?: number,
  ) {
    super(`Installation acquisition failed: ${reason}`);
    this.name = 'LifecycleCaptureError';
  }
}
const fail = (reason: LifecycleCaptureReason, status?: number): never => {
  throw new LifecycleCaptureError(reason, status);
};
const idPattern = /^[1-9][0-9]{0,15}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const segmentPattern = /^[A-Za-z0-9_.-]{1,100}$/;
const maxRepositories = 200;
const maxResponseBytes = 2 * 1024 * 1024;
const maxTotalMs = 30000;
const maxRequestMs = 8000;
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('response');
  return value as Record<string, unknown>;
};
const numericId = (value: unknown): string => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    return fail('response');
  return String(value);
};
const timestamp = (value: unknown): string => {
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(value)
      : null;
  if (
    typeof value !== 'string' ||
    !match ||
    Number(match[2]) < 1 ||
    Number(match[2]) > 12 ||
    Number(match[3]) < 1 ||
    Number(match[3]) > new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate() ||
    Number(match[4]) > 23 ||
    Number(match[5]) > 59 ||
    Number(match[6]) > 59 ||
    !Number.isFinite(Date.parse(value))
  )
    return fail('response');
  return new Date(value).toISOString();
};
function copyBinding(input: LifecycleBinding): LifecycleBinding {
  if (!input || typeof input !== 'object') return fail('configuration');
  const binding = { ...input };
  if (
    ![binding.tenantId, binding.organizationId, binding.installationId].every(
      (value) => typeof value === 'string' && uuidPattern.test(value),
    ) ||
    ![binding.organizationGithubId, binding.githubInstallationId, binding.githubAppId].every(
      (id) => typeof id === 'string' && idPattern.test(id) && Number.isSafeInteger(Number(id)),
    ) ||
    (binding.app !== 'review' && binding.app !== 'planner') ||
    typeof binding.revision !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(binding.revision) ||
    BigInt(binding.revision) > 9223372036854775807n ||
    !['active', 'suspended', 'deleted'].includes(binding.state)
  )
    return fail('configuration');
  return Object.freeze(binding);
}

/**
 * Internal acquisition port. The exported package wrapper supplies process.env and
 * native fetch; this seam permits owned protocol tests without an origin override.
 * Credentials never leave this call or appear in its fixed diagnostic errors.
 */
export async function captureInstallationLifecycle(
  input: LifecycleBinding,
  options: { environment?: NodeJS.ProcessEnv; transport?: typeof fetch } = {},
  signal?: AbortSignal,
): Promise<LifecycleObservation> {
  const binding = copyBinding(input);
  const prefix = binding.app === 'review' ? 'CTR_REVIEW_APP' : 'CTR_PLANNER_APP';
  const sourceEnvironment = options.environment ?? process.env;
  const environment = {
    [`${prefix}_CLIENT_ID`]: sourceEnvironment[`${prefix}_CLIENT_ID`],
    [`${prefix}_PRIVATE_KEY_PATH`]: sourceEnvironment[`${prefix}_PRIVATE_KEY_PATH`],
  };
  const transport = options.transport ?? fetch;
  // Installation-wide metadata:read is the minimum that can enumerate the selected
  // repositories. Reconciliations of one installation reuse it until expiry minus
  // the shared safety margin instead of minting on every capture.
  const scope: TokenScope = {
    app: binding.app,
    clientId: environment[`${prefix}_CLIENT_ID`],
    keyPath: environment[`${prefix}_PRIVATE_KEY_PATH`],
    installationId: binding.githubInstallationId,
    appId: binding.githubAppId,
    repositories: 'all',
    permissions: { metadata: 'read' },
  };
  const lifetime = new AbortController();
  let timedOut = false;
  const stop = () => lifetime.abort();
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  const timer = setTimeout(() => {
    timedOut = true;
    lifetime.abort();
  }, maxTotalMs);
  const check = () => {
    if (lifetime.signal.aborted) return fail(timedOut ? 'timeout' : 'cancelled');
  };
  async function bounded<T>(operation: Promise<T>, currentSignal: AbortSignal): Promise<T> {
    if (currentSignal.aborted) {
      void operation.catch(() => {});
      check();
      return fail('timeout');
    }
    let abort: (() => void) | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          abort = () =>
            reject(
              new LifecycleCaptureError(
                lifetime.signal.aborted ? (timedOut ? 'timeout' : 'cancelled') : 'timeout',
              ),
            );
          currentSignal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) currentSignal.removeEventListener('abort', abort);
    }
  }
  async function request(
    path: string,
    credential: string,
    body?: object,
    allowMissing = false,
  ): Promise<unknown> {
    check();
    const requestController = new AbortController();
    const abort = () => requestController.abort();
    lifetime.signal.addEventListener('abort', abort, { once: true });
    const requestTimer = setTimeout(abort, maxRequestMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const responsePromise = Promise.resolve().then(() =>
        transport(new URL(path, 'https://api.github.com'), {
          method: body ? 'POST' : 'GET',
          redirect: 'manual',
          signal: requestController.signal,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${credential}`,
            'User-Agent': 'ctr-installation-lifecycle',
            'X-GitHub-Api-Version': '2026-03-10',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
      // Even a transport which ignores abort cannot return a usable late response.
      void responsePromise.then(
        (response) => {
          if (requestController.signal.aborted) void response.body?.cancel().catch(() => {});
        },
        () => {},
      );
      const response = await bounded(responsePromise, requestController.signal);
      check();
      if (requestController.signal.aborted) return fail('timeout');
      if (allowMissing && response.status === 404) {
        void response.body?.cancel().catch(() => {});
        return null;
      }
      if (response.status !== (body ? 201 : 200)) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401) invalidateToken(transport, scope, credential);
        return fail('http', response.status);
      }
      if (!response.body) return fail('response');
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const part = await bounded(reader.read(), requestController.signal);
        check();
        if (requestController.signal.aborted) return fail('timeout');
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > maxResponseBytes) return fail('limit');
        chunks.push(part.value);
      }
      try {
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)),
        ) as unknown;
      } catch {
        return fail('response');
      }
    } catch (error) {
      if (error instanceof LifecycleCaptureError) throw error;
      check();
      if (requestController.signal.aborted) return fail('timeout');
      return fail('transport');
    } finally {
      clearTimeout(requestTimer);
      lifetime.signal.removeEventListener('abort', abort);
      requestController.abort();
      void reader?.cancel().catch(() => {});
    }
  }
  try {
    check();
    let appJwt: string;
    try {
      appJwt = await bounded(createAppJwt(binding.app, environment), lifetime.signal);
    } catch (error) {
      if (error instanceof LifecycleCaptureError) throw error;
      check();
      return fail('configuration');
    }
    check();
    const app = object(await request('/app', appJwt));
    if (numericId(app.id) !== binding.githubAppId) return fail('response');
    const path = `/app/installations/${binding.githubInstallationId}`;
    function installation(value: unknown) {
      const v = object(value);
      const account = object(v.account);
      if (
        numericId(v.id) !== binding.githubInstallationId ||
        numericId(v.app_id) !== binding.githubAppId ||
        numericId(account.id) !== binding.organizationGithubId ||
        !['all', 'selected'].includes(v.repository_selection as string)
      )
        return fail('response');
      return Object.freeze({
        updatedAt: timestamp(v.updated_at),
        suspendedAt: v.suspended_at === null ? null : timestamp(v.suspended_at),
        selection: v.repository_selection as 'all' | 'selected',
      });
    }
    const first = await request(path, appJwt, undefined, true);
    if (first === null) {
      evictInstallation(transport, scope);
      return Object.freeze({
        state: 'deleted',
        installationId: binding.githubInstallationId,
        appId: binding.githubAppId,
        accountId: binding.organizationGithubId,
        suspendedAt: null,
        repositories: Object.freeze([]),
      });
    }
    const initial = installation(first);
    if (initial.suspendedAt !== null) evictInstallation(transport, scope);
    let repositories: readonly LifecycleRepository[] = Object.freeze([]);
    if (initial.suspendedAt === null) {
      async function mint(): Promise<string> {
        const token = object(
          await request(`${path}/access_tokens`, appJwt, { permissions: { ...scope.permissions } }),
        );
        if (
          typeof token.token !== 'string' ||
          token.token.length < 1 ||
          token.token.length > 4096 ||
          [...token.token].some(
            (character) => character.charCodeAt(0) < 33 || character.charCodeAt(0) > 126,
          )
        )
          return fail('response');
        const expires = timestamp(token.expires_at);
        if (
          Date.parse(expires) <= Date.now() + maxTotalMs ||
          Date.parse(expires) > Date.now() + 65 * 60000
        )
          return fail('response');
        const permissions = object(token.permissions);
        if (
          permissions.metadata !== 'read' ||
          Object.entries(permissions).some(
            ([name, level]) => name !== 'metadata' || level !== 'read',
          )
        )
          return fail('response');
        storeToken(transport, scope, { value: token.token, expires: Date.parse(expires) });
        return token.token;
      }
      const credential = cachedToken(transport, scope, maxTotalMs) ?? (await mint());
      async function enumerate(): Promise<readonly LifecycleRepository[]> {
        const rows: LifecycleRepository[] = [];
        const seen = new Set<string>();
        const names = new Set<string>();
        let total: number | undefined;
        for (let page = 1; page <= 2; page++) {
          const value = object(
            await request(`/installation/repositories?per_page=100&page=${page}`, credential),
          );
          if (
            typeof value.total_count !== 'number' ||
            !Number.isInteger(value.total_count) ||
            value.total_count < 0 ||
            !Array.isArray(value.repositories)
          )
            return fail('response');
          if (value.total_count > maxRepositories) return fail('limit');
          if (total !== undefined && value.total_count !== total) return fail('changed');
          total = value.total_count;
          const expected = Math.min(100, Math.max(total - rows.length, 0));
          if (value.repositories.length !== expected) return fail('response');
          for (const item of value.repositories) {
            const repo = object(item);
            const owner = object(repo.owner);
            const id = numericId(repo.id);
            const ownerId = numericId(owner.id);
            if (
              ownerId !== binding.organizationGithubId ||
              typeof owner.login !== 'string' ||
              !segmentPattern.test(owner.login) ||
              ['.', '..'].includes(owner.login) ||
              typeof repo.name !== 'string' ||
              !segmentPattern.test(repo.name) ||
              ['.', '..'].includes(repo.name) ||
              repo.full_name !== `${owner.login}/${repo.name}` ||
              typeof repo.default_branch !== 'string' ||
              Buffer.byteLength(repo.default_branch) < 1 ||
              Buffer.byteLength(repo.default_branch) > 255 ||
              [...repo.default_branch].some(
                (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
              ) ||
              typeof repo.archived !== 'boolean' ||
              seen.has(id) ||
              names.has((repo.full_name as string).toLowerCase())
            )
              return fail('response');
            seen.add(id);
            names.add((repo.full_name as string).toLowerCase());
            rows.push(
              Object.freeze({
                id,
                ownerId,
                fullName: repo.full_name,
                defaultBranch: repo.default_branch,
                archived: repo.archived,
              }),
            );
          }
          if (rows.length === total)
            return Object.freeze(rows.sort((a, b) => Number(a.id) - Number(b.id)));
        }
        return fail('response');
      }
      repositories = await enumerate();
      if (JSON.stringify(repositories) !== JSON.stringify(await enumerate()))
        return fail('changed');
    }
    const last = await request(path, appJwt, undefined, true);
    if (last === null || JSON.stringify(initial) !== JSON.stringify(installation(last)))
      return fail('changed');
    check();
    return Object.freeze({
      state: initial.suspendedAt === null ? 'active' : 'suspended',
      installationId: binding.githubInstallationId,
      appId: binding.githubAppId,
      accountId: binding.organizationGithubId,
      suspendedAt: initial.suspendedAt,
      repositories,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    lifetime.abort();
  }
}

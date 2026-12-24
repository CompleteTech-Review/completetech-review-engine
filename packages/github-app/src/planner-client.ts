import { createAppJwt } from './app-auth.js';
import { cachedToken, invalidateToken, storeToken, type TokenScope } from './token-cache.js';

export interface PlannerBinding {
  readonly app: 'planner';
  readonly appId: number;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly owner: string;
  readonly repo: string;
}

export interface PlannerComment {
  readonly id: number;
  readonly issueNumber: number;
  readonly actorId: number;
  readonly actorLogin: string;
  readonly actorType: 'User' | 'Bot';
  readonly body: string;
  readonly appId: number | null;
  /** GitHub's second-resolution timestamp, when present and canonical. */
  readonly updatedAt?: string;
}

export interface PlannerIssue {
  readonly id: number;
  readonly number: number;
  readonly authorId: number;
  readonly title: string;
  readonly body: string;
}

export interface PlannerPermission {
  readonly permission: 'admin' | 'maintain' | 'write' | 'read' | 'none';
  readonly actorId: number;
  readonly checkedAt: string;
}

export type PlannerTransportReason =
  | 'configuration'
  | 'response'
  | 'http'
  | 'transport'
  | 'cancelled'
  | 'timeout'
  | 'closed'
  | 'busy'
  | 'uncertain'
  | 'rate_limited';

/** Fixed messages deliberately exclude GitHub response bodies and credentials. */
export class PlannerTransportError extends Error {
  constructor(
    public readonly reason: PlannerTransportReason,
    public readonly status?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(`Planner request failed: ${reason}${status === undefined ? '' : ` (${status})`}`);
    this.name = 'PlannerTransportError';
  }
}

interface Operation {
  signal: AbortSignal;
  responseBytes: number;
  writing: boolean;
}

const origin = 'https://api.github.com';
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const segment = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
const userLogin = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const botLogin = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\[bot\]$/;
const rejectedWriteStatuses = new Set([400, 401, 403, 404, 405, 406, 410, 413, 414, 415, 422, 429]);
const fail = (reason: PlannerTransportReason): never => {
  throw new PlannerTransportError(reason);
};
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('response');
  return v as Record<string, unknown>;
};
const text = (v: unknown, limit: number): string => {
  if (typeof v !== 'string' || Buffer.byteLength(v) > limit || v.includes('\u0000'))
    return fail('response');
  return v;
};

function retryAfter(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw || raw.length > 128) return undefined;
  const ms = /^\d{1,8}$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) && ms >= 0 && ms <= 24 * 60 * 60 * 1000 ? ms : undefined;
}

async function read(response: Response, operation: Operation): Promise<unknown> {
  if (!response.body) return fail('response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => void reader.cancel().catch(() => {});
  operation.signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (operation.signal.aborted) return fail('cancelled');
      const part = await reader.read();
      if (operation.signal.aborted) return fail('cancelled');
      if (part.done) break;
      size += part.value.length;
      operation.responseBytes += part.value.length;
      if (size > 2 * 1024 * 1024 || operation.responseBytes > 8 * 1024 * 1024)
        return fail('response');
      chunks.push(part.value);
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } catch (error) {
    if (error instanceof PlannerTransportError) throw error;
    return fail('response');
  } finally {
    operation.signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
}

/** Internal injectable transport; the public wrapper fixes environment and fetch. */
export function createPlannerCommentClientInternal(
  input: PlannerBinding,
  environment: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
) {
  const binding = { ...input };
  if (
    !environment ||
    typeof environment !== 'object' ||
    binding.app !== 'planner' ||
    !positive(binding.appId) ||
    !positive(binding.installationId) ||
    !positive(binding.repositoryId) ||
    typeof binding.owner !== 'string' ||
    typeof binding.repo !== 'string' ||
    !segment.test(binding.owner) ||
    !segment.test(binding.repo)
  )
    return fail('configuration');
  const env = {
    CTR_PLANNER_APP_CLIENT_ID: environment.CTR_PLANNER_APP_CLIENT_ID,
    CTR_PLANNER_APP_PRIVATE_KEY_PATH: environment.CTR_PLANNER_APP_PRIVATE_KEY_PATH,
  };
  const base = `/repos/${binding.owner}/${binding.repo}`;
  // Fixed least-privilege scope for the planner comment path, shared through the
  // process-wide installation cache only with identically scoped planner clients.
  const scope: TokenScope = {
    app: 'planner',
    clientId: env.CTR_PLANNER_APP_CLIENT_ID,
    keyPath: env.CTR_PLANNER_APP_PRIVATE_KEY_PATH,
    installationId: binding.installationId,
    // Minting verifies /app against this ID, so a cached token is only reused by a
    // binding that names the same verified App.
    appId: binding.appId,
    repositories: [binding.repositoryId],
    permissions: { issues: 'write', metadata: 'read' },
  };
  const lifetime = new AbortController();
  let active = 0;

  const check = (op: Operation) => {
    if (lifetime.signal.aborted) return fail('closed');
    if (op.signal.aborted) return fail('cancelled');
  };
  function ownedUrl(value: unknown, path: string): boolean {
    if (typeof value !== 'string') return false;
    try {
      const url = new URL(value);
      return (
        url.origin === origin &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        url.pathname.toLowerCase() === path.toLowerCase()
      );
    } catch {
      return false;
    }
  }

  async function exchange(
    path: string,
    credential: string,
    op: Operation,
    data?: object,
    commentWrite = false,
  ): Promise<{ value: unknown; headers: Headers }> {
    check(op);
    let dispatched = false;
    try {
      dispatched = true;
      const response = await transport(`${origin}${path}`, {
        method: data ? 'POST' : 'GET',
        redirect: 'error',
        cache: 'no-store',
        signal: op.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${credential}`,
          'User-Agent': 'ctr-planner-comments',
          'X-GitHub-Api-Version': '2026-03-10',
          ...(data ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      check(op);
      if (response.status !== (data ? 201 : 200)) {
        const wait = retryAfter(response.headers);
        await response.body?.cancel().catch(() => {});
        if (response.status === 401) invalidateToken(transport, scope, credential);
        // Unexpected success, redirect and server statuses cannot establish that a
        // POST had no effect. Only explicit request rejection permits rescheduling.
        const retryHeader = response.headers.get('retry-after');
        const resetHeader = response.headers.get('x-ratelimit-reset');
        const resetRequired = response.headers.get('x-ratelimit-remaining') === '0';
        const reset =
          resetRequired && resetHeader && /^\d{1,12}$/.test(resetHeader)
            ? Number(resetHeader) * 1000 - Date.now()
            : 0;
        const timingValid =
          (retryHeader === null || wait !== undefined) &&
          (!resetRequired ||
            (resetHeader !== null && /^\d{1,12}$/.test(resetHeader) && Number.isFinite(reset)));
        const delay = Math.max(60_000, wait ?? 0, reset);
        throw new PlannerTransportError(
          commentWrite && response.status === 429 && timingValid && delay <= 604_800_000
            ? 'rate_limited'
            : commentWrite && !rejectedWriteStatuses.has(response.status)
              ? 'uncertain'
              : 'http',
          response.status,
          commentWrite && response.status === 429 ? delay : wait,
        );
      }
      return { value: await read(response, op), headers: response.headers };
    } catch (error) {
      if (
        commentWrite &&
        dispatched &&
        !(
          error instanceof PlannerTransportError &&
          (error.reason === 'http' || error.reason === 'rate_limited')
        )
      )
        return fail('uncertain');
      check(op);
      if (error instanceof PlannerTransportError) throw error;
      return fail('transport');
    }
  }

  async function credential(op: Operation): Promise<string> {
    check(op);
    const cached = cachedToken(transport, scope);
    if (cached) return cached;
    let jwt: string;
    try {
      jwt = await createAppJwt('planner', env);
    } catch {
      return fail('configuration');
    }
    check(op);
    const app = object((await exchange('/app', jwt, op)).value);
    if (app.id !== binding.appId) return fail('response');
    const minted = object(
      (
        await exchange(`/app/installations/${binding.installationId}/access_tokens`, jwt, op, {
          repository_ids: [binding.repositoryId],
          permissions: { ...scope.permissions },
        })
      ).value,
    );
    const expires = typeof minted.expires_at === 'string' ? Date.parse(minted.expires_at) : NaN;
    const permissions = object(minted.permissions);
    if (
      typeof minted.token !== 'string' ||
      !/^[\x21-\x7e]{1,4096}$/.test(minted.token) ||
      !Number.isFinite(expires) ||
      typeof minted.expires_at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(minted.expires_at) ||
      new Date(expires).toISOString() !==
        (minted.expires_at.includes('.')
          ? minted.expires_at
          : minted.expires_at.replace('Z', '.000Z')) ||
      expires <= Date.now() + 60_000 ||
      expires > Date.now() + 65 * 60_000 ||
      permissions.issues !== 'write' ||
      Object.entries(permissions).some(
        ([name, level]) =>
          !['issues', 'metadata'].includes(name) ||
          level !== (name === 'issues' ? 'write' : 'read'),
      ) ||
      (minted.repositories !== undefined &&
        (!Array.isArray(minted.repositories) ||
          minted.repositories.length !== 1 ||
          object(minted.repositories[0]).id !== binding.repositoryId))
    )
      return fail('response');
    check(op);
    storeToken(transport, scope, { value: minted.token, expires });
    return minted.token;
  }

  async function authorized(op: Operation): Promise<string> {
    const value = await credential(op);
    const repo = object((await exchange(base, value, op)).value);
    if (
      repo.id !== binding.repositoryId ||
      typeof repo.full_name !== 'string' ||
      repo.full_name.toLowerCase() !== `${binding.owner}/${binding.repo}`.toLowerCase() ||
      repo.archived !== false ||
      repo.disabled === true
    )
      return fail('response');
    return value;
  }

  function parseComment(value: unknown, issueNumber?: number): PlannerComment {
    const v = object(value);
    const user = object(v.user);
    const url = typeof v.issue_url === 'string' ? v.issue_url : '';
    const prefix = `${origin}${base}/issues/`;
    const number = Number(url.slice(prefix.length));
    const app =
      v.performed_via_github_app === null || v.performed_via_github_app === undefined
        ? null
        : object(v.performed_via_github_app);
    if (
      !positive(v.id) ||
      !positive(user.id) ||
      (user.type !== 'User' && user.type !== 'Bot') ||
      typeof user.login !== 'string' ||
      !(user.type === 'User' ? userLogin : botLogin).test(user.login) ||
      !positive(number) ||
      !ownedUrl(v.issue_url, `${base}/issues/${number}`) ||
      (issueNumber !== undefined && number !== issueNumber) ||
      (app !== null && !positive(app.id))
    )
      return fail('response');
    const updatedAt =
      typeof v.updated_at === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(v.updated_at) &&
      Number.isFinite(Date.parse(v.updated_at)) &&
      new Date(v.updated_at).toISOString() === v.updated_at.replace('Z', '.000Z')
        ? v.updated_at
        : undefined;
    return {
      id: v.id,
      issueNumber: number,
      actorId: user.id,
      actorLogin: user.login,
      actorType: user.type,
      body: text(v.body, 256 * 1024),
      appId: app === null ? null : (app.id as number),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    };
  }

  async function operation<T>(
    run: (op: Operation) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (lifetime.signal.aborted) return fail('closed');
    if (signal?.aborted) return fail('cancelled');
    if (active >= 4) return fail('busy');
    active++;
    const controller = new AbortController();
    let expired = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    lifetime.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => {
      expired = true;
      controller.abort();
    }, 30_000);
    const op: Operation = { signal: controller.signal, responseBytes: 0, writing: false };
    // Once a comment request begins, cancellation is an uncertain remote outcome.
    const work = run(op);
    void work.then(
      () => active--,
      () => active--,
    );
    const aborted = new Promise<never>((_resolve, reject) => {
      const onAbort = () =>
        reject(
          new PlannerTransportError(
            op.writing
              ? 'uncertain'
              : lifetime.signal.aborted
                ? 'closed'
                : expired
                  ? 'timeout'
                  : 'cancelled',
          ),
        );
      controller.signal.addEventListener('abort', onAbort, { once: true });
      void work
        .finally(() => controller.signal.removeEventListener('abort', onAbort))
        .catch(() => {});
    });
    try {
      return await Promise.race([work, aborted]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      lifetime.signal.removeEventListener('abort', abort);
    }
  }

  return {
    getIssue(number: number, signal?: AbortSignal): Promise<PlannerIssue> {
      if (!positive(number)) return Promise.reject(new PlannerTransportError('configuration'));
      return operation(async (op) => {
        const v = object(
          (await exchange(`${base}/issues/${number}`, await authorized(op), op)).value,
        );
        const user = object(v.user);
        if (
          v.number !== number ||
          !positive(v.id) ||
          !positive(user.id) ||
          (v.pull_request !== null && v.pull_request !== undefined)
        )
          return fail('response');
        return {
          id: v.id,
          number,
          authorId: user.id,
          title: text(v.title, 4096),
          body: v.body === null ? '' : text(v.body, 256 * 1024),
        };
      }, signal);
    },
    getComment(id: number, signal?: AbortSignal): Promise<PlannerComment> {
      if (!positive(id)) return Promise.reject(new PlannerTransportError('configuration'));
      return operation(async (op) => {
        const result = parseComment(
          (await exchange(`${base}/issues/comments/${id}`, await authorized(op), op)).value,
        );
        if (result.id !== id) return fail('response');
        return result;
      }, signal);
    },
    getPermission(
      login: string,
      actorId: number,
      signal?: AbortSignal,
    ): Promise<PlannerPermission> {
      if (!userLogin.test(login) || !positive(actorId))
        return Promise.reject(new PlannerTransportError('configuration'));
      return operation(async (op) => {
        const credential = await authorized(op);
        let response: unknown;
        try {
          response = (await exchange(`${base}/collaborators/${login}/permission`, credential, op))
            .value;
        } catch (error) {
          if (
            error instanceof PlannerTransportError &&
            error.reason === 'http' &&
            error.status === 404
          )
            return { permission: 'none', actorId, checkedAt: new Date().toISOString() };
          throw error;
        }
        const v = object(response);
        const user = object(v.user);
        if (
          user.id !== actorId ||
          user.type !== 'User' ||
          typeof user.login !== 'string' ||
          user.login.toLowerCase() !== login.toLowerCase()
        )
          return fail('response');
        if (
          typeof v.permission !== 'string' ||
          !['admin', 'maintain', 'write', 'read', 'none'].includes(v.permission)
        )
          return fail('response');
        return {
          permission: v.permission as PlannerPermission['permission'],
          actorId,
          checkedAt: new Date().toISOString(),
        };
      }, signal);
    },
    listComments(number: number, signal?: AbortSignal): Promise<PlannerComment[]> {
      if (!positive(number)) return Promise.reject(new PlannerTransportError('configuration'));
      return operation(async (op) => {
        const credential = await authorized(op);
        const result: PlannerComment[] = [];
        const seen = new Set<number>();
        for (let page = 1; page <= 20; page++) {
          const response = await exchange(
            `${base}/issues/${number}/comments?per_page=100&page=${page}`,
            credential,
            op,
          );
          if (!Array.isArray(response.value) || response.value.length > 100)
            return fail('response');
          for (const item of response.value) {
            const comment = parseComment(item, number);
            if (seen.has(comment.id)) return fail('response');
            seen.add(comment.id);
            result.push(comment);
          }
          if (
            response.value.length < 100 &&
            !/rel\s*=\s*"?next\b/i.test(response.headers.get('link') ?? '')
          )
            return result;
        }
        return fail('response');
      }, signal);
    },
    createComment(number: number, body: string, signal?: AbortSignal): Promise<PlannerComment> {
      if (
        !positive(number) ||
        typeof body !== 'string' ||
        !body.trim() ||
        Buffer.byteLength(body) > 16 * 1024 ||
        body.includes('\u0000') ||
        Buffer.byteLength(JSON.stringify({ body })) > 16 * 1024
      )
        return Promise.reject(new PlannerTransportError('configuration'));
      return operation(async (op) => {
        const credential = await authorized(op);
        check(op);
        op.writing = true;
        try {
          const result = parseComment(
            (await exchange(`${base}/issues/${number}/comments`, credential, op, { body }, true))
              .value,
            number,
          );
          if (result.appId !== binding.appId || result.actorType !== 'Bot' || result.body !== body)
            return fail('uncertain');
          return result;
        } catch (error) {
          if (
            error instanceof PlannerTransportError &&
            (error.reason === 'http' || error.reason === 'rate_limited')
          )
            throw error;
          return fail('uncertain');
        }
      }, signal);
    },
    close(): void {
      lifetime.abort();
    },
  };
}

export type PlannerCommentClient = ReturnType<typeof createPlannerCommentClientInternal>;

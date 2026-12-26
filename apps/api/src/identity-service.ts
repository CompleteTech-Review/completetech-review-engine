import type {
  DashboardSessionResponse,
  DashboardSnapshotResponse,
  DashboardReviewsResponse,
} from '@ctr/core';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  AuthorizationAuditStore,
  IdentityMembership,
  IdentityPermissionScope,
  IdentitySessionRecord,
  IdentitySessionStore,
} from '@ctr/db';
import { PermissionSnapshotSchema, permissionSnapshotRepositories } from '@ctr/core';
import type { AuthorizationOptions, VerifiedPrincipal } from './authorization.js';
import type { IdentityCipher } from './identity-crypto.js';
import type { createGitHubUserClient } from './github-user-client.js';

type GitHubUserClient = ReturnType<typeof createGitHubUserClient>;
export interface IdentityServiceOptions {
  readonly publicOrigin: string;
  readonly clientId: string;
  readonly appNamespace: 'review' | 'planner';
  readonly githubAppId: string;
  readonly cipher: IdentityCipher;
  readonly client: GitHubUserClient;
  readonly store: IdentitySessionStore;
  readonly audit: AuthorizationAuditStore & { close(): Promise<void> };
}
interface SessionCookie {
  readonly tenantId: string;
  readonly sessionId: string;
  readonly githubUserId: string;
  readonly secret: string;
  readonly csrf: string;
  readonly expiresAt: number;
}
type BegunRefresh = Awaited<
  ReturnType<NonNullable<IdentitySessionStore['beginPermissionRefresh']>>
>;
interface RequestIdentity {
  readonly cookie: SessionCookie;
  readonly session: IdentitySessionRecord;
  readonly user: { readonly id: string; readonly login: string };
  readonly membership: IdentityMembership | null;
  readonly refresh?: { readonly sessionHash: string; readonly begun: BegunRefresh };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const STATE_MS = 5 * 60_000;
const SNAPSHOT_MS = 5 * 60_000;
const OPERATION_MS = 8000;
const SESSION_MS = 8 * 60 * 60_000;
const READ_ROLES = new Set([
  'platform_operator',
  'org_owner_admin',
  'repo_admin',
  'contributor_reviewer',
  'read_only_observer',
  'owner',
  'admin',
  'member',
]);
const VALIDATION_ROLES = new Set(['org_owner_admin', 'owner', 'admin']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const nonce = () => randomBytes(32).toString('base64url');
const equal = (left: string, right: string) =>
  left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));

function cookieValue(request: FastifyRequest, name: string): string | null {
  const header = request.headers.cookie;
  if (typeof header !== 'string' || Buffer.byteLength(header) > 16_384) return null;
  const values = header.split(';').flatMap((part) => {
    const index = part.indexOf('=');
    return index >= 0 && part.slice(0, index).trim() === name ? [part.slice(index + 1).trim()] : [];
  });
  return values.length === 1 ? (values[0] ?? null) : null;
}

function params(request: FastifyRequest): { tenantId?: string; repositoryId?: string } {
  return request.params && typeof request.params === 'object'
    ? (request.params as { tenantId?: string; repositoryId?: string })
    : {};
}

/** A real user-token/session resolver; its read grants cannot execute review commands. */
export function createIdentityService(options: IdentityServiceOptions) {
  let origin: URL;
  try {
    origin = new URL(options.publicOrigin);
  } catch {
    throw new Error('Invalid identity configuration');
  }
  if (
    origin.protocol !== 'https:' ||
    origin.origin !== options.publicOrigin ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !['review', 'planner'].includes(options.appNamespace) ||
    !/^[1-9][0-9]{0,18}$/.test(options.githubAppId) ||
    typeof options.clientId !== 'string' ||
    !/^[A-Za-z0-9_.-]{1,128}$/.test(options.clientId)
  )
    throw new Error('Invalid identity configuration');
  const publicOrigin = origin.origin;
  const appContext = `${publicOrigin}|${options.clientId}|${options.appNamespace}|${options.githubAppId}`;
  const sessionName = `__Host-ctr_${options.appNamespace}_session`;
  const stateName = `__Host-ctr_${options.appNamespace}_oauth`;
  const contexts = new WeakMap<FastifyRequest, RequestIdentity>();
  const updates = new WeakMap<FastifyRequest, string[]>();
  const pendingInvalidations = new WeakMap<FastifyRequest, string>();
  const denialPrefix = (cookie: SessionCookie) =>
    `__Host-ctr_${options.appNamespace}_unavailable_${hash(`unavailable|${cookie.secret}`)}_`;
  const denials = (request: FastifyRequest, cookie: SessionCookie) => {
    const prefix = denialPrefix(cookie);
    return (request.headers.cookie ?? '')
      .split(';')
      .map((part) => part.split('=')[0]!.trim())
      .filter((name) => name.startsWith(prefix) && NONCE.test(name.slice(prefix.length)));
  };
  const active = new Set<AbortController>();
  const resolvers = new Set<AbortController>();
  const pending = new Set<Promise<unknown>>();
  const starts = new Map<string, { count: number; until: number }>();
  let closed = false;
  let registered = false;
  let closing: Promise<void> | undefined;

  const setCookie = (request: FastifyRequest, name: string, value: string, remainingMs: number) => {
    const age = Math.max(0, Math.floor(remainingMs / 1000));
    const item = `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
    updates.set(request, [...(updates.get(request) ?? []), item]);
  };
  const clearSession = (request: FastifyRequest) => setCookie(request, sessionName, '', 0);
  const encodeSession = (value: SessionCookie) =>
    `${value.tenantId}.${options.cipher.seal('session_cookie', `${appContext}|${value.tenantId}`, JSON.stringify(value))}`;
  const decodeSession = (request: FastifyRequest): SessionCookie | null => {
    try {
      const value = cookieValue(request, sessionName);
      if (!value || value.length > 4096) return null;
      const tenantId = value.slice(0, 36);
      if (!UUID.test(tenantId) || value[36] !== '.') return null;
      const decoded: unknown = JSON.parse(
        options.cipher.open('session_cookie', `${appContext}|${tenantId}`, value.slice(37)),
      );
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null;
      const item = decoded as Record<string, unknown>;
      if (
        Object.keys(item).sort().join(',') !==
          'csrf,expiresAt,githubUserId,secret,sessionId,tenantId' ||
        item.tenantId !== tenantId ||
        typeof item.sessionId !== 'string' ||
        !UUID.test(item.sessionId) ||
        typeof item.githubUserId !== 'string' ||
        !/^[1-9][0-9]{0,18}$/.test(item.githubUserId) ||
        typeof item.secret !== 'string' ||
        !NONCE.test(item.secret) ||
        typeof item.csrf !== 'string' ||
        !NONCE.test(item.csrf) ||
        typeof item.expiresAt !== 'number' ||
        !Number.isSafeInteger(item.expiresAt) ||
        item.expiresAt <= Date.now() ||
        item.expiresAt > Date.now() + SESSION_MS
      )
        return null;
      return item as unknown as SessionCookie;
    } catch {
      return null;
    }
  };
  const csrfAllowed = (
    request: FastifyRequest,
    cookie: SessionCookie,
    session: IdentitySessionRecord,
  ) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
    const csrf = request.headers['x-ctr-csrf'];
    return (
      request.headers.origin === publicOrigin &&
      typeof csrf === 'string' &&
      NONCE.test(csrf) &&
      equal(csrf, cookie.csrf) &&
      equal(hash(csrf), session.csrfHash)
    );
  };

  const requireActive = (signal: AbortSignal) => {
    if (closed || signal.aborted) throw new Error('Identity unavailable');
  };

  const scopeFor = (cookie: SessionCookie): IdentityPermissionScope => ({
    tenantId: cookie.tenantId,
    sessionHash: hash(cookie.secret),
    githubUserId: cookie.githubUserId,
  });
  const unavailable = () => ({ state: 'unavailable' as const, repositories: [] as [] });

  async function snapshot(request: FastifyRequest, cookie: SessionCookie, signal: AbortSignal) {
    if (!options.store.permissionSnapshot) return unavailable();
    const stored = await options.store.permissionSnapshot(scopeFor(cookie), signal);
    requireActive(signal);
    const now = Date.now();
    if (!stored || stored.expiresAtMs - stored.observedAtMs > SNAPSHOT_MS) return unavailable();
    const refreshed = contexts.get(request)?.refresh?.begun;
    if (refreshed ? refreshed.refreshId !== stored.refreshId : denials(request, cookie).length > 0)
      return unavailable();
    const scope = {
      tenantId: cookie.tenantId,
      sessionId: cookie.sessionId,
      githubUserId: cookie.githubUserId,
      appNamespace: options.appNamespace,
      githubAppId: options.githubAppId,
    };
    const parsed = PermissionSnapshotSchema.safeParse({
      state: 'ready',
      scope,
      observedAtMs: stored.observedAtMs,
      expiresAtMs: stored.expiresAtMs,
      repositories: stored.repositories.map(({ repositoryId, installationId }) => ({
        repositoryId,
        installationId,
      })),
    });
    if (!parsed.success || now < stored.observedAtMs || now >= stored.expiresAtMs)
      return unavailable();
    const allowed = permissionSnapshotRepositories(parsed.data, scope, now);
    const ids = new Set(
      allowed.map(({ repositoryId, installationId }) => `${repositoryId}|${installationId}`),
    );
    return {
      state: 'ready' as const,
      observedAtMs: stored.observedAtMs,
      expiresAtMs: stored.expiresAtMs,
      repositories: stored.repositories.filter(({ repositoryId, installationId }) =>
        ids.has(`${repositoryId}|${installationId}`),
      ),
    };
  }

  async function refreshPermissions(
    cookie: SessionCookie,
    token: string,
    signal: AbortSignal,
    started?: { readonly sessionHash: string; readonly begun: BegunRefresh },
  ) {
    const { beginPermissionRefresh, completePermissionRefresh } = options.store;
    if (!beginPermissionRefresh) return false;
    const scope = scopeFor(cookie);
    // Beginning a refresh invalidates any earlier observation before contacting GitHub.
    const begun = started
      ? started.sessionHash === scope.sessionHash
        ? started.begun
        : null
      : await beginPermissionRefresh.call(options.store, scope, signal);
    requireActive(signal);
    if (!begun || !completePermissionRefresh || !options.client.accessibleRepositories)
      return false;
    const installations = [...new Set(begun.repositories.map((item) => item.githubInstallationId))];
    const remote = await options.client.accessibleRepositories(
      token,
      options.githubAppId,
      installations,
      signal,
    );
    requireActive(signal);
    const visible = begun.repositories.filter((candidate) =>
      remote.some(
        (item) =>
          item.githubInstallationId === candidate.githubInstallationId &&
          item.githubRepoId === candidate.githubRepoId &&
          item.fullName.toLowerCase() === candidate.fullName.toLowerCase(),
      ),
    );
    return completePermissionRefresh.call(
      options.store,
      { ...scope, refreshId: begun.refreshId, repositories: visible },
      signal,
    );
  }

  // The optional lookup must not consume the time left to issue the session cookie.
  // Keep stalled providers bounded and tracked for shutdown, even after login returns.
  let loginRefreshes = 0;
  async function refreshAtLogin(
    cookie: SessionCookie,
    token: string,
    parent: AbortSignal,
    deadline: number,
  ) {
    const remaining = deadline - performance.now();
    if (remaining <= 0 || loginRefreshes >= 16) return;
    const timer = new AbortController();
    const signal = AbortSignal.any([parent, timer.signal]);
    const timeout = setTimeout(() => timer.abort(), remaining);
    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    loginRefreshes++;
    const work = refreshPermissions(cookie, token, signal)
      .catch(() => false)
      .finally(() => {
        loginRefreshes--;
        pending.delete(work);
      });
    pending.add(work);
    try {
      await Promise.race([work, stopped]);
    } finally {
      clearTimeout(timeout);
      timer.abort();
    }
  }

  const resolveIdentity: NonNullable<AuthorizationOptions['resolve']> = async (request, signal) => {
    if (closed || signal.aborted) throw new Error('Identity unavailable');
    const cookie = decodeSession(request);
    if (!cookie) return null;
    const sessionHash = hash(cookie.secret);
    const session = await options.store.session(cookie.tenantId, sessionHash, signal);
    requireActive(signal);
    if (
      !session ||
      session.id !== cookie.sessionId ||
      session.githubUserId !== cookie.githubUserId ||
      session.absoluteExpiresAt !== cookie.expiresAt ||
      !equal(session.csrfHash, hash(cookie.csrf))
    ) {
      // A late response carrying an already-rotated cookie must not erase a newer cookie.
      return null;
    }
    // Invalidate before the provider lookup. The generation is reused by the
    // handler so an older request cannot supersede a newer refresh.
    let refresh: RequestIdentity['refresh'];
    if (
      request.method === 'POST' &&
      request.routeOptions?.url === '/tenants/:tenantId/auth/repositories/refresh' &&
      params(request).tenantId === cookie.tenantId &&
      csrfAllowed(request, cookie, session)
    ) {
      // A failed write may leave any concurrent generation in storage.
      // Retire only markers that arrived with this request. An earlier
      // successful response cannot erase a later failure marker.
      for (const name of denials(request, cookie)) setCookie(request, name, '', 0);
      pendingInvalidations.set(request, denialPrefix(cookie) + nonce());
      const begun = options.store.beginPermissionRefresh
        ? await options.store.beginPermissionRefresh(scopeFor(cookie), signal)
        : null;
      if (begun) pendingInvalidations.delete(request);
      requireActive(signal);
      refresh = { sessionHash, begun };
    }
    const token = options.cipher.open(
      'oauth_token',
      `${appContext}|${cookie.tenantId}|${session.id}|${session.githubUserId}`,
      session.encryptedToken,
    );
    const user = await options.client.user(token, signal);
    requireActive(signal);
    if (!user || user.id !== session.githubUserId) {
      // Revoke only the credential this request presented. A newer login may
      // have replaced its browser cookie while the provider call was in flight.
      await options.store.revokeSession(cookie.tenantId, sessionHash, signal);
      return null;
    }
    const route = params(request);
    const repositoryId =
      route.tenantId === cookie.tenantId &&
      typeof route.repositoryId === 'string' &&
      UUID.test(route.repositoryId)
        ? route.repositoryId
        : undefined;
    const membership = await options.store.member(
      {
        tenantId: cookie.tenantId,
        githubUserId: user.id,
        ...(repositoryId ? { repositoryId } : {}),
      },
      signal,
    );
    requireActive(signal);
    if (!membership || membership.memberId !== session.memberId) {
      await options.store.revokeSession(cookie.tenantId, sessionHash, signal);
      return {
        tenantId: cookie.tenantId,
        actor: { type: 'user', id: `github:${user.id}` },
        actions: [],
      };
    }
    const canChangeState = csrfAllowed(request, cookie, session);
    const nextCookie =
      membership.fingerprint === session.privilegeFingerprint
        ? cookie
        : { ...cookie, secret: nonce(), csrf: nonce() };
    if (
      !(await options.store.refreshSession(
        {
          tenantId: cookie.tenantId,
          sessionHash,
          newSessionHash: hash(nextCookie.secret),
          newCsrfHash: hash(nextCookie.csrf),
          expectedPrivilegeFingerprint: session.privilegeFingerprint,
          privilegeFingerprint: membership.fingerprint,
        },
        signal,
      ))
    )
      return null;
    requireActive(signal);
    if (nextCookie !== cookie)
      setCookie(request, sessionName, encodeSession(nextCookie), nextCookie.expiresAt - Date.now());
    let canRead = false;
    if (membership.repository && membership.roleKeys.some((role) => READ_ROLES.has(role))) {
      const remote = await options.client.repository(token, membership.repository.fullName, signal);
      requireActive(signal);
      canRead =
        !!remote &&
        remote.canRead &&
        remote.id === membership.repository.githubRepoId &&
        remote.fullName.toLowerCase() === membership.repository.fullName.toLowerCase();
    }
    if (canRead && membership.repository) {
      const current = await snapshot(request, nextCookie, signal);
      canRead =
        current.state === 'ready' &&
        current.repositories.some(
          (item) =>
            item.repositoryId === membership.repository!.id &&
            item.installationId === membership.repository!.installationId &&
            item.githubRepoId === membership.repository!.githubRepoId &&
            item.fullName.toLowerCase() === membership.repository!.fullName.toLowerCase(),
        );
    }
    if (signal.aborted) throw new Error('Identity unavailable');
    contexts.set(request, {
      cookie: nextCookie,
      session: {
        ...session,
        sessionHash: hash(nextCookie.secret),
        csrfHash: hash(nextCookie.csrf),
        privilegeFingerprint: membership.fingerprint,
      },
      user,
      membership,
      ...(refresh ? { refresh } : {}),
    });
    const principal: VerifiedPrincipal = {
      tenantId: cookie.tenantId,
      actor: { type: 'user', id: `github:${user.id}` },
      actions: canChangeState
        ? [
            'session',
            ...(canRead ? ['review_read' as const] : []),
            ...(membership.roleKeys.some((role) => VALIDATION_ROLES.has(role))
              ? ['workflow_validate' as const]
              : []),
          ]
        : [],
    };
    return principal;
  };

  const resolve: NonNullable<AuthorizationOptions['resolve']> = async (request, signal) => {
    if (closed || signal.aborted || resolvers.size >= 64) throw new Error('Identity unavailable');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    resolvers.add(controller);
    const work = resolveIdentity(request, controller.signal);
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
      resolvers.delete(controller);
      signal.removeEventListener('abort', abort);
      controller.abort();
    }
  };

  async function operation<T>(
    request: FastifyRequest,
    reply: FastifyReply,
    body: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (closed || active.size >= 16) throw new Error('Identity unavailable');
    const controller = new AbortController();
    active.add(controller);
    const abort = () => controller.abort();
    const timer = setTimeout(abort, OPERATION_MS);
    request.raw.once('aborted', abort);
    reply.raw.once('close', abort);
    let rejectAbort: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = () => reject(new Error('Identity unavailable'));
      controller.signal.addEventListener('abort', rejectAbort, { once: true });
    });
    // A timed-out uncooperative operation retains its admission slot until it settles.
    const work = Promise.resolve()
      .then(() => {
        requireActive(controller.signal);
        return body(controller.signal);
      })
      .finally(() => active.delete(controller));
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => pending.delete(work),
    );
    try {
      const result = await Promise.race([work, aborted]);
      if (controller.signal.aborted || request.raw.aborted || reply.raw.destroyed)
        throw new Error('Identity unavailable');
      return result;
    } finally {
      clearTimeout(timer);
      request.raw.removeListener('aborted', abort);
      reply.raw.removeListener('close', abort);
      controller.signal.removeEventListener('abort', rejectAbort);
      controller.abort();
    }
  }

  function register(app: FastifyInstance): void {
    if (registered || closed) throw new Error('Identity unavailable');
    registered = true;
    app.addHook('onSend', async (request, reply, payload) => {
      const blocked = pendingInvalidations.get(request);
      if (blocked) setCookie(request, blocked, '1', SNAPSHOT_MS);
      const cookies = updates.get(request);
      if (cookies?.length) {
        const previous = reply.getHeader('set-cookie');
        reply.header('set-cookie', [
          ...(Array.isArray(previous) ? previous : typeof previous === 'string' ? [previous] : []),
          ...cookies,
        ]);
      }
      if (
        request.routeOptions.url?.includes('/auth/') ||
        request.routeOptions.url?.endsWith('/reviews')
      ) {
        reply.header('cache-control', 'no-store');
        reply.header('referrer-policy', 'no-referrer');
        reply.header('x-content-type-options', 'nosniff');
      }
      return payload;
    });
    app.addHook('onResponse', async (request) => {
      contexts.delete(request);
      updates.delete(request);
    });
    const publicOptions = {
      logLevel: 'silent' as const,
      bodyLimit: 1024,
      config: { authorization: { kind: 'public' as const } },
    };
    const target = (request: FastifyRequest) => ({
      tenantId: params(request).tenantId ?? '',
      scope: 'tenant' as const,
    });
    app.post('/tenants/:tenantId/auth/login', publicOptions, async (request, reply) => {
      try {
        if (request.headers.origin !== publicOrigin)
          return reply.code(403).send({ error: 'identity_denied' });
        const tenantId = params(request).tenantId;
        if (typeof tenantId !== 'string' || !UUID.test(tenantId))
          return reply.code(400).send({ error: 'invalid_identity_request' });
        const query = request.query as Record<string, unknown>;
        const destination = query.destination;
        if (
          destination !== undefined &&
          (destination !== 'dashboard' ||
            !/^text\/plain(?:\s*;\s*charset\s*=\s*utf-8)?\s*$/i.test(
              request.headers['content-type'] ?? '',
            ) ||
            (request.body !== undefined && request.body !== ''))
        )
          return reply.code(400).send({ error: 'invalid_identity_request' });
        const now = Date.now();
        const current = starts.get(request.ip);
        if (current && current.until > now && current.count >= 20)
          return reply.code(429).send({ error: 'identity_rate_limited' });
        if (!current || current.until <= now) {
          if (starts.size >= 2000) starts.delete(starts.keys().next().value ?? '');
          starts.set(request.ip, { count: 1, until: now + 60_000 });
        } else current.count++;
        const result = await operation(request, reply, async (signal) => {
          const state = nonce();
          const verifier = nonce();
          const expiresAt = Date.now() + STATE_MS;
          if (
            !(await options.store.putState(
              {
                tenantId,
                stateHash: hash(state),
                encryptedVerifier: options.cipher.seal(
                  'oauth_state',
                  `${appContext}|${tenantId}|${hash(state)}`,
                  verifier,
                ),
                expiresAt,
              },
              signal,
            ))
          )
            return { status: 429 as const, error: 'identity_rate_limited' };
          requireActive(signal);
          const browser = `${tenantId}.${options.cipher.seal('state_cookie', appContext, JSON.stringify({ tenantId, state, expiresAt, ...(destination === 'dashboard' ? { destination } : {}) }))}`;
          setCookie(request, stateName, browser, STATE_MS);
          return {
            status: 302 as const,
            location: options.client.authorizeUrl({
              state,
              codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
            }),
          };
        });
        return 'location' in result
          ? reply.redirect(result.location)
          : reply.code(result.status).send({ error: result.error });
      } catch {
        return reply.code(503).send({ error: 'identity_unavailable' });
      }
    });
    app.get('/auth/github/callback', publicOptions, async (request, reply) => {
      setCookie(request, stateName, '', 0);
      try {
        const refreshDeadline = performance.now() + OPERATION_MS - 1000;
        const result = await operation(request, reply, async (signal) => {
          const rawCookie = cookieValue(request, stateName);
          const query = request.query as Record<string, unknown>;
          if (
            !rawCookie ||
            rawCookie.length > 4096 ||
            typeof query.state !== 'string' ||
            !NONCE.test(query.state) ||
            typeof query.code !== 'string' ||
            !/^[A-Za-z0-9._~-]{1,512}$/.test(query.code)
          )
            return { status: 400 as const, error: 'invalid_identity_request' };
          const tenantId = rawCookie.slice(0, 36);
          if (!UUID.test(tenantId) || rawCookie[36] !== '.')
            return { status: 400 as const, error: 'invalid_identity_request' };
          const browser: unknown = JSON.parse(
            options.cipher.open('state_cookie', appContext, rawCookie.slice(37)),
          );
          if (!browser || typeof browser !== 'object' || Array.isArray(browser))
            return { status: 400 as const, error: 'invalid_identity_request' };
          const state = browser as Record<string, unknown>;
          if (
            !['expiresAt,state,tenantId', 'destination,expiresAt,state,tenantId'].includes(
              Object.keys(state).sort().join(','),
            ) ||
            (state.destination !== undefined && state.destination !== 'dashboard') ||
            state.tenantId !== tenantId ||
            typeof state.state !== 'string' ||
            !NONCE.test(state.state) ||
            !equal(state.state, query.state) ||
            typeof state.expiresAt !== 'number' ||
            !Number.isSafeInteger(state.expiresAt) ||
            state.expiresAt <= Date.now() ||
            state.expiresAt > Date.now() + STATE_MS
          )
            return { status: 400 as const, error: 'invalid_identity_request' };
          const consumed = await options.store.consumeState(tenantId, hash(state.state), signal);
          requireActive(signal);
          if (!consumed || consumed.expiresAt !== state.expiresAt)
            return { status: 400 as const, error: 'invalid_identity_request' };
          const verifier = options.cipher.open(
            'oauth_state',
            `${appContext}|${tenantId}|${hash(state.state)}`,
            consumed.encryptedVerifier,
          );
          const token = await options.client.exchange({
            code: query.code,
            codeVerifier: verifier,
            signal,
          });
          requireActive(signal);
          const user = await options.client.user(token.accessToken, signal);
          requireActive(signal);
          const member = user
            ? await options.store.member({ tenantId, githubUserId: user.id }, signal)
            : null;
          requireActive(signal);
          if (!user || !member) {
            await options.audit.writeSecurity(
              {
                id: randomUUID(),
                actor: user
                  ? { status: 'verified', type: 'user', id: `github:${user.id}` }
                  : { status: 'unresolved' },
                action: 'session',
                scope: 'tenant',
                reason: user ? 'tenant_unresolved' : 'unauthenticated',
              },
              signal,
            );
            return { status: 403 as const, error: 'identity_denied' };
          }
          const id = randomUUID();
          const secret = nonce();
          const csrf = nonce();
          const absoluteExpiresAt = Date.now() + Math.min(SESSION_MS, token.expiresIn * 1000);
          const previous = decodeSession(request);
          if (previous)
            await options.store.revokeSession(previous.tenantId, hash(previous.secret), signal);
          requireActive(signal);
          await options.audit.writeTenant(
            {
              id: randomUUID(),
              tenantId,
              actor: { type: 'user', id: `github:${user.id}` },
              action: 'session',
              scope: 'tenant',
              outcome: 'allow',
              reason: 'permitted',
            },
            signal,
          );
          requireActive(signal);
          if (
            !(await options.store.createSession(
              {
                id,
                tenantId,
                sessionHash: hash(secret),
                csrfHash: hash(csrf),
                memberId: member.memberId,
                githubUserId: user.id,
                login: user.login,
                encryptedToken: options.cipher.seal(
                  'oauth_token',
                  `${appContext}|${tenantId}|${id}|${user.id}`,
                  token.accessToken,
                ),
                privilegeFingerprint: member.fingerprint,
                tokenExpiresAt: absoluteExpiresAt,
                absoluteExpiresAt,
              },
              signal,
            ))
          )
            throw new Error('Identity unavailable');
          requireActive(signal);
          const sessionCookie: SessionCookie = {
            tenantId,
            sessionId: id,
            githubUserId: user.id,
            secret,
            csrf,
            expiresAt: absoluteExpiresAt,
          };
          await refreshAtLogin(sessionCookie, token.accessToken, signal, refreshDeadline);
          requireActive(signal);
          setCookie(
            request,
            sessionName,
            encodeSession(sessionCookie),
            absoluteExpiresAt - Date.now(),
          );
          return {
            status: 302 as const,
            location:
              state.destination === 'dashboard'
                ? `/dashboard/${tenantId}`
                : `/tenants/${tenantId}/auth/session`,
          };
        });
        return 'location' in result
          ? reply.redirect(result.location)
          : reply.code(result.status).send({ error: result.error });
      } catch {
        return reply.code(503).send({ error: 'identity_unavailable' });
      }
    });
    app.get(
      '/tenants/:tenantId/auth/session',
      {
        logLevel: 'silent',
        config: { authorization: { kind: 'protected', action: 'session', target } },
      },
      async (request, reply) => {
        const context = contexts.get(request);
        if (!context) return reply.code(503).send({ error: 'identity_unavailable' });
        return {
          tenantId: context.cookie.tenantId,
          user: context.user,
          csrf: context.cookie.csrf,
        } satisfies DashboardSessionResponse;
      },
    );
    const publicSnapshot = (
      value: Awaited<ReturnType<typeof snapshot>>,
    ): DashboardSnapshotResponse =>
      value.state === 'ready'
        ? {
            ...value,
            servedAtMs: Date.now(),
            repositories: value.repositories.map(({ repositoryId, fullName }) => ({
              repositoryId,
              fullName,
            })),
          }
        : value;
    app.get(
      '/tenants/:tenantId/auth/repositories',
      {
        logLevel: 'silent',
        config: { authorization: { kind: 'protected', action: 'session', target } },
      },
      async (request, reply) => {
        const context = contexts.get(request);
        if (!context) return reply.code(503).send({ error: 'identity_unavailable' });
        try {
          return publicSnapshot(
            await operation(request, reply, (signal) => snapshot(request, context.cookie, signal)),
          );
        } catch {
          return unavailable();
        }
      },
    );
    app.post(
      '/tenants/:tenantId/auth/repositories/refresh',
      {
        logLevel: 'silent',
        bodyLimit: 1024,
        config: { authorization: { kind: 'protected', action: 'session', target } },
      },
      async (request, reply) => {
        const context = contexts.get(request);
        if (!context) return reply.code(503).send({ error: 'identity_unavailable' });
        try {
          return await operation(request, reply, async (signal) => {
            const token = options.cipher.open(
              'oauth_token',
              `${appContext}|${context.cookie.tenantId}|${context.session.id}|${context.user.id}`,
              context.session.encryptedToken,
            );
            if (!(await refreshPermissions(context.cookie, token, signal, context.refresh)))
              return unavailable();
            requireActive(signal);
            return publicSnapshot(await snapshot(request, context.cookie, signal));
          });
        } catch {
          return unavailable();
        }
      },
    );
    app.post(
      '/tenants/:tenantId/auth/logout',
      {
        logLevel: 'silent',
        bodyLimit: 1024,
        config: { authorization: { kind: 'protected', action: 'session', target } },
      },
      async (request, reply) => {
        const context = contexts.get(request);
        if (!context) return reply.code(503).send({ error: 'identity_unavailable' });
        try {
          await operation(request, reply, (signal) =>
            options.store.revokeSession(
              context.cookie.tenantId,
              context.session.sessionHash,
              signal,
            ),
          );
          clearSession(request);
          return reply.code(204).send();
        } catch {
          return reply.code(503).send({ error: 'identity_unavailable' });
        }
      },
    );
    app.get(
      '/tenants/:tenantId/repositories/:repositoryId/reviews',
      {
        logLevel: 'silent',
        config: {
          authorization: {
            kind: 'protected',
            action: 'review_read',
            target: (request) => ({
              tenantId: params(request).tenantId ?? '',
              scope: 'repository',
            }),
          },
        },
      },
      async (request, reply) => {
        const context = contexts.get(request);
        const repository = context?.membership?.repository;
        if (!context || !repository) return reply.code(503).send({ error: 'identity_unavailable' });
        try {
          const result = await operation(request, reply, async (signal) => {
            const result = await options.store.reviews(
              {
                tenantId: context.cookie.tenantId,
                sessionHash: context.session.sessionHash,
                githubUserId: context.user.id,
                repositoryId: repository.id,
                githubRepoId: repository.githubRepoId,
                fullName: repository.fullName,
              },
              signal,
            );
            requireActive(signal);
            if (!result.allowed)
              await options.audit.writeTenant(
                {
                  id: randomUUID(),
                  tenantId: context.cookie.tenantId,
                  actor: { type: 'user', id: `github:${context.user.id}` },
                  action: 'review_read',
                  scope: 'repository',
                  outcome: 'deny',
                  reason: 'access_denied',
                },
                signal,
              );
            requireActive(signal);
            return result;
          });
          if (!result.allowed) return reply.code(403).send({ error: 'access_denied' });
          return { reviews: result.reviews } satisfies DashboardReviewsResponse;
        } catch {
          return reply.code(503).send({ error: 'identity_unavailable' });
        }
      },
    );
    app.addHook('onClose', close);
  }

  function close(): Promise<void> {
    if (closing) return closing;
    closed = true;
    closing = Promise.resolve().then(async () => {
      for (const controller of [...active, ...resolvers]) controller.abort();
      starts.clear();
      const results = await Promise.allSettled([
        ...pending,
        Promise.resolve().then(() => options.store.close()),
        Promise.resolve().then(() => options.audit.close()),
      ]);
      if (
        results.some((result, index) => index >= results.length - 2 && result.status === 'rejected')
      )
        throw new Error('Identity unavailable');
    });
    return closing;
  }
  return {
    authorization: { audit: options.audit, resolve } satisfies AuthorizationOptions,
    register,
    close,
  };
}

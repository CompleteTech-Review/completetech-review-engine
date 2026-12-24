/** Fixed-origin GitHub App user authentication; never accepts provider URLs from a request. */
export class GitHubUserClientError extends Error {
  constructor(
    readonly reason: 'invalid_input' | 'unauthenticated' | 'access_denied' | 'unavailable',
  ) {
    super(`GitHub user authentication ${reason}`);
    this.name = 'GitHubUserClientError';
  }
}

export interface GitHubUserClientOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  /** Trusted transport injection for owned protocol tests, never a runtime endpoint setting. */
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

export interface GitHubUserClient {
  authorizeUrl(input: { state: string; codeChallenge: string }): string;
  exchange(input: {
    code: string;
    codeVerifier: string;
    signal?: AbortSignal;
  }): Promise<{ accessToken: string; expiresIn: number }>;
  user(accessToken: string, signal?: AbortSignal): Promise<{ id: string; login: string } | null>;
  repository(
    accessToken: string,
    fullName: string,
    signal?: AbortSignal,
  ): Promise<{ id: string; fullName: string; canRead: boolean } | null>;
  accessibleRepositories?(
    accessToken: string,
    githubAppId: string,
    installationIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly { githubInstallationId: string; githubRepoId: string; fullName: string }[]>;
}

const invalid = () => new GitHubUserClientError('invalid_input');
const unavailable = () => new GitHubUserClientError('unavailable');
const opaque = (value: unknown, maximum: number, minimum = 1): value is string =>
  typeof value === 'string' &&
  value.length >= minimum &&
  value.length <= maximum &&
  /^[\x21-\x7e]+$/.test(value);
const token = (value: unknown): value is string => opaque(value, 4096, 16);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const id = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const stringId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d*$/.test(value) && id(Number(value));
const repoName = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9-]{0,99}\/[A-Za-z0-9_.-]{1,100}$/.test(value) &&
  !['.', '..'].includes(value.split('/')[1] ?? '');
const cancel = (body: ReadableStream<Uint8Array> | null): void => {
  if (body) void body.cancel().catch(() => {});
};

export function createGitHubUserClient(options: GitHubUserClientOptions): GitHubUserClient {
  if (!options || typeof options !== 'object') throw invalid();
  const { clientId, clientSecret, redirectUri } = options;
  const dispatch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 3000;
  if (typeof redirectUri !== 'string' || redirectUri.length > 2048) throw invalid();
  let redirect: URL;
  try {
    redirect = new URL(redirectUri);
  } catch {
    throw invalid();
  }
  if (
    !opaque(clientId, 128) ||
    !opaque(clientSecret, 4096, 16) ||
    redirect.protocol !== 'https:' ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash ||
    redirect.href !== redirectUri ||
    typeof dispatch !== 'function' ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 4000
  )
    throw invalid();

  async function json(
    url: string,
    init: RequestInit,
    maximum: number,
    signal?: AbortSignal,
    repositoryDenials = false,
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let response: Response | undefined;
    let expired = false;
    let rejectAbort!: (error: Error) => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const abort = () => {
      expired = true;
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
      else cancel(response?.body ?? null);
      rejectAbort(unavailable());
    };
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) throw unavailable();
      const operation = async () => {
        response = await dispatch(url, { ...init, redirect: 'manual', signal: controller.signal });
        if (expired || signal?.aborted) {
          cancel(response.body);
          throw unavailable();
        }
        if (!response.ok) {
          cancel(response.body);
          if (response.status === 401) throw new GitHubUserClientError('unauthenticated');
          if (
            repositoryDenials &&
            [403, 404].includes(response.status) &&
            !response.headers.has('retry-after') &&
            response.headers.get('x-ratelimit-remaining') !== '0'
          )
            throw new GitHubUserClientError('access_denied');
          throw unavailable();
        }
        if (
          !/^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/i.test(
            response.headers.get('content-type') ?? '',
          ) ||
          !response.body
        ) {
          cancel(response.body);
          throw unavailable();
        }
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximum)) {
          cancel(response.body);
          throw unavailable();
        }
        reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for (;;) {
          const next = await reader.read();
          if (expired || signal?.aborted) throw unavailable();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > maximum) throw unavailable();
          chunks.push(next.value);
        }
        const value: unknown = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
        );
        if (!object(value)) throw unavailable();
        return value;
      };
      return await Promise.race([operation(), aborted]);
    } catch (error) {
      if (error instanceof GitHubUserClientError) throw error;
      throw unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controller.abort();
      if (reader) void reader.cancel().catch(() => {});
      else cancel(response?.body ?? null);
    }
  }

  function headers(accessToken: string): Record<string, string> {
    if (!token(accessToken)) throw invalid();
    return {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${accessToken}`,
      'user-agent': 'CompleteTech-Review',
      'x-github-api-version': '2026-03-10',
    };
  }

  return Object.freeze<GitHubUserClient>({
    authorizeUrl({ state, codeChallenge }: { state: string; codeChallenge: string }): string {
      if (
        !/^[A-Za-z0-9_-]{32,128}$/.test(state) ||
        !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
        Buffer.from(codeChallenge, 'base64url').toString('base64url') !== codeChallenge
      )
        throw invalid();
      const url = new URL('https://github.com/login/oauth/authorize');
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        allow_signup: 'false',
      }).toString();
      return url.href;
    },
    async exchange({ code, codeVerifier, signal }) {
      if (!opaque(code, 1024) || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) throw invalid();
      const result = await json(
        'https://github.com/login/oauth/access_token',
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            code,
            code_verifier: codeVerifier,
          }),
        },
        128 * 1024,
        signal,
      );
      if (signal?.aborted) throw unavailable();
      if (
        !token(result.access_token) ||
        result.token_type !== 'bearer' ||
        (result.scope !== undefined && result.scope !== '') ||
        (result.expires_in !== undefined &&
          (typeof result.expires_in !== 'number' ||
            !Number.isSafeInteger(result.expires_in) ||
            result.expires_in < 1))
      )
        throw unavailable();
      return {
        accessToken: result.access_token,
        expiresIn: Math.min((result.expires_in as number | undefined) ?? 28800, 28800),
      };
    },
    async user(accessToken, signal) {
      let result: Record<string, unknown>;
      try {
        result = await json(
          'https://api.github.com/user',
          { headers: headers(accessToken) },
          128 * 1024,
          signal,
        );
      } catch (error) {
        if (error instanceof GitHubUserClientError && error.reason === 'unauthenticated')
          return null;
        throw error;
      }
      if (signal?.aborted) throw unavailable();
      if (
        !id(result.id) ||
        typeof result.login !== 'string' ||
        !/^[A-Za-z0-9-]{1,100}$/.test(result.login)
      )
        throw unavailable();
      return { id: String(result.id), login: result.login };
    },
    async repository(accessToken, fullName, signal) {
      if (!repoName(fullName)) throw invalid();
      const [owner, name] = fullName.split('/') as [string, string];
      let result: Record<string, unknown>;
      try {
        result = await json(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
          { headers: headers(accessToken) },
          512 * 1024,
          signal,
          true,
        );
      } catch (error) {
        if (
          error instanceof GitHubUserClientError &&
          ['unauthenticated', 'access_denied'].includes(error.reason)
        )
          return null;
        throw error;
      }
      if (signal?.aborted) throw unavailable();
      if (
        !id(result.id) ||
        typeof result.full_name !== 'string' ||
        result.full_name.toLowerCase() !== fullName.toLowerCase() ||
        !object(result.permissions) ||
        typeof result.permissions.pull !== 'boolean'
      )
        throw unavailable();
      return {
        id: String(result.id),
        fullName: result.full_name,
        canRead: result.permissions.pull,
      };
    },
    async accessibleRepositories(accessToken, githubAppId, installationIds, signal) {
      const requestHeaders = headers(accessToken);
      if (
        !stringId(githubAppId) ||
        !Array.isArray(installationIds) ||
        installationIds.length > 100 ||
        installationIds.some((value) => !stringId(value)) ||
        new Set(installationIds).size !== installationIds.length
      )
        throw invalid();
      if (signal?.aborted) throw unavailable();
      if (installationIds.length === 0) return [];

      // Bound the whole traversal as well as each individual response.
      const controller = new AbortController();
      const abort = () => controller.abort();
      const timer = setTimeout(abort, timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        async function pages(
          path: string,
          key: 'installations' | 'repositories',
        ): Promise<unknown[]> {
          const entries: unknown[] = [];
          let total: number | undefined;
          for (let page = 1; page <= 10; page++) {
            const result = await json(
              `https://api.github.com${path}?per_page=100&page=${page}`,
              { headers: requestHeaders },
              2 * 1024 * 1024,
              controller.signal,
            );
            if (controller.signal.aborted) throw unavailable();
            if (
              typeof result.total_count !== 'number' ||
              !Number.isSafeInteger(result.total_count) ||
              result.total_count < 0 ||
              result.total_count > 1000 ||
              (total !== undefined && result.total_count !== total) ||
              !Array.isArray(result[key])
            )
              throw unavailable();
            total = result.total_count;
            const items = result[key] as unknown[];
            if (items.length !== Math.min(100, total - entries.length)) throw unavailable();
            entries.push(...items);
            if (entries.length === total) return entries;
          }
          throw unavailable();
        }

        const requested = new Set(installationIds);
        const observedInstallations = new Set<string>();
        const matching: string[] = [];
        for (const entry of await pages('/user/installations', 'installations')) {
          if (
            !object(entry) ||
            !id(entry.id) ||
            !id(entry.app_id) ||
            !(entry.suspended_at === null || typeof entry.suspended_at === 'string')
          )
            throw unavailable();
          const installationId = String(entry.id);
          if (observedInstallations.has(installationId)) throw unavailable();
          observedInstallations.add(installationId);
          if (
            String(entry.app_id) === githubAppId &&
            entry.suspended_at === null &&
            requested.has(installationId)
          )
            matching.push(installationId);
        }
        const repositories: {
          githubInstallationId: string;
          githubRepoId: string;
          fullName: string;
        }[] = [];
        const observedRepositories = new Set<string>();
        const observedNames = new Set<string>();
        for (const installationId of matching) {
          for (const entry of await pages(
            `/user/installations/${installationId}/repositories`,
            'repositories',
          )) {
            if (
              !object(entry) ||
              !id(entry.id) ||
              !repoName(entry.full_name) ||
              !object(entry.permissions) ||
              typeof entry.permissions.pull !== 'boolean'
            )
              throw unavailable();
            const repoId = String(entry.id);
            const name = entry.full_name.toLowerCase();
            if (observedRepositories.has(repoId) || observedNames.has(name)) throw unavailable();
            observedRepositories.add(repoId);
            observedNames.add(name);
            if (entry.permissions.pull)
              repositories.push({
                githubInstallationId: installationId,
                githubRepoId: repoId,
                fullName: entry.full_name,
              });
          }
        }
        if (controller.signal.aborted) throw unavailable();
        return repositories;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        controller.abort();
      }
    },
  });
}

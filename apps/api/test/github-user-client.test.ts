import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createGitHubUserClient, GitHubUserClientError } from '../src/github-user-client.js';

const clientId = 'Iv1.synthetic-client';
const clientSecret = 'synthetic-private-client-secret';
const redirectUri = 'https://app.example.test/auth/callback';
const codeVerifier = 'a'.repeat(64);
const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
const accessToken = `ghu_123_${'x-y_z.'.repeat(87)}x`;
const options = { clientId, clientSecret, redirectUri };

function send(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function server<T>(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
  run: (transport: typeof fetch, seen: string[]) => Promise<T>,
): Promise<T> {
  const app = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch(() => response.destroy());
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const origin = `http://127.0.0.1:${address.port}`;
  const seen: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const fixed = new URL(String(input));
    expect(['https://github.com', 'https://api.github.com']).toContain(fixed.origin);
    seen.push(fixed.href);
    return fetch(`${origin}${fixed.pathname}${fixed.search}`, init);
  };
  try {
    return await run(transport, seen);
  } finally {
    const closed = new Promise<void>((resolve, reject) => {
      app.close((error) => (error ? reject(error) : resolve()));
    });
    app.closeAllConnections();
    await closed;
  }
}

describe('GitHub App user transport', () => {
  it('enumerates only requested, active installations of the configured app and readable repositories', async () => {
    await server(
      (request, response) => {
        expect(request.headers.authorization).toBe(`Bearer ${accessToken}`);
        if (request.url === '/user/installations?per_page=100&page=1')
          send(response, {
            total_count: 4,
            installations: [
              { id: 1, app_id: 9, suspended_at: null },
              { id: 2, app_id: 9, suspended_at: '2026-01-01' },
              { id: 3, app_id: 8, suspended_at: null },
              { id: 4, app_id: 9, suspended_at: null },
            ],
          });
        else {
          expect(request.url).toBe('/user/installations/1/repositories?per_page=100&page=1');
          send(response, {
            total_count: 2,
            repositories: [
              { id: 10, full_name: 'Owner/Repo', permissions: { pull: true } },
              { id: 11, full_name: 'Owner/Other', permissions: { pull: false } },
            ],
          });
        }
      },
      async (transport, seen) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        expect(await client.accessibleRepositories!(accessToken, '9', ['1', '2', '3'])).toEqual([
          { githubInstallationId: '1', githubRepoId: '10', fullName: 'Owner/Repo' },
        ]);
        expect(seen).toHaveLength(2);
      },
    );
  });

  it('paginates using constructed URLs and rejects changing totals or duplicates', async () => {
    for (const mode of ['valid', 'total', 'duplicate'] as const) {
      const transport = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = new URL(String(input));
        const page = Number(url.searchParams.get('page'));
        const installations =
          page === 1
            ? Array.from({ length: 100 }, (_, index) => ({
                id: index + 1,
                app_id: 8,
                suspended_at: null,
              }))
            : [{ id: mode === 'duplicate' ? 1 : 101, app_id: 8, suspended_at: null }];
        return new Response(
          JSON.stringify({
            total_count: page === 2 && mode === 'total' ? 102 : 101,
            installations,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      });
      const client = createGitHubUserClient({ ...options, fetch: transport });
      if (mode === 'valid')
        expect(await client.accessibleRepositories!(accessToken, '9', ['1'])).toEqual([]);
      else
        await expect(client.accessibleRepositories!(accessToken, '9', ['1'])).rejects.toThrow(
          'unavailable',
        );
      expect(transport).toHaveBeenCalledTimes(2);
      expect(String(transport.mock.calls[1]?.[0])).toBe(
        'https://api.github.com/user/installations?per_page=100&page=2',
      );
    }
  });

  it.each([
    {
      total_count: 2,
      repositories: [{ id: 10, full_name: 'owner/repo', permissions: { pull: true } }],
    },
    { total_count: 1, repositories: [{ id: 10, full_name: 'owner/repo' }] },
    {
      total_count: 1,
      repositories: [{ id: 10, full_name: 'owner/..', permissions: { pull: true } }],
    },
    {
      total_count: 2,
      repositories: [
        { id: 10, full_name: 'owner/repo', permissions: { pull: true } },
        { id: 10, full_name: 'owner/other', permissions: { pull: true } },
      ],
    },
  ])('rejects incomplete or ambiguous repository observations %#', async (result) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async (input) =>
          new Response(
            JSON.stringify(
              String(input).includes('/1/repositories')
                ? result
                : { total_count: 1, installations: [{ id: 1, app_id: 9, suspended_at: null }] },
            ),
            { headers: { 'content-type': 'application/json' } },
          ),
      );
    const client = createGitHubUserClient({ ...options, fetch: transport });
    await expect(client.accessibleRepositories!(accessToken, '9', ['1'])).rejects.toThrow(
      'unavailable',
    );
  });

  it('rejects unsafe enumeration inputs before transport and fails closed on rate limits and redirects', async () => {
    const transport = vi.fn<typeof fetch>();
    const client = createGitHubUserClient({ ...options, fetch: transport });
    for (const ids of [['01'], ['1', '1'], ['9007199254740992'], ['1/../../user']])
      await expect(client.accessibleRepositories!(accessToken, '9', ids)).rejects.toThrow(
        'invalid_input',
      );
    await expect(client.accessibleRepositories!(accessToken, '0', ['1'])).rejects.toThrow(
      'invalid_input',
    );
    expect(transport).not.toHaveBeenCalled();
    for (const status of [302, 403, 429]) {
      transport.mockResolvedValueOnce(
        new Response('{}', {
          status,
          headers: { location: 'https://evil.invalid', 'retry-after': '5' },
        }),
      );
      await expect(client.accessibleRepositories!(accessToken, '9', ['1'])).rejects.toThrow(
        'unavailable',
      );
    }
  });

  it('uses state and S256 with the fixed registered callback and no OAuth scope request', () => {
    const client = createGitHubUserClient(options);
    const state = 's'.repeat(43);
    const url = new URL(client.authorizeUrl({ state, codeChallenge }));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      allow_signup: 'false',
    });
    expect(url.searchParams.has('scope')).toBe(false);
    expect(() => client.authorizeUrl({ state: 'short', codeChallenge })).toThrow('invalid_input');
    expect(() => client.authorizeUrl({ state, codeChallenge: 'x'.repeat(43) })).toThrow(
      'invalid_input',
    );
  });

  it('exchanges a code over actual HTTP and accepts an opaque stateless token longer than512 characters', async () => {
    expect(accessToken.length).toBeGreaterThan(512);
    await server(
      async (request, response) => {
        expect(request.url).toBe('/login/oauth/access_token');
        expect(request.method).toBe('POST');
        expect(request.headers.accept).toBe('application/json');
        expect(request.headers['content-type']).toBe('application/x-www-form-urlencoded');
        expect(Object.fromEntries(new URLSearchParams(await body(request)))).toEqual({
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          code: 'synthetic-code',
          code_verifier: codeVerifier,
        });
        send(response, {
          access_token: accessToken,
          token_type: 'bearer',
          scope: '',
          expires_in: 28800,
          refresh_token: 'discarded-refresh-token',
        });
      },
      async (transport, seen) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        expect(await client.exchange({ code: 'synthetic-code', codeVerifier })).toEqual({
          accessToken,
          expiresIn: 28800,
        });
        expect(seen).toEqual(['https://github.com/login/oauth/access_token']);
      },
    );
  });

  it.each([undefined, 28800, 86400, 10])(
    'caps token lifetime locally with provider expiry %s',
    async (expiry) => {
      const transport = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            access_token: accessToken,
            token_type: 'bearer',
            ...(expiry === undefined ? {} : { expires_in: expiry }),
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      );
      const client = createGitHubUserClient({ ...options, fetch: transport });
      expect((await client.exchange({ code: 'code', codeVerifier })).expiresIn).toBe(
        Math.min(expiry ?? 28800, 28800),
      );
    },
  );

  it('reads the authenticated numeric user identity and actual repository pull permission', async () => {
    await server(
      (request, response) => {
        expect(request.headers.authorization).toBe(`Bearer ${accessToken}`);
        expect(request.headers['x-github-api-version']).toBe('2026-03-10');
        expect(request.method).toBe('GET');
        if (request.url === '/user') send(response, { id: 42, login: 'a-user' });
        else {
          expect(request.url).toBe('/repos/owner/repo');
          send(response, {
            id: 1234,
            full_name: 'Owner/Repo',
            permissions: { pull: true, admin: false },
          });
        }
      },
      async (transport, seen) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        expect(await client.user(accessToken)).toEqual({ id: '42', login: 'a-user' });
        expect(await client.repository(accessToken, 'owner/repo')).toEqual({
          id: '1234',
          fullName: 'Owner/Repo',
          canRead: true,
        });
        expect(seen).toEqual([
          'https://api.github.com/user',
          'https://api.github.com/repos/owner/repo',
        ]);
      },
    );
  });

  it('does not convert a false pull permission into a read grant', async () => {
    await server(
      (_request, response) =>
        send(response, { id: 1234, full_name: 'owner/repo', permissions: { pull: false } }),
      async (transport) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        expect((await client.repository(accessToken, 'owner/repo'))?.canRead).toBe(false);
      },
    );
  });

  it.each([401, 403, 404])(
    'returns no fabricated repository identity after status %s',
    async (status) => {
      await server(
        (_request, response) => send(response, { message: clientSecret }, status),
        async (transport) => {
          const client = createGitHubUserClient({ ...options, fetch: transport });
          expect(await client.repository(accessToken, 'owner/repo')).toBeNull();
        },
      );
    },
  );

  it('treats only a definite user401 as a revoked identity', async () => {
    for (const status of [401, 403, 404, 429, 500]) {
      await server(
        (_request, response) => send(response, { message: accessToken }, status),
        async (transport) => {
          const client = createGitHubUserClient({ ...options, fetch: transport });
          if (status === 401) expect(await client.user(accessToken)).toBeNull();
          else
            await expect(client.user(accessToken)).rejects.toMatchObject({
              reason: 'unavailable',
              message: 'GitHub user authentication unavailable',
            });
        },
      );
    }
  });

  it.each([{ 'retry-after': '5' }, { 'x-ratelimit-remaining': '0' }])(
    'keeps rate-limited403 distinct from missing access',
    async (rateHeaders) => {
      await server(
        (_request, response) => {
          response.writeHead(403, { 'content-type': 'application/json', ...rateHeaders });
          response.end(JSON.stringify({ message: accessToken }));
        },
        async (transport) => {
          const client = createGitHubUserClient({ ...options, fetch: transport });
          await expect(client.repository(accessToken, 'owner/repo')).rejects.toMatchObject({
            reason: 'unavailable',
          });
        },
      );
    },
  );

  it('never follows a provider redirect', async () => {
    await server(
      (_request, response) => {
        response.writeHead(302, {
          location: 'http://untrusted.invalid/secret',
          'content-type': 'application/json',
        });
        response.end('{}');
      },
      async (transport, seen) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        await expect(client.user(accessToken)).rejects.toThrow('unavailable');
        expect(seen).toHaveLength(1);
      },
    );
  });

  it.each([
    'http://app.example.test/callback',
    'https://user:password@app.example.test/callback',
    'https://app.example.test/callback?secret=x',
    'https://app.example.test/callback#fragment',
    'not-a-url',
  ])('rejects unsafe callback configuration %s', (uri) => {
    expect(() => createGitHubUserClient({ ...options, redirectUri: uri })).toThrow('invalid_input');
  });

  it('rejects credential/header injection and path traversal before any network call', async () => {
    const transport = vi.fn<typeof fetch>();
    const client = createGitHubUserClient({ ...options, fetch: transport });
    await expect(client.user('secret\r\nInjected: true')).rejects.toThrow('invalid_input');
    for (const path of [
      '../name',
      'owner/..',
      'owner/.',
      'owner/../user',
      'owner/name?token=x',
      'https://evil.test/repo',
    ])
      await expect(client.repository(accessToken, path)).rejects.toThrow('invalid_input');
    await expect(client.exchange({ code: 'code', codeVerifier: 'short' })).rejects.toThrow(
      'invalid_input',
    );
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    { access_token: accessToken, token_type: 'mac' },
    { access_token: accessToken, token_type: 'bearer', scope: 'repo' },
    { access_token: accessToken, token_type: 'bearer', expires_in: 0 },
    { access_token: accessToken, token_type: 'bearer', expires_in: '28800' },
    { access_token: accessToken, token_type: 'bearer', expires_in: 1.5 },
    { access_token: 'bad\nheader', token_type: 'bearer' },
    { access_token: 'x'.repeat(4097), token_type: 'bearer' },
    { error: 'incorrect_client_credentials', error_description: clientSecret },
  ])('sanitizes invalid token response %#', async (value) => {
    await server(
      (_request, response) => send(response, value),
      async (transport) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        await expect(client.exchange({ code: 'code', codeVerifier })).rejects.toMatchObject({
          reason: 'unavailable',
          message: 'GitHub user authentication unavailable',
        });
      },
    );
  });

  it.each([
    { id: Number.MAX_SAFE_INTEGER + 1, login: 'user' },
    { id: '42', login: 'user' },
    { id: 42, login: 'bad\nname' },
  ])('rejects ambiguous user identity %#', async (value) => {
    await server(
      (_request, response) => send(response, value),
      async (transport) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        await expect(client.user(accessToken)).rejects.toThrow('unavailable');
      },
    );
  });

  it.each([
    { id: 1234, full_name: 'other/repo', permissions: { pull: true } },
    { id: 1234, full_name: 'owner/repo' },
    { id: 1234, full_name: 'owner/repo', permissions: { pull: 'true' } },
  ])('rejects inconsistent repository metadata %#', async (value) => {
    await server(
      (_request, response) => send(response, value),
      async (transport) => {
        const client = createGitHubUserClient({ ...options, fetch: transport });
        await expect(client.repository(accessToken, 'owner/repo')).rejects.toThrow('unavailable');
      },
    );
  });

  it.each(['html', 'length', 'chunks', 'utf8', 'truncated', 'json'])(
    'bounds and validates actual response body: %s',
    async (mode) => {
      await server(
        (_request, response) => {
          response.setHeader('content-type', mode === 'html' ? 'text/html' : 'application/json');
          if (mode === 'length') {
            response.setHeader('content-length', 128 * 1024 + 1);
            response.end('{}');
          } else if (mode === 'chunks') {
            response.write('{"extra":"');
            for (let index = 0; index < 5; index++) response.write('x'.repeat(32768));
            response.end('"}');
          } else if (mode === 'utf8') response.end(Buffer.from([0xc3, 0x28]));
          else if (mode === 'truncated') {
            response.setHeader('content-length', 100);
            response.write('{}');
            response.destroy();
          } else
            response.end(
              mode === 'html' ? `<html>${clientSecret}</html>` : `{invalid:${clientSecret}}`,
            );
        },
        async (transport) => {
          const client = createGitHubUserClient({ ...options, fetch: transport });
          await expect(client.user(accessToken)).rejects.toMatchObject({
            message: 'GitHub user authentication unavailable',
          });
        },
      );
    },
  );

  it.each(['headers', 'body'])(
    'keeps the deadline active while actual HTTP %s stall',
    async (mode) => {
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      let closed!: Promise<unknown>;
      await server(
        (_request, response) => {
          closed = once(response, 'close', { signal: AbortSignal.timeout(2000) });
          void closed.catch(() => {});
          if (mode === 'body') {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.write('{"id":');
          }
          started();
        },
        async (transport) => {
          const client = createGitHubUserClient({ ...options, timeoutMs: 500, fetch: transport });
          const pending = client.user(accessToken);
          await ready;
          await expect(pending).rejects.toThrow('unavailable');
          // Observe remote close before the fixture can close any socket itself.
          await closed;
        },
      );
    },
  );

  it('cancels an actual in-flight HTTP body when the caller aborts', async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let closed!: Promise<unknown>;
    await server(
      (_request, response) => {
        closed = once(response, 'close', { signal: AbortSignal.timeout(2000) });
        void closed.catch(() => {});
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"id":');
        started();
      },
      async (transport) => {
        const controller = new AbortController();
        const client = createGitHubUserClient({ ...options, fetch: transport });
        const pending = client.user(accessToken, controller.signal);
        await ready;
        controller.abort();
        await expect(pending).rejects.toThrow('unavailable');
        await closed;
      },
    );
  });

  it('does not send credentials for a pre-aborted request', async () => {
    const transport = vi.fn<typeof fetch>();
    const client = createGitHubUserClient({ ...options, fetch: transport });
    await expect(client.user(accessToken, AbortSignal.abort())).rejects.toThrow('unavailable');
    expect(transport).not.toHaveBeenCalled();
  });

  it('cancels a late response even when a trusted test transport ignores abort', async () => {
    let release!: (response: Response) => void;
    const transport = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const cancelled = vi.fn();
    const client = createGitHubUserClient({ ...options, timeoutMs: 10, fetch: transport });
    await expect(client.user(accessToken)).rejects.toThrow('unavailable');
    release(
      new Response(new ReadableStream({ cancel: cancelled }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('rejects arbitrary transport error text without retaining a cause or credential', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error(`failed ${clientSecret} ${accessToken}`));
    const client = createGitHubUserClient({ ...options, fetch: transport });
    const error = await client.user(accessToken).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubUserClientError);
    expect(error).toMatchObject({
      reason: 'unavailable',
      message: 'GitHub user authentication unavailable',
    });
    expect(String(error)).not.toContain(clientSecret);
    expect(String(error)).not.toContain(accessToken);
    expect(error).not.toHaveProperty('cause');
  });
});

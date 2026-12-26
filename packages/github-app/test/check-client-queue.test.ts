import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClientInternal, type CheckRunBinding } from '../src/check-client.js';
import { createInstallationClient } from '../src/installation-client.js';
import { createWriteQueue } from '../src/write-queue.js';

vi.mock('../src/app-auth.js', () => ({ createAppJwt: async () => 'synthetic.app.jwt' }));

const binding: CheckRunBinding = {
  app: 'review',
  appId: 900,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const env = {
  CTR_REVIEW_APP_CLIENT_ID: 'synthetic',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: '/synthetic/key',
};
const details_url = 'https://example.test/dashboard/runs/run-1';
const update = {
  status: 'in_progress' as const,
  started_at: '2026-11-17T12:00:00.000Z',
  details_url,
};
const create = {
  name: 'CompleteTech Review',
  head_sha: 'a'.repeat(40),
  status: 'queued' as const,
  external_id: 'run:run-1',
  details_url,
};
type Call = {
  method: string;
  path: string;
  at: number;
  authorization: string;
  body: Record<string, unknown>;
};
function fixture(override?: (call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = [];
  let mints = 0;
  const transport: typeof fetch = async (input, init) => {
    const call: Call = {
      method: init!.method!,
      path: new URL(String(input)).pathname,
      at: performance.now(),
      authorization: new Headers(init!.headers).get('authorization')!,
      body: init!.body ? (JSON.parse(String(init!.body)) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const custom = override?.(call);
    if (custom) return custom;
    if (call.path.endsWith('/access_tokens')) {
      mints++;
      return Response.json(
        {
          token: `synthetic-token-${mints}`,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: call.body.permissions,
          repositories: (call.body.repository_ids as number[]).map((id) => ({ id })),
        },
        { status: 201 },
      );
    }
    if (call.path.includes('/pulls/')) return Response.json({ number: 1 });
    return Response.json(
      { ...create, ...call.body, id: 5001, app: { id: 900 }, conclusion: null },
      { status: call.method === 'POST' ? 201 : 200 },
    );
  };
  const queue = createWriteQueue();
  const client = (patch: Partial<CheckRunBinding> = {}) =>
    createCheckRunClientInternal({ ...binding, ...patch }, env, transport, queue);
  return { calls, transport, queue, client };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-18T00:00:00Z'));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('check client installation queue integration (synthetic clock and transport)', () => {
  it('shares the default process queue across two distinct transport wrappers', async () => {
    const f = fixture();
    const one = createCheckRunClientInternal(
      { ...binding, installationId: 700 },
      env,
      (input, init) => f.transport(input, init),
    );
    const two = createCheckRunClientInternal(
      { ...binding, installationId: 700 },
      env,
      (input, init) => f.transport(input, init),
    );
    const first = one.update(5001, update);
    const second = two.update(5001, update);
    await tick(4000);
    await Promise.all([first, second]);
    expect(f.calls.map((c) => c.at)).toEqual([0, 1000, 2000, 3000]);
    expect(f.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
    one.close();
    two.close();
  });

  it('serializes two clients and spaces their actual updates for the same installation', async () => {
    let release!: (value: Response) => void;
    let patches = 0;
    const f = fixture((call) => {
      if (call.method === 'PATCH' && ++patches === 1)
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
    });
    const first = f.client().update(5001, update);
    const second = f.client().update(5001, update);
    await tick(1000);
    expect(f.calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
    await tick(3000);
    expect(patches).toBe(1);
    release(Response.json({ ...create, ...update, id: 5001, app: { id: 900 }, conclusion: null }));
    await tick();
    await Promise.all([first, second]);
    expect(f.calls.map((c) => c.at)).toEqual([0, 1000, 4000]);
    expect(f.calls[2]!.authorization).toBe(f.calls[1]!.authorization);
  });

  it('lets different installations dispatch independently', async () => {
    const f = fixture();
    const first = f.client().create(create);
    const second = f.client({ installationId: 43 }).create(create);
    await tick(1000);
    await Promise.all([first, second]);
    expect(f.calls.map((c) => c.at)).toEqual([0, 0, 1000, 1000]);
  });

  it.each(['abort', 'close'] as const)(
    'removes a queued write on %s without sending it',
    async (action) => {
      const f = fixture();
      const client = f.client();
      const controller = new AbortController();
      const result = client.create(create, controller.signal).catch((error: unknown) => error);
      await tick();
      expect(f.calls).toHaveLength(1);
      if (action === 'abort') controller.abort();
      else client.close();
      await tick(10000);
      expect(await result).toMatchObject({ reason: action === 'abort' ? 'cancelled' : 'closed' });
      expect(f.calls).toHaveLength(1);
      expect(f.queue.pending('42')).toBe(0);
    },
  );

  it('pauses another client on Retry-After without replaying the rejected write', async () => {
    let patches = 0;
    const f = fixture((call) =>
      call.method === 'PATCH' && ++patches === 1
        ? Response.json({}, { status: 429, headers: { 'Retry-After': '5' } })
        : undefined,
    );
    await f.client().get(5001);
    const first = f
      .client()
      .update(5001, update)
      .catch((error: unknown) => error);
    const second = f.client().update(5001, update);
    await tick(1000);
    expect(await first).toMatchObject({ reason: 'http', status: 429, retryAfterSeconds: 5 });
    await tick(4999);
    expect(patches).toBe(1);
    await tick(1);
    await second;
    expect(f.calls.filter((c) => c.method !== 'GET').map((c) => c.at)).toEqual([0, 1000, 6000]);
  });

  it.each([403, 429])(
    'paces an explicit retry of a rejected create after HTTP %i',
    async (status) => {
      let attempts = 0;
      let created = 0;
      const f = fixture((call) => {
        if (call.path.endsWith('/check-runs') && call.method === 'POST') {
          attempts++;
          if (attempts === 1) return Response.json({}, { status, headers: { 'Retry-After': '5' } });
          created++;
        }
        return undefined;
      });
      const client = f.client();
      const first = client.create(create).catch((error: unknown) => error);
      await tick(1000);
      expect(await first).toMatchObject({ reason: 'http', status, retryAfterSeconds: 5 });
      expect(created).toBe(0);
      const retry = client.create(create);
      await tick(4999);
      expect(attempts).toBe(1);
      await tick(1);
      await retry;
      expect(attempts).toBe(2);
      expect(created).toBe(1);
      expect(
        f.calls.filter((call) => call.path.endsWith('/check-runs')).map((call) => call.body),
      ).toEqual([create, create]);
      client.close();
    },
  );

  it.each(['-1', 'NaN', '1.5', '9999999'])('ignores invalid Retry-After %s', async (header) => {
    let patches = 0;
    const f = fixture((call) =>
      call.method === 'PATCH' && ++patches === 1
        ? Response.json({}, { status: 429, headers: { 'Retry-After': header } })
        : undefined,
    );
    await f.client().get(5001);
    const first = f
      .client()
      .update(5001, update)
      .catch((error: unknown) => error);
    const second = f.client().update(5001, update);
    await tick(2000);
    expect(await first).toMatchObject({ reason: 'http', retryAfterSeconds: undefined });
    await second;
    expect(f.calls.at(-1)!.at).toBe(2000);
  });

  it('renews a token that expires while the write waits, with separately paced mint and write', async () => {
    const f = fixture();
    const client = f.client();
    await client.get(5001);
    f.queue.pause('42', 3600000);
    const result = client.update(5001, update);
    await tick(3601000);
    await result;
    expect(f.calls.map((c) => c.method)).toEqual(['POST', 'GET', 'POST', 'PATCH']);
    expect(f.calls[2]!.at).toBe(3600000);
    expect(f.calls[3]!.at).toBe(3601000);
    expect(f.calls[3]!.authorization).toBe('Bearer synthetic-token-2');
  });

  it('invalidates a 401 credential for the next client without retrying the rejected write', async () => {
    let patches = 0;
    const f = fixture((call) =>
      call.method === 'PATCH' && ++patches === 1 ? Response.json({}, { status: 401 }) : undefined,
    );
    await f.client().get(5001);
    const first = f
      .client()
      .update(5001, update)
      .catch((error: unknown) => error);
    const second = f.client().update(5001, update);
    await tick(3000);
    expect(await first).toMatchObject({ status: 401 });
    await second;
    expect(f.calls.filter((c) => c.method !== 'GET').map((c) => c.method)).toEqual([
      'POST',
      'PATCH',
      'POST',
      'PATCH',
    ]);
    expect(f.calls.at(-1)!.authorization).toBe('Bearer synthetic-token-2');
  });

  it('keeps repository, App ID, signing identity and read permissions isolated', async () => {
    const f = fixture();
    const read = createInstallationClient(binding, env, f.transport);
    await read.request({ kind: 'pull', number: 1 });
    const clients = [
      f.client(),
      f.client({ repositoryId: 124 }),
      f.client({ appId: 901 }),
      createCheckRunClientInternal(
        binding,
        { ...env, CTR_REVIEW_APP_CLIENT_ID: 'other' },
        f.transport,
        f.queue,
      ),
    ];
    // GET validates the app identity as well, so the other App deliberately fails after minting.
    const results = clients.map((client) => client.get(5001).catch((error: unknown) => error));
    await tick(3000);
    await Promise.all(results);
    const mints = f.calls.filter((c) => c.path.endsWith('/access_tokens'));
    expect(mints).toHaveLength(5);
    expect(mints[0]!.body.permissions).toEqual({ contents: 'read', pull_requests: 'read' });
    expect(
      mints.slice(1).every((c) => JSON.stringify(c.body.permissions) === '{"checks":"write"}'),
    ).toBe(true);
    expect(
      new Set(f.calls.filter((c) => c.method === 'GET').map((c) => c.authorization)).size,
    ).toBe(5);
  });

  it.each(['abort', 'timeout'] as const)(
    'releases a stalled response body on %s',
    async (action) => {
      let cancelled = false;
      const f = fixture((call) =>
        call.method === 'PATCH'
          ? new Response(
              new ReadableStream({
                cancel() {
                  cancelled = true;
                },
              }),
              { status: 200 },
            )
          : undefined,
      );
      const controller = new AbortController();
      const result = f
        .client()
        .update(5001, update, controller.signal)
        .catch((error: unknown) => error);
      await tick(1000);
      if (action === 'abort') controller.abort();
      await tick(action === 'timeout' ? 10000 : 0);
      expect(await result).toMatchObject({
        reason: action === 'timeout' ? 'timeout' : 'cancelled',
      });
      expect(cancelled).toBe(true);
      expect(f.calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
    },
  );

  it.each([-1000, 60000, 66 * 60000])('rejects a minted expiry offset of %i ms', async (offset) => {
    const f = fixture((call) =>
      call.path.endsWith('/access_tokens')
        ? Response.json(
            {
              token: 'synthetic',
              expires_at: new Date(Date.now() + offset).toISOString(),
              permissions: { checks: 'write' },
              repositories: [{ id: 123 }],
            },
            { status: 201 },
          )
        : undefined,
    );
    const result = f
      .client()
      .create(create)
      .catch((error: unknown) => error);
    await tick();
    expect(await result).toMatchObject({ reason: 'response' });
    expect(f.calls).toHaveLength(1);
  });

  it('does not retry uncertain transport failures', async () => {
    const f = fixture((call) => {
      if (call.method === 'PATCH') throw new Error('synthetic disconnected socket');
      return undefined;
    });
    const result = f
      .client()
      .update(5001, update)
      .catch((error: unknown) => error);
    await tick(1000);
    expect(await result).toMatchObject({ reason: 'transport' });
    await tick(10000);
    expect(f.calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
  });
});

import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeliveryError, listInternal } from '../src/client.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const plannerPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
let plannerPath: string;
let dir: string;
let path: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-delivery-test-'));
  path = join(dir, 'synthetic.pem');
  plannerPath = join(dir, 'planner.pem');
  await writeFile(plannerPath, plannerPair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  await writeFile(path, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
});
afterAll(async () => {
  await rm(dir, { recursive: true });
});
const env = () => ({
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review123',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: path,
  CTR_PLANNER_APP_CLIENT_ID: 'planner456',
  CTR_PLANNER_APP_PRIVATE_KEY_PATH: plannerPath,
});
const entry = {
  id: 42,
  delivered_at: '2026-01-01T00:00:00Z',
  status_code: 200,
  redelivery: false,
  payload: 'SECRET',
};
const response = (data: unknown, init?: ResponseInit) => new Response(JSON.stringify(data), init);

describe('delivery listing', () => {
  it.each(['review', 'planner'] as const)('signs for %s and pins the request', async (app) => {
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.github.com/app/hook/deliveries?per_page=100');
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('manual');
      const headers = new Headers(init?.headers);
      expect(headers.get('x-github-api-version')).toBe('2026-03-10');
      expect(headers.get('user-agent')).toBe('ctr-app-deliveries');
      const jwt = headers.get('authorization')!.slice(7).split('.');
      expect(
        verify(
          'RSA-SHA256',
          Buffer.from(`${jwt[0]}.${jwt[1]}`),
          (app === 'review' ? pair : plannerPair).publicKey,
          Buffer.from(jwt[2]!, 'base64url'),
        ),
      ).toBe(true);
      const claims = JSON.parse(Buffer.from(jwt[1]!, 'base64url').toString()) as {
        iss: string;
        iat: number;
        exp: number;
      };
      expect(claims.iss).toBe(app === 'review' ? 'Iv1.review123' : 'planner456');
      expect(claims.iat).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) - 60);
      expect(claims.exp - claims.iat).toBe(600);
      return response([entry]);
    });
    expect(await listInternal(app, env(), transport)).toEqual([
      { id: 42, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 200, redelivery: false },
    ]);
  });
  it('rejects missing selected configuration without fallback', async () => {
    const transport = vi.fn();
    await expect(
      listInternal(
        'planner',
        { CTR_REVIEW_APP_CLIENT_ID: 'x', CTR_REVIEW_APP_PRIVATE_KEY_PATH: path },
        transport,
      ),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
  });
  it('follows only bounded validated cursors', async () => {
    const transport = vi.fn().mockImplementation(async () =>
      response([entry], {
        headers: {
          link: '<https://api.github.com/app/hook/deliveries?per_page=100&cursor=abc>; rel="next"',
        },
      }),
    );
    await expect(listInternal('review', env(), transport)).rejects.toMatchObject({
      reason: 'response',
    });
    expect(transport).toHaveBeenCalledTimes(2);
    const hostile = vi.fn().mockResolvedValue(
      response([], {
        headers: { link: '<https://evil.example/app/hook/deliveries?cursor=abc>; rel="next"' },
      }),
    );
    await expect(listInternal('review', env(), hostile)).rejects.toMatchObject({
      reason: 'response',
    });
    expect(hostile).toHaveBeenCalledTimes(1);
  });
  it('redacts HTTP and transport errors and rejects malformed or oversized output', async () => {
    for (const reply of [
      new Response('SECRET', { status: 302 }),
      response([{ ...entry, id: 'SECRET' }]),
      new Response('x'.repeat(262145)),
    ]) {
      await expect(listInternal('review', env(), async () => reply)).rejects.toSatisfy(
        (error: unknown) => error instanceof DeliveryError && !error.message.includes('SECRET'),
      );
    }
    await expect(
      listInternal('review', env(), async () => {
        throw new Error('SECRET');
      }),
    ).rejects.toMatchObject({ reason: 'transport', message: 'Delivery listing failed: transport' });
  });
  it('aborts an in-flight request and removes the listener', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const transport: typeof fetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('secret')), { once: true });
        controller.abort();
      });
    await expect(listInternal('review', env(), transport, controller.signal)).rejects.toMatchObject(
      { reason: 'cancelled' },
    );
    expect(remove).toHaveBeenCalled();
  });
});

it('bounds concurrent requests and times out the operation', async () => {
  vi.useFakeTimers();
  try {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const transport: typeof fetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('secret')), { once: true });
        started();
      });
    const pending = listInternal('review', env(), transport);
    await ready;
    await expect(listInternal('review', env(), transport)).rejects.toMatchObject({
      reason: 'busy',
    });
    const assertion = expect(pending).rejects.toMatchObject({ reason: 'timeout' });
    await vi.advanceTimersByTimeAsync(10000);
    await assertion;
    expect(await listInternal('review', env(), async () => response([]))).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('stops at three pages even when more are advertised', async () => {
  let page = 0;
  const transport: typeof fetch = async () => {
    page++;
    return response([entry], {
      headers: {
        link: `<https://api.github.com/app/hook/deliveries?cursor=page${page}&per_page=100>; rel="next"`,
      },
    });
  };
  expect(await listInternal('review', env(), transport)).toHaveLength(3);
  expect(page).toBe(3);
});

it('rejects invalid selected key configuration before transport', async () => {
  const small = join(dir, 'small.pem');
  const ec = join(dir, 'ec.pem');
  const pss = join(dir, 'pss.pem');
  const large = join(dir, 'large.pem');
  await writeFile(
    small,
    generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({
      format: 'pem',
      type: 'pkcs8',
    }),
  );
  await writeFile(
    ec,
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
      format: 'pem',
      type: 'pkcs8',
    }),
  );
  await writeFile(
    pss,
    generateKeyPairSync('rsa-pss', { modulusLength: 2048 }).privateKey.export({
      format: 'pem',
      type: 'pkcs8',
    }),
  );
  await writeFile(
    large,
    `${pair.privateKey.export({ format: 'pem', type: 'pkcs8' })}${' '.repeat(16385)}`,
  );
  const transport = vi.fn();
  for (const patch of [
    { CTR_REVIEW_APP_CLIENT_ID: 'invalid/id' },
    { CTR_REVIEW_APP_CLIENT_ID: 'a'.repeat(129) },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: relative(process.cwd(), path) },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: dir },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: small },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: ec },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: pss },
    { CTR_REVIEW_APP_PRIVATE_KEY_PATH: large },
  ]) {
    await expect(listInternal('review', { ...env(), ...patch }, transport)).rejects.toMatchObject({
      reason: 'configuration',
    });
  }
  expect(transport).not.toHaveBeenCalled();
});

it.each([
  'https://evil.example/app/hook/deliveries?cursor=x',
  'https://api.github.com/other?cursor=x',
  'https://user@api.github.com/app/hook/deliveries?cursor=x',
  'https://api.github.com/app/hook/deliveries?cursor=x&extra=y',
  'https://api.github.com/app/hook/deliveries?cursor=x&per_page=50',
  'https://api.github.com/app/hook/deliveries?cursor=x&per_page=100&per_page=100',
  'https://api.github.com/app/hook/deliveries?cursor=x&cursor=y',
  'https://api.github.com/app/hook/deliveries?cursor=%25',
  `https://api.github.com/app/hook/deliveries?cursor=${'a'.repeat(513)}`,
  'https://api.github.com/app/hook/deliveries?cursor=x#fragment',
])('rejects unsafe pagination link %s', async (url) => {
  const transport = vi.fn(async () => response([], { headers: { link: `<${url}>; rel="next"` } }));
  await expect(listInternal('review', env(), transport)).rejects.toMatchObject({
    reason: 'response',
  });
  expect(transport).toHaveBeenCalledTimes(1);
});

it('rejects duplicate next links', async () => {
  const link = '<https://api.github.com/app/hook/deliveries?cursor=x>; rel="next"';
  const transport = vi.fn(async () => response([], { headers: { link: `${link}, ${link}` } }));
  await expect(listInternal('review', env(), transport)).rejects.toMatchObject({
    reason: 'response',
  });
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each(
  [
    [{ ...entry, status_code: -1 }],
    [{ ...entry, status_code: 600 }],
    [{ ...entry, delivered_at: '2026-01-01T00:00:00.001Z' }],
    [{ ...entry, delivered_at: '2026-01-01T00:00:00+00:00' }],
    [{ ...entry, redelivery: 'true' }],
    Array.from({ length: 101 }, () => entry),
  ].map((items) => ({ items })),
)('rejects malformed metadata %#', async ({ items }) => {
  await expect(listInternal('review', env(), async () => response(items))).rejects.toMatchObject({
    reason: 'response',
  });
});

it('does not send an already cancelled request', async () => {
  const controller = new AbortController();
  controller.abort();
  const transport = vi.fn();
  await expect(listInternal('review', env(), transport, controller.signal)).rejects.toMatchObject({
    reason: 'cancelled',
  });
  expect(transport).not.toHaveBeenCalled();
});

it('cancels non-200 response bodies and classifies read errors', async () => {
  const cancel = vi.fn();
  const failed = new Response(new ReadableStream({ cancel }), { status: 401 });
  await expect(listInternal('review', env(), async () => failed)).rejects.toMatchObject({
    reason: 'http',
    status: 401,
  });
  expect(cancel).toHaveBeenCalledOnce();
  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('SECRET'));
      },
    }),
  );
  await expect(listInternal('review', env(), async () => broken)).rejects.toMatchObject({
    reason: 'response',
    message: 'Delivery listing failed: response',
  });
});

it('enforces the body byte limit independently of JSON parsing and metadata validation', async () => {
  const json = JSON.stringify([{ ...entry, padding: 'x'.repeat(262144) }]);
  expect(JSON.parse(json)[0].id).toBe(42);
  await expect(listInternal('review', env(), async () => new Response(json))).rejects.toMatchObject(
    { reason: 'response' },
  );
});

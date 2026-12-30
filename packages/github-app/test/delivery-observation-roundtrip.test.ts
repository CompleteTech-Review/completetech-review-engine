import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listInternal, type App } from '../src/client.js';

const reviewKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const plannerKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
let dir: string;
let reviewPath: string;
let plannerPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-delivery-roundtrip-'));
  reviewPath = join(dir, 'review.pem');
  plannerPath = join(dir, 'planner.pem');
  await writeFile(reviewPath, reviewKey.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  await writeFile(plannerPath, plannerKey.privateKey.export({ format: 'pem', type: 'pkcs8' }));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const env = () => ({
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.review123',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: reviewPath,
  CTR_PLANNER_APP_CLIENT_ID: 'planner456',
  CTR_PLANNER_APP_PRIVATE_KEY_PATH: plannerPath,
});

const response = (items: unknown, cursor?: string, status = 200) =>
  new Response(JSON.stringify(items), {
    status,
    ...(cursor
      ? {
          headers: {
            link: `<https://api.github.com/app/hook/deliveries?cursor=${cursor}&per_page=100>; rel="next"`,
          },
        }
      : {}),
  });

const record = (id: number, status_code: number, redelivery: boolean) => ({
  id,
  delivered_at: `2026-01-0${(id % 8) + 1}T00:00:00Z`,
  status_code,
  redelivery,
  payload: `must not escape: ${id}`,
  extra: 'must not escape',
});

function pageTransport(pages: readonly Response[]) {
  let index = 0;
  const transport = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) => pages[index++]!,
  );
  return { transport, calls: () => index };
}

describe('delivery listing to reconciliation status shape', () => {
  it('projects overlapping pages independently for both app identities, including zero and success boundaries', async () => {
    const byApp: Record<App, ReturnType<typeof pageTransport>> = {
      review: pageTransport([
        response([record(7, 0, false), record(8, 199, true)], 'review-next'),
        response([record(8, 200, false), record(9, 299, true)]),
      ]),
      planner: pageTransport([
        response([record(7, 201, true), record(8, 599, false)], 'planner-next'),
        response([record(8, 200, true), record(9, 200, false)]),
      ]),
    };

    const review = await listInternal('review', env(), byApp.review.transport);
    const planner = await listInternal('planner', env(), byApp.planner.transport);

    expect(review).toEqual([
      { id: 7, deliveredAt: '2026-01-08T00:00:00Z', statusCode: 0, redelivery: false },
      { id: 8, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 199, redelivery: true },
      { id: 8, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 200, redelivery: false },
      { id: 9, deliveredAt: '2026-01-02T00:00:00Z', statusCode: 299, redelivery: true },
    ]);
    expect(planner).toEqual([
      { id: 7, deliveredAt: '2026-01-08T00:00:00Z', statusCode: 201, redelivery: true },
      { id: 8, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 599, redelivery: false },
      { id: 8, deliveredAt: '2026-01-01T00:00:00Z', statusCode: 200, redelivery: true },
      { id: 9, deliveredAt: '2026-01-02T00:00:00Z', statusCode: 200, redelivery: false },
    ]);
    expect(byApp.review.calls()).toBe(2);
    expect(byApp.planner.calls()).toBe(2);
    expect(byApp.review.transport.mock.calls[0]?.[0].toString()).toContain('api.github.com');
    expect(byApp.planner.transport.mock.calls[0]?.[0].toString()).toContain('api.github.com');

    const success = (statusCode: number) => statusCode >= 200 && statusCode < 300;
    expect(review.map(({ statusCode }) => success(statusCode))).toEqual([false, false, true, true]);
    expect(planner.map(({ statusCode }) => success(statusCode))).toEqual([true, false, true, true]);
  });

  it('rejects a listing when page two fails, then permits a successful independent app read', async () => {
    const failedPages = pageTransport([
      response([record(20, 200, false)], 'review-next'),
      response({ message: 'synthetic unavailable' }, undefined, 503),
    ]);
    const otherApp = pageTransport([response([record(30, 0, true)])]);

    await expect(listInternal('review', env(), failedPages.transport)).rejects.toMatchObject({
      reason: 'http',
      status: 503,
    });
    expect(failedPages.calls()).toBe(2);
    await expect(listInternal('planner', env(), otherApp.transport)).resolves.toEqual([
      { id: 30, deliveredAt: '2026-01-07T00:00:00Z', statusCode: 0, redelivery: true },
    ]);
    expect(otherApp.calls()).toBe(1);
  });
});

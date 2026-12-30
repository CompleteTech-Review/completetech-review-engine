import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listInternal, listInternalWithCompleteness } from '../src/client.js';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let dir: string;
let privateKeyPath: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-delivery-completeness-'));
  privateKeyPath = join(dir, 'synthetic.pem');
  await writeFile(privateKeyPath, key.export({ format: 'pem', type: 'pkcs8' }));
});
afterAll(async () => {
  await rm(dir, { recursive: true });
});

const env = () => ({
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.synthetic123',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: privateKeyPath,
});
const entry = {
  id: 42,
  delivered_at: '2026-01-01T00:00:00Z',
  status_code: 200,
  redelivery: false,
  payload: 'PRIVATE_PAYLOAD',
};
const metadata = {
  id: 42,
  deliveredAt: '2026-01-01T00:00:00Z',
  statusCode: 200,
  redelivery: false,
};
const next = (cursor: string) =>
  `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=${cursor}>; rel="next"`;
const response = (link?: string) =>
  new Response(JSON.stringify([entry]), link ? { headers: { link } } : undefined);

describe('delivery listing completeness', () => {
  it('marks a short listing complete and returns only bounded metadata', async () => {
    const transport = vi.fn(async () => response());
    const result = await listInternalWithCompleteness('review', env(), transport);
    expect(result).toEqual({ deliveries: [metadata], complete: true });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_PAYLOAD');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('marks three pages incomplete when the validated final response advertises another page', async () => {
    let page = 0;
    const transport = vi.fn(async () => {
      page++;
      return response(page < 3 ? next(`page${page}`) : next('page4'));
    });
    const result = await listInternalWithCompleteness('review', env(), transport);
    expect(result).toEqual({ deliveries: [metadata, metadata, metadata], complete: false });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(result)).not.toMatch(/cursor|page4|PRIVATE_PAYLOAD/);
  });

  it('marks exactly three pages complete when the final response has no next cursor', async () => {
    let page = 0;
    const transport = vi.fn(async () => {
      page++;
      return response(page < 3 ? next(`page${page}`) : undefined);
    });
    const result = await listInternalWithCompleteness('review', env(), transport);
    expect(result).toEqual({ deliveries: [metadata, metadata, metadata], complete: true });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('retains duplicate IDs across pages', async () => {
    let page = 0;
    const transport = async () => {
      page++;
      return response(page === 1 ? next('repeatable') : undefined);
    };
    await expect(listInternalWithCompleteness('review', env(), transport)).resolves.toEqual({
      deliveries: [metadata, metadata],
      complete: true,
    });
  });

  it.each([
    ['invalid cursor', '<https://api.github.com/app/hook/deliveries?cursor=%25>; rel="next"'],
    ['repeated cursor', next('repeatable')],
  ])('rejects an %s without returning partial metadata', async (_label, link) => {
    const transport = vi.fn(async () => response(link));
    await expect(listInternalWithCompleteness('review', env(), transport)).rejects.toMatchObject({
      reason: 'response',
    });
    expect(transport).toHaveBeenCalledTimes(_label === 'repeated cursor' ? 2 : 1);
  });

  it('rejects a failed later page without returning earlier metadata', async () => {
    let page = 0;
    const transport = vi.fn(async () => {
      page++;
      return page === 1
        ? response(next('later'))
        : new Response('PRIVATE_PAYLOAD', { status: 503 });
    });
    await expect(listInternalWithCompleteness('review', env(), transport)).rejects.toMatchObject({
      reason: 'http',
      status: 503,
    });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('keeps the array API and shares its process-wide listing guard', async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: (value: Response) => void;
    const waiting = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const transport = vi.fn(async () => {
      started();
      return waiting;
    });
    const pending = listInternalWithCompleteness('review', env(), transport);
    await ready;
    await expect(listInternal('review', env(), transport)).rejects.toMatchObject({
      reason: 'busy',
    });
    release(response());
    await expect(pending).resolves.toEqual({ deliveries: [metadata], complete: true });
    await expect(listInternal('review', env(), async () => response())).resolves.toEqual([
      metadata,
    ]);
  });
});

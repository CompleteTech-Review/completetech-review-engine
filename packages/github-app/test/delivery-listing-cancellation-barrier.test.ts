import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeliveryError, listInternal, listInternalWithCompleteness } from '../src/client.js';

const reviewKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const plannerKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let dir: string;
let reviewKeyPath: string;
let plannerKeyPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ctr-delivery-cancel-barrier-'));
  reviewKeyPath = join(dir, 'review.pem');
  plannerKeyPath = join(dir, 'planner.pem');
  await writeFile(reviewKeyPath, reviewKey.export({ format: 'pem', type: 'pkcs8' }));
  await writeFile(plannerKeyPath, plannerKey.export({ format: 'pem', type: 'pkcs8' }));
});

afterAll(async () => {
  await rm(dir, { recursive: true });
});

const env = () => ({
  CTR_REVIEW_APP_CLIENT_ID: 'Iv1.syntheticReview',
  CTR_REVIEW_APP_PRIVATE_KEY_PATH: reviewKeyPath,
  CTR_PLANNER_APP_CLIENT_ID: 'Iv1.syntheticPlanner',
  CTR_PLANNER_APP_PRIVATE_KEY_PATH: plannerKeyPath,
});

const entry = (id = 42) => ({
  id,
  delivered_at: '2026-01-01T00:00:00Z',
  status_code: 200,
  redelivery: false,
  payload: 'PRIVATE_PAYLOAD',
});

const metadata = (id = 42) => ({
  id,
  deliveredAt: '2026-01-01T00:00:00Z',
  statusCode: 200,
  redelivery: false,
});

const next = (cursor: string) =>
  `<https://api.github.com/app/hook/deliveries?per_page=100&cursor=${cursor}>; rel="next"`;

const jsonResponse = (items: unknown[], link?: string) =>
  new Response(JSON.stringify(items), link ? { headers: { link } } : undefined);

function trackedResponse(items: unknown[], link?: string) {
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(JSON.stringify(items)));
      controller.close();
    },
    cancel,
  });
  const response = new Response(stream, link ? { headers: { link } } : undefined);
  return { response, cancel };
}

function hangingStreamResponse(options?: { chunk?: string; link?: string }) {
  const cancel = vi.fn();
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const encoder = new TextEncoder();
  let sentChunk = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (options?.chunk && !sentChunk) {
          sentChunk = true;
          controller.enqueue(encoder.encode(options.chunk));
          return;
        }
        started();
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  const response = new Response(
    stream,
    options?.link ? { headers: { link: options.link } } : undefined,
  );
  return { response, cancel, reading };
}

const methods = [
  {
    name: 'listInternal',
    call: (app: 'review' | 'planner', transport: typeof fetch, signal?: AbortSignal) =>
      listInternal(app, env(), transport, signal),
    expectSuccess: (id: number) => [metadata(id)],
  },
  {
    name: 'listInternalWithCompleteness',
    call: (app: 'review' | 'planner', transport: typeof fetch, signal?: AbortSignal) =>
      listInternalWithCompleteness(app, env(), transport, signal),
    expectSuccess: (id: number) => ({ deliveries: [metadata(id)], complete: true }),
  },
] as const;

describe.each(methods)('delivery listing cancellation barrier ($name)', (method) => {
  it('rejects a delayed successful response after abort, cancels its body, and does not follow a cursor', async () => {
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { response, cancel } = trackedResponse([entry(1)], next('page2'));
    const transport = vi.fn(async () => {
      started();
      await delayed;
      return response;
    });

    const pending = method.call('review', transport, controller.signal);
    await inFlight;
    controller.abort();
    release();

    await expect(pending).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DeliveryError &&
        error.reason === 'cancelled' &&
        !error.message.includes('PRIVATE_PAYLOAD'),
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(removeListener).toHaveBeenCalled();

    const cleanTransport = vi.fn(async () => jsonResponse([entry(99)]));
    await expect(method.call('planner', cleanTransport)).resolves.toEqual(method.expectSuccess(99));
    expect(cleanTransport).toHaveBeenCalledTimes(1);
  });

  it('rejects a delayed non-200 response after abort as cancelled and cancels its body', async () => {
    const controller = new AbortController();
    let started!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cancel = vi.fn();
    const transport = vi.fn(async () => {
      started();
      await delayed;
      return new Response(new ReadableStream({ cancel }), { status: 503 });
    });

    const pending = method.call('review', transport, controller.signal);
    await inFlight;
    controller.abort();
    release();

    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('stops a pending stream reader on abort, cleans up, and allows a clean request for the other app', async () => {
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const { response, cancel, reading } = hangingStreamResponse({
      chunk: `[${JSON.stringify(entry(1))}`,
      link: next('page2'),
    });
    const transport = vi.fn(async () => response);

    const pending = method.call('review', transport, controller.signal);
    await reading;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(removeListener).toHaveBeenCalled();

    const cleanTransport = vi.fn(async () => jsonResponse([entry(77)]));
    await expect(method.call('planner', cleanTransport)).resolves.toEqual(method.expectSuccess(77));
    expect(cleanTransport).toHaveBeenCalledTimes(1);
  });

  it('times out while reading page two without returning page one metadata or requesting page three', async () => {
    vi.useFakeTimers();
    try {
      const page2 = hangingStreamResponse({
        chunk: `[${JSON.stringify(entry(2))}`,
        link: next('page3'),
      });
      let page = 0;
      const transport = vi.fn(async () => {
        page++;
        return page === 1 ? jsonResponse([entry(1)], next('page2')) : page2.response;
      });

      const pending = method.call('review', transport);
      await page2.reading;
      const assertion = expect(pending).rejects.toMatchObject({ reason: 'timeout' });
      await vi.advanceTimersByTimeAsync(10000);
      await assertion;

      expect(page2.cancel).toHaveBeenCalledOnce();
      expect(transport).toHaveBeenCalledTimes(2);

      const cleanTransport = vi.fn(async () => jsonResponse([entry(88)]));
      await expect(method.call('planner', cleanTransport)).resolves.toEqual(
        method.expectSuccess(88),
      );
      expect(cleanTransport).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks cancellation before following a cursor after page one body completes', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode(JSON.stringify([entry(1)])));
        streamController.close();
      },
      cancel,
    });
    const response = new Response(stream);
    vi.spyOn(response.headers, 'get').mockImplementation((name) => {
      if (name.toLowerCase() === 'link') {
        controller.abort();
        return next('page2');
      }
      return null;
    });
    const transport = vi.fn(async () => response);

    await expect(method.call('review', transport, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('checks cancellation before releasing the final result shape', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode(JSON.stringify([entry(1)])));
        streamController.close();
      },
    });
    const response = new Response(stream);
    vi.spyOn(response.headers, 'get').mockImplementation((name) => {
      if (name.toLowerCase() === 'link') {
        controller.abort();
      }
      return null;
    });
    const transport = vi.fn(async () => response);

    await expect(method.call('review', transport, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('preserves the single active listing guard while a stream read is pending', async () => {
    const controller = new AbortController();
    const { response, cancel, reading } = hangingStreamResponse();
    const transport = vi.fn(async () => response);

    const pending = method.call('review', transport, controller.signal);
    await reading;

    await expect(listInternal('planner', env(), transport)).rejects.toMatchObject({
      reason: 'busy',
    });
    await expect(listInternalWithCompleteness('planner', env(), transport)).rejects.toMatchObject({
      reason: 'busy',
    });
    expect(transport).toHaveBeenCalledTimes(1);

    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();

    const cleanTransport = vi.fn(async () => jsonResponse([entry(55)]));
    await expect(method.call('planner', cleanTransport)).resolves.toEqual(method.expectSuccess(55));
    expect(cleanTransport).toHaveBeenCalledTimes(1);
  });
});

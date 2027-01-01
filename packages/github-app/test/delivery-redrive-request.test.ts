import { describe, expect, it, vi } from 'vitest';
import {
  createDeliveryRedriveSenderInternal,
  type DeliveryRedriveTransport,
} from '../src/delivery-redrive-request.js';

const syntheticToken = (app: 'review' | 'planner') =>
  app === 'review' ? 'synthetic.review.jwt' : 'synthetic.planner.jwt';

const acceptedResponse = (body: string | null = '{}') => new Response(body, { status: 202 });

describe('delivery redrive request sender', () => {
  it.each(['review', 'planner'] as const)(
    'sends one pinned POST request for %s without exposing the local claim ID',
    async (app) => {
      const claimId = 'local-claim-id-98765';
      const token = syntheticToken(app);
      const authorize = vi.fn(async (requestedApp: 'review' | 'planner', signal: AbortSignal) => {
        expect(requestedApp).toBe(app);
        expect(signal.aborted).toBe(false);
        return token;
      });
      const cancel = vi.fn(async () => {});
      const read = vi.fn();
      const body = new ReadableStream(
        {
          pull: read,
          cancel,
        },
        { highWaterMark: 0 },
      );
      const transport = vi.fn<DeliveryRedriveTransport>(async (url, init) => {
        const target = String(url);
        expect(target).toBe('https://api.github.com/app/hook/deliveries/42/attempts');
        expect(target).not.toContain(claimId);
        expect(init.method).toBe('POST');
        expect(init.redirect).toBe('manual');
        expect(init.body).toBeUndefined();
        expect(init.signal).toBeInstanceOf(AbortSignal);

        const headers = new Headers(init.headers);
        expect(headers.get('accept')).toBe('application/vnd.github+json');
        expect(headers.get('user-agent')).toBe('ctr-app-deliveries');
        expect(headers.get('authorization')).toBe(`Bearer ${token}`);
        expect(headers.get('x-github-api-version')).toBe('2026-03-10');
        for (const [name, value] of headers.entries()) {
          expect(name).not.toContain(claimId);
          expect(value).not.toContain(claimId);
        }
        return new Response(body, { status: 202 });
      });

      const sender = createDeliveryRedriveSenderInternal({ authorize, transport });
      const result = await sender.send(app, 42, claimId);

      expect(result).toBe('acknowledged');
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(transport).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('requires injected authorize and transport functions and bounded timeout', () => {
    const authorize = vi.fn(async () => 'synthetic.jwt');
    const transport = vi.fn<DeliveryRedriveTransport>(async () => acceptedResponse());

    expect(() =>
      createDeliveryRedriveSenderInternal({
        authorize: undefined as unknown as typeof authorize,
        transport,
      }),
    ).toThrow();
    expect(() =>
      createDeliveryRedriveSenderInternal({
        authorize,
        transport: undefined as unknown as typeof transport,
      }),
    ).toThrow();
    for (const timeoutMs of [0, -1, 1.5, Number.NaN, 10_001]) {
      expect(() =>
        createDeliveryRedriveSenderInternal({ authorize, transport, timeoutMs }),
      ).toThrow();
    }
  });

  it('validates app, positive delivery ID and local claim ID before authorization or transport', async () => {
    const authorize = vi.fn(async () => 'synthetic.jwt');
    const transport = vi.fn<DeliveryRedriveTransport>(async () => acceptedResponse());
    const sender = createDeliveryRedriveSenderInternal({ authorize, transport });

    for (const badApp of ['', 'other', 'REVIEW', null, undefined]) {
      expect(await sender.send(badApp as 'review', 7, 'claim-1')).toBe('unavailable');
    }
    for (const badId of [
      0,
      -1,
      -42,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(await sender.send('review', badId, 'claim-1')).toBe('unavailable');
    }
    for (const badClaimId of ['', ' claim-1', 'claim-1 ', 'claim 1', 'claim\t1', 'claim\n1']) {
      expect(await sender.send('review', 7, badClaimId)).toBe('unavailable');
    }

    expect(authorize).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('returns unavailable without calling transport when authorization fails or returns an invalid token', async () => {
    const transport = vi.fn<DeliveryRedriveTransport>(async () => acceptedResponse());
    const failingSender = createDeliveryRedriveSenderInternal({
      authorize: vi.fn(async () => {
        throw new Error('SECRET_AUTH_FAILURE');
      }),
      transport,
    });
    expect(await failingSender.send('review', 9, 'claim-9')).toBe('unavailable');

    for (const badToken of ['', 'has space', 'tok\r\nen', 'tok\n', 'x'.repeat(4097)]) {
      const sender = createDeliveryRedriveSenderInternal({
        authorize: vi.fn(async () => badToken),
        transport,
      });
      expect(await sender.send('planner', 9, 'claim-9')).toBe('unavailable');
    }

    expect(transport).not.toHaveBeenCalled();
  });

  it('maps unexpected statuses including redirects to unavailable without retrying or reading bodies', async () => {
    const infoSpy = vi.spyOn(console, 'info');
    const warnSpy = vi.spyOn(console, 'warn');
    const errorSpy = vi.spyOn(console, 'error');
    try {
      for (const status of [200, 201, 204, 301, 302, 307, 400, 401, 403, 404, 422, 429, 500, 502]) {
        const cancel = vi.fn(async () => {});
        const read = vi.fn();
        const stream =
          status === 204 ? null : new ReadableStream({ pull: read, cancel }, { highWaterMark: 0 });
        const authorize = vi.fn(async () => 'SECRET_TOKEN');
        const transport = vi.fn<DeliveryRedriveTransport>(
          async () => new Response(stream, { status }),
        );
        const sender = createDeliveryRedriveSenderInternal({ authorize, transport });

        expect(await sender.send('review', 12, 'claim-12')).toBe('unavailable');
        expect(authorize).toHaveBeenCalledTimes(1);
        expect(transport).toHaveBeenCalledTimes(1);
        if (stream) {
          expect(cancel).toHaveBeenCalledTimes(1);
          expect(read).not.toHaveBeenCalled();
        }
      }

      for (const spy of [infoSpy, warnSpy, errorSpy]) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('maps a rejected transport to unavailable without retrying or logging secrets', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    const warnSpy = vi.spyOn(console, 'warn');
    try {
      const transport = vi.fn<DeliveryRedriveTransport>(async () => {
        throw new Error('SECRET_BODY_AND_TOKEN');
      });
      const sender = createDeliveryRedriveSenderInternal({
        authorize: vi.fn(async () => 'SECRET_JWT'),
        transport,
      });

      expect(await sender.send('planner', 19, 'claim-19')).toBe('unavailable');
      expect(transport).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('does not authorize or send when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const authorize = vi.fn(async () => 'synthetic.jwt');
    const transport = vi.fn<DeliveryRedriveTransport>(async () => acceptedResponse());
    const sender = createDeliveryRedriveSenderInternal({
      authorize,
      transport,
      signal: controller.signal,
    });

    expect(await sender.send('review', 5, 'claim-5')).toBe('unavailable');
    expect(authorize).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('cancels an in-flight request and removes the abort listener', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const transport = vi.fn<DeliveryRedriveTransport>(
      async (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('SECRET_ABORT')), {
            once: true,
          });
          controller.abort();
        }),
    );
    const sender = createDeliveryRedriveSenderInternal({
      authorize: vi.fn(async () => 'synthetic.jwt'),
      transport,
      signal: controller.signal,
    });

    expect(await sender.send('review', 6, 'claim-6')).toBe('unavailable');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalled();
  });

  it('bounds the wait with a timeout and resolves unavailable without retrying', async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      const transport = vi.fn<DeliveryRedriveTransport>(
        async (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(new Error('SECRET_TIMEOUT'));
              },
              { once: true },
            );
          }),
      );
      const sender = createDeliveryRedriveSenderInternal({
        authorize: vi.fn(async () => 'synthetic.jwt'),
        transport,
        timeoutMs: 250,
      });

      const pending = sender.send('planner', 8, 'claim-8');
      await vi.advanceTimersByTimeAsync(250);

      expect(await pending).toBe('unavailable');
      expect(aborted).toBe(true);
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds authorization that ignores abort signals without calling transport', async () => {
    vi.useFakeTimers();
    try {
      const transport = vi.fn<DeliveryRedriveTransport>(async () => acceptedResponse());
      const sender = createDeliveryRedriveSenderInternal({
        authorize: vi.fn(() => new Promise<string>(() => {})),
        transport,
        timeoutMs: 100,
      });

      const pending = sender.send('review', 11, 'claim-11');
      await vi.advanceTimersByTimeAsync(100);

      expect(await pending).toBe('unavailable');
      expect(transport).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

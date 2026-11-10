import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readServingPage } from './support/serving';

// A loopback server owned by this file, bound to 127.0.0.1 and closed after the tests. It stands in for
// the started app, so the body timing can be controlled exactly. It never reaches the host app.

const PAGE = 'Reviews that show their evidence.';

let server: Server;
let origin = '';
const sockets = new Set<ServerResponse>();
let requests = 0;

/** The response handler for the next request. Each test sets it before making a request. */
let handle: (res: ServerResponse, index: number) => void = (res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(PAGE);
};

beforeAll(async () => {
  server = createServer((req, res) => {
    requests += 1;
    sockets.add(res);
    res.on('close', () => sockets.delete(res));
    handle(res, requests);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  for (const res of sockets) {
    res.destroy();
  }
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function reset(next: (res: ServerResponse, index: number) => void): void {
  requests = 0;
  handle = next;
}

describe('reading a served page', () => {
  it('retries a body that stalls past the attempt timer, then reads the page from the next attempt', async () => {
    reset((res, index) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      if (index === 1) {
        // Headers at once, the body only after the attempt timer has run out.
        res.write('Reviews that show ');
        setTimeout(() => {
          if (!res.destroyed) {
            res.end('their evidence.');
          }
        }, 2_500);
      } else {
        res.end(PAGE);
      }
    });
    const page = await readServingPage(origin, {
      deadlineAt: Date.now() + 15_000,
      attemptMs: 1_000,
    });
    expect(page.status).toBe(200);
    expect(page.body).toBe(PAGE);
    expect(requests).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it('returns the status and the whole body of a prompt response', async () => {
    reset((res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(PAGE);
    });
    await expect(
      readServingPage(origin, { deadlineAt: Date.now() + 5_000, attemptMs: 1_000 }),
    ).resolves.toEqual({ status: 200, body: PAGE });
    expect(requests).toBe(1);
  });

  it('returns a non-200 status without retrying it', async () => {
    reset((res) => {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('down');
    });
    await expect(
      readServingPage(origin, { deadlineAt: Date.now() + 5_000, attemptMs: 1_000 }),
    ).resolves.toEqual({ status: 503, body: 'down' });
    expect(requests).toBe(1);
  });

  it('keeps retrying a body that never completes until the deadline, then fails with the last error', async () => {
    reset((res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('Reviews');
      // The body is never ended: each attempt stalls until its own timer runs out.
    });
    const started = Date.now();
    // The rejection must be the last attempt's own timeout, not a wrapper or an unrelated error.
    const failure = await readServingPage(origin, {
      deadlineAt: Date.now() + 1_500,
      attemptMs: 500,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(
      (failure as { name?: string } | undefined)?.name,
      'the last attempt did not end by its own timeout',
    ).toBe('TimeoutError');
    expect(requests, 'a stalled body was not retried').toBeGreaterThan(1);
    expect(Date.now() - started).toBeLessThan(4_000);
  }, 15_000);

  it('stops at once when the hook reports the process has gone, without a request', async () => {
    reset((res) => {
      res.end(PAGE);
    });
    await expect(
      readServingPage(origin, {
        deadlineAt: Date.now() + 5_000,
        attemptMs: 1_000,
        beforeAttempt: () => {
          throw new Error('process exited with code 1 before it responded');
        },
      }),
    ).rejects.toThrow('process exited with code 1');
    expect(requests).toBe(0);
  });
});

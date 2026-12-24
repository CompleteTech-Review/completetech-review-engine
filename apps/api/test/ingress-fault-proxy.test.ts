import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { proxyService } from './support/ingress-fault-proxy.js';

describe('owned queue fault proxy boundary', () => {
  it('rejects client-selected targets while forwarding root JSON RPC to the fixed owned upstream', async () => {
    let upstreamRequests = 0;
    const upstream = createServer((request, response) => {
      upstreamRequests++;
      request.resume();
      response.end('{}');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const proxy = await proxyService(origin, 'delay-first-eight');
    const send = (path: string) =>
      new Promise<number>((resolve, reject) => {
        const request = httpRequest(proxy.endpoint, { method: 'POST', path }, (reply) => {
          reply.resume();
          reply.once('end', () => resolve(reply.statusCode ?? 0));
        });
        request.once('error', reject);
        request.end('{}');
      });
    try {
      expect(await send(`${origin}/other-authority`)).toBe(400);
      expect(await send(`//127.0.0.1:${(upstream.address() as AddressInfo).port}/other`)).toBe(400);
      expect(await send('/other-path')).toBe(400);
      expect(upstreamRequests).toBe(0);
      expect(await send('/')).toBe(200);
      expect(upstreamRequests).toBe(1);
    } finally {
      await proxy.close();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  endpoint,
  ingressIntegrationEnabled as enabled,
  useIngressFixture,
} from './support/durable-ingress-fixture.js';
import { proxyService } from './support/ingress-fault-proxy.js';
import { exerciseReference } from './support/ingress-reference.js';

describe.skipIf(!enabled)('joined signed HTTP / owned PostgreSQL / supported local SQS', () => {
  const fixture = useIngressFixture();

  it('absorbs a finite real SQS response latency episode while accepting every unchanged engineering reference offer', async () => {
    const proxy = await proxyService(endpoint!, 'delay-first-eight');
    fixture.cleanups.push(() => proxy.close());
    await exerciseReference(fixture, proxy.endpoint, 'finite-send-latency', proxy.stats);
    expect(proxy.stats().delayedResponses).toBe(8);
  }, 130_000);
});

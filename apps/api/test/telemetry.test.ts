import { get } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { RuntimeMeasurements } from '@ctr/observability';
import { registerApiTelemetry } from '../src/telemetry.js';

describe('API telemetry privacy boundary', () => {
  it('observes actual route categories and completions without passing raw targets', async () => {
    const observations: unknown[] = [];
    const measurements = {
      beginHttp(route, method) {
        observations.push({ route, method });
        return {
          finish(status, outcome) {
            observations.push({ status, outcome });
          },
        };
      },
      beginExecution() {
        throw new Error('unexpected execution measurement');
      },
    } satisfies RuntimeMeasurements;
    const app = Fastify({ logger: false });
    registerApiTelemetry(app, measurements);
    app.get('/healthz', async () => ({ status: 'ok' }));
    app.get('/readyz', async () => ({ status: 'ready' }));
    app.post('/github/webhooks/:app', async (_request, reply) => reply.code(202).send());
    try {
      await app.inject({ method: 'GET', url: '/healthz?credential=private_canary' });
      await app.inject({ method: 'GET', url: '/readyz' });
      await app.inject({ method: 'POST', url: '/github/webhooks/review' });
      await app.inject({ method: 'POST', url: '/github/webhooks/planner' });
      await app.inject({ method: 'POST', url: '/github/webhooks/private_canary' });
      await app.inject({ method: 'GET', url: '/private_canary?credential=private_canary' });
      expect(observations).toEqual([
        { route: 'health', method: 'GET' },
        { status: 200, outcome: undefined },
        { route: 'readiness', method: 'GET' },
        { status: 200, outcome: undefined },
        { route: 'webhook_review', method: 'POST' },
        { status: 202, outcome: undefined },
        { route: 'webhook_planner', method: 'POST' },
        { status: 202, outcome: undefined },
        { route: 'other', method: 'POST' },
        { status: 202, outcome: undefined },
        { route: 'other', method: 'GET' },
        { status: 404, outcome: undefined },
      ]);
      expect(JSON.stringify(observations)).not.toContain('private_canary');
    } finally {
      await app.close();
    }
  });
  it('counts a disconnected request once without inventing a response status', async () => {
    const observations: { status: number | undefined; outcome: string | undefined }[] = [];
    let enter: () => void = () => undefined;
    let disconnect: () => void = () => undefined;
    let release: () => void = () => undefined;
    const responseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const disconnected = new Promise<void>((resolve) => {
      disconnect = resolve;
    });
    const app = Fastify({ logger: false });
    registerApiTelemetry(app, {
      beginHttp() {
        let finished = false;
        return {
          finish(status, outcome) {
            if (finished) return;
            finished = true;
            observations.push({ status, outcome });
            disconnect();
          },
        };
      },
      beginExecution() {
        throw new Error('unexpected execution measurement');
      },
    });
    app.get('/slow', async () => {
      enter();
      await responseGate;
      return {};
    });
    try {
      const url = await app.listen({ host: '127.0.0.1', port: 0 });
      const request = get(`${url}/slow`);
      request.on('error', () => undefined);
      await entered;
      // A delayed client must not let the handler complete before disconnection.
      await setTimeout(60);
      request.destroy();
      await disconnected;
      release();
      await setTimeout(50);
      expect(observations).toEqual([{ status: undefined, outcome: 'aborted' }]);
    } finally {
      release();
      await app.close();
    }
  });
});

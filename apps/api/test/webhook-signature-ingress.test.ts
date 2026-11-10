import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { parseConfig, type RuntimeConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import { registerWebhookIngress } from '../src/webhook-ingress.js';

/**
 * Route-level signature checks for both webhook apps. Requests run through the real
 * `buildApp` with the configuration parsed from environment-style values, so the
 * secret mapping in `app.ts` is exercised. The HMAC is computed here with node:crypto
 * directly, independent of the verifier under test.
 */

const REVIEW_CURRENT = 'review-current-secret-0001';
const REVIEW_PREVIOUS = 'review-previous-secret-0002';
const PLANNER_CURRENT = 'planner-current-secret-0003';
const PLANNER_PREVIOUS = 'planner-previous-secret-0004';
const RETIRED = 'retired-secret-never-configured-9';

const UNAVAILABLE = {
  error: 'webhook_unavailable',
  message: 'Webhook acceptance is not available yet',
};
const INVALID_SIGNATURE = {
  error: 'invalid_signature',
  message: 'Webhook signature is missing or invalid',
};
const JSON_TYPE = 'application/json';
const REVIEW = '/github/webhooks/review';
const PLANNER = '/github/webhooks/planner';
const BODY = Buffer.from('{"action":"opened","repository":{"name":"demo"}}');
const BODY_MARKER = 'BODY-MARKER-sig-3f9a';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function build(
  env: Record<string, string> = {},
  logStream?: { write(chunk: string): void },
): FastifyInstance {
  const config: RuntimeConfig = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', ...env });
  const app = buildApp(logStream === undefined ? { config } : { config, logStream });
  apps.push(app);
  return app;
}

const BOTH_APPS_CONFIGURED: Record<string, string> = {
  GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
  GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS,
  GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_CURRENT,
  GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS: PLANNER_PREVIOUS,
};

function sign(key: string, body: Buffer | string = BODY): string {
  return `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
}

function post(
  app: FastifyInstance,
  url: string,
  payload: Buffer | string,
  signature: string | undefined,
  contentType = JSON_TYPE,
) {
  const headers: Record<string, string> = { 'content-type': contentType };
  if (signature !== undefined) {
    headers['x-hub-signature-256'] = signature;
  }
  return app.inject({ method: 'POST', url, headers, payload });
}

describe('review route: signature outcomes', () => {
  it('answers 503 for a valid signature from the current secret, never a success', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const res = await post(app, REVIEW, BODY, sign(REVIEW_CURRENT));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual(UNAVAILABLE);
  });

  it('answers 503 for a valid signature from the previous secret during rotation', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const res = await post(app, REVIEW, BODY, sign(REVIEW_PREVIOUS));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual(UNAVAILABLE);
  });

  it('answers 401 with a fixed body for a signature from an unconfigured key', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const presented = sign(RETIRED);
    const res = await post(app, REVIEW, `{"marker":"${BODY_MARKER}"}`, presented);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID_SIGNATURE);
    expect(res.body).not.toContain(BODY_MARKER);
    expect(res.body).not.toContain(presented.slice('sha256='.length));
    for (const secret of [REVIEW_CURRENT, REVIEW_PREVIOUS, RETIRED]) {
      expect(res.body).not.toContain(secret);
    }
  });

  it('answers 401 when the signature header is missing', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const res = await post(app, REVIEW, BODY, undefined);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID_SIGNATURE);
  });

  it('answers 401 for a SHA-1 signature, which is never accepted', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const legacy = createHmac('sha1', REVIEW_CURRENT).update(BODY).digest('hex');
    const res = await post(app, REVIEW, BODY, `sha1=${legacy}`);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID_SIGNATURE);
  });

  it.each([
    ['an uppercase digest', (s: string) => `sha256=${s.slice(7).toUpperCase()}`],
    ['a truncated digest', (s: string) => s.slice(0, -2)],
    ['a bare digest', (s: string) => s.slice(7)],
    ['an empty value', () => ''],
    ['the prefix alone', () => 'sha256='],
  ])('answers 401 for %s', async (_label, mangle) => {
    const app = build(BOTH_APPS_CONFIGURED);
    const valid = sign(REVIEW_CURRENT);
    const res = await post(app, REVIEW, BODY, mangle(valid));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID_SIGNATURE);
  });

  it('answers 401 when the body is changed by one byte after signing', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const tampered = Buffer.from(BODY.toString('utf8').replace('opened', 'openee'));
    const res = await post(app, REVIEW, tampered, sign(REVIEW_CURRENT));
    expect(res.statusCode).toBe(401);
  });

  it('answers 503 for a valid signature over an empty body and 401 for a wrong one', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const empty = Buffer.alloc(0);
    expect((await post(app, REVIEW, empty, sign(REVIEW_CURRENT, empty))).statusCode).toBe(503);
    expect((await post(app, REVIEW, empty, sign(REVIEW_CURRENT, BODY))).statusCode).toBe(401);
  });

  it('verifies the exact bytes of invalid UTF-8, BOM and CRLF bodies', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const invalidUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x80, 0x7d]);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{\r\n"a":1\r\n}')]);
    expect(
      (await post(app, REVIEW, invalidUtf8, sign(REVIEW_CURRENT, invalidUtf8))).statusCode,
    ).toBe(503);
    expect((await post(app, REVIEW, bom, sign(REVIEW_CURRENT, bom))).statusCode).toBe(503);
    // Signing the same text without its byte order mark must fail.
    expect((await post(app, REVIEW, bom, sign(REVIEW_CURRENT, bom.subarray(3)))).statusCode).toBe(
      401,
    );
  });

  it('verifies the body as sent, whitespace included, not a re-serialized form', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const pretty = Buffer.from('{\n  "action": "opened",\n  "repository": {"name": "demo"}\n}\n');
    const compact = Buffer.from(JSON.stringify(JSON.parse(pretty.toString('utf8'))));
    expect((await post(app, REVIEW, pretty, sign(REVIEW_CURRENT, pretty))).statusCode).toBe(503);
    expect((await post(app, REVIEW, pretty, sign(REVIEW_CURRENT, compact))).statusCode).toBe(401);
  });

  it('verifies a form-urlencoded body with its own content type', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const form = Buffer.from('payload=%7B%22action%22%3A%22opened%22%7D');
    const ok = await post(
      app,
      REVIEW,
      form,
      sign(REVIEW_CURRENT, form),
      'application/x-www-form-urlencoded',
    );
    expect(ok.statusCode).toBe(503);
    const wrong = await post(
      app,
      REVIEW,
      form,
      sign(REVIEW_CURRENT, BODY),
      'application/x-www-form-urlencoded',
    );
    expect(wrong.statusCode).toBe(401);
  });

  it('rejects a duplicated signature header on the wire, even when both copies are valid', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const port = await listen(app);
    const valid = sign(REVIEW_CURRENT);
    const single = await sendWithHeaders(port, REVIEW, [valid]);
    const duplicated = await sendWithHeaders(port, REVIEW, [valid, valid]);
    expect(single.statusCode).toBe(503);
    expect(duplicated.statusCode).toBe(401);
    expect(duplicated.body).not.toContain(valid.slice('sha256='.length));
  });
});

describe('planner route: separate secrets, no fallback to review', () => {
  it('answers 503 for a valid signature from the planner current and previous secrets', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    expect((await post(app, PLANNER, BODY, sign(PLANNER_CURRENT))).statusCode).toBe(503);
    expect((await post(app, PLANNER, BODY, sign(PLANNER_PREVIOUS))).statusCode).toBe(503);
  });

  it('answers 401 for a review-signed body on the planner route, and the reverse', async () => {
    const app = build(BOTH_APPS_CONFIGURED);
    const reviewSigned = await post(app, PLANNER, BODY, sign(REVIEW_CURRENT));
    const reviewPrevious = await post(app, PLANNER, BODY, sign(REVIEW_PREVIOUS));
    const plannerSigned = await post(app, REVIEW, BODY, sign(PLANNER_CURRENT));
    expect(reviewSigned.statusCode).toBe(401);
    expect(reviewPrevious.statusCode).toBe(401);
    expect(plannerSigned.statusCode).toBe(401);
  });

  it('answers 503 on an unconfigured planner route even with a review-signed body', async () => {
    const app = build({
      GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT,
      GITHUB_WEBHOOK_SECRET_PREVIOUS: REVIEW_PREVIOUS,
    });
    // Only a fallback to the review key would turn these into 401s.
    expect((await post(app, PLANNER, BODY, sign(REVIEW_CURRENT))).statusCode).toBe(503);
    expect((await post(app, PLANNER, BODY, sign(RETIRED))).statusCode).toBe(503);
    expect((await post(app, PLANNER, BODY, undefined)).statusCode).toBe(503);
  });

  it('answers 503 on an unconfigured review route even with a planner-signed body', async () => {
    const app = build({
      GITHUB_PLANNER_WEBHOOK_SECRET: PLANNER_CURRENT,
    });
    expect((await post(app, REVIEW, BODY, sign(PLANNER_CURRENT))).statusCode).toBe(503);
    expect((await post(app, REVIEW, BODY, sign(RETIRED))).statusCode).toBe(503);
  });
});

describe('secret configuration at the route', () => {
  it('keeps each route unavailable with no secret, whatever the signature', async () => {
    const app = build();
    expect((await post(app, REVIEW, BODY, sign(REVIEW_CURRENT))).statusCode).toBe(503);
    expect((await post(app, REVIEW, BODY, sign(RETIRED))).statusCode).toBe(503);
    expect((await post(app, REVIEW, BODY, undefined)).statusCode).toBe(503);
    expect((await post(app, PLANNER, BODY, undefined)).statusCode).toBe(503);
  });

  it('stops accepting the previous secret once it is removed from configuration', async () => {
    const rotated = build({ GITHUB_WEBHOOK_SECRET: REVIEW_CURRENT });
    expect((await post(rotated, REVIEW, BODY, sign(REVIEW_CURRENT))).statusCode).toBe(503);
    expect((await post(rotated, REVIEW, BODY, sign(REVIEW_PREVIOUS))).statusCode).toBe(401);
  });

  it('accepts only the new secret after the current secret is replaced', async () => {
    const replaced = build({ GITHUB_WEBHOOK_SECRET: REVIEW_PREVIOUS });
    expect((await post(replaced, REVIEW, BODY, sign(REVIEW_PREVIOUS))).statusCode).toBe(503);
    expect((await post(replaced, REVIEW, BODY, sign(REVIEW_CURRENT))).statusCode).toBe(401);
  });
});

describe('ingress invariant without parseConfig', () => {
  /**
   * `parseConfig` already refuses a previous secret without a current one. This calls the
   * exported registration directly, so the ingress must enforce the same rule on its own.
   */
  it('stays unavailable when only a previous review secret is passed', async () => {
    const app = Fastify({ logger: false });
    apps.push(app);
    registerWebhookIngress(app, {
      secrets: {
        review: { current: undefined, previous: REVIEW_PREVIOUS },
        planner: { current: undefined, previous: undefined },
      },
    });
    // A wrong signature must be 503, not 401: the previous key must not make the route verifiable.
    // An implementation that verifies with the previous key alone would answer 401 here.
    expect((await post(app, REVIEW, BODY, sign(RETIRED))).statusCode).toBe(503);
    expect((await post(app, REVIEW, BODY, undefined)).statusCode).toBe(503);
    expect((await post(app, REVIEW, BODY, sign(REVIEW_PREVIOUS))).statusCode).toBe(503);
  });
});

describe('signature outcomes never reach the logs', () => {
  it('logs a rejected signature and a valid one without the body, header, or any secret', async () => {
    const chunks: string[] = [];
    const app = build(
      { ...BOTH_APPS_CONFIGURED, LOG_LEVEL: 'trace' },
      { write: (chunk: string) => void chunks.push(chunk) },
    );
    const bodyWithMarker = Buffer.from(`{"marker":"${BODY_MARKER}"}`);
    const bad = sign(RETIRED, bodyWithMarker);
    const good = sign(REVIEW_CURRENT, bodyWithMarker);

    const rejected = await post(app, REVIEW, bodyWithMarker, bad);
    const accepted = await post(app, REVIEW, bodyWithMarker, good);
    const missing = await post(app, PLANNER, bodyWithMarker, undefined);
    expect([rejected.statusCode, accepted.statusCode, missing.statusCode]).toEqual([401, 503, 401]);

    const logged = chunks.join('');
    expect(logged).toContain('webhook signature rejected');
    expect(logged).not.toContain(BODY_MARKER);
    for (const value of [
      bad,
      good,
      REVIEW_CURRENT,
      REVIEW_PREVIOUS,
      PLANNER_CURRENT,
      PLANNER_PREVIOUS,
      RETIRED,
    ]) {
      expect(logged).not.toContain(value);
    }
  });
});

async function listen(app: FastifyInstance): Promise<number> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as AddressInfo).port;
}

interface RawResponse {
  statusCode: number;
  body: string;
}

/**
 * Sends the header lines verbatim, so Node's own joining of repeated headers is exercised.
 * `inject` would pass duplicates through as an array and skip that step.
 */
function sendWithHeaders(port: number, path: string, signatures: string[]): Promise<RawResponse> {
  const body = BODY;
  const headerLines = signatures.map((value) => `X-Hub-Signature-256: ${value}\r\n`).join('');
  const head =
    `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: ${JSON_TYPE}\r\n` +
    `Content-Length: ${body.length}\r\n${headerLines}Connection: close\r\n\r\n`;
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const [head2, ...rest] = text.split('\r\n\r\n');
      const statusLine = head2?.split('\r\n', 1)[0] ?? '';
      resolve({ statusCode: Number(statusLine.split(' ')[1]), body: rest.join('\r\n\r\n') });
    });
    socket.write(head);
    socket.write(body);
    socket.end();
  });
}

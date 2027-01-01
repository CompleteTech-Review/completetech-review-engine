import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  RECONCILER_SIGNATURE_HEADER,
  type ReconcilerIntakeOutcome,
} from '../src/reconciler-intake.js';
import {
  LocalReconcilerOutbox,
  receiveReconcilerDeliveryLocally,
} from '../src/reconciler-local-outbox.js';
import {
  ACCEPTED_WEBHOOK_CONTENT_TYPES,
  MAX_WEBHOOK_PAYLOAD_BYTES,
} from '../src/webhook-ingress.js';

const RECONCILER_APP_IDENTITY = 'planning-reconciler-test-app';
const SYNTHETIC_CURRENT_KEY = 'synthetic-reconciler-current-key';
const SYNTHETIC_PREVIOUS_KEY = 'synthetic-reconciler-previous-key';
const SYNTHETIC_OTHER_APP_KEY = 'synthetic-other-app-key';
const SYNTHETIC_KEYS = [SYNTHETIC_CURRENT_KEY, SYNTHETIC_PREVIOUS_KEY] as const;
const TEST_ROUTE = '/__test__/reconciler-intake';
const MAX_ATTEMPTS = 3;

const apps: FastifyInstance[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function sign(body: Buffer, key = SYNTHETIC_CURRENT_KEY): string {
  return `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
}

interface HttpResponse {
  readonly statusCode: number;
  readonly body: Record<string, unknown>;
}

interface CapturedDelivery {
  readonly deliveryId: string;
  readonly body: Buffer;
  readonly outcome: ReconcilerIntakeOutcome;
}

async function createOutboxPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ctr-reconciler-http-proof-'));
  tempDirs.push(dir);
  return join(dir, 'outbox.sqlite');
}

async function createTestServer(outbox: LocalReconcilerOutbox) {
  const captured: CapturedDelivery[] = [];
  const app = Fastify();
  apps.push(app);

  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    for (const contentType of ACCEPTED_WEBHOOK_CONTENT_TYPES) {
      scope.addContentTypeParser(
        contentType,
        { parseAs: 'buffer', bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES },
        (_request, body, done) => {
          done(null, body);
        },
      );
    }

    scope.route({
      method: 'POST',
      url: TEST_ROUTE,
      bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES,
      handler: async (request, reply) => {
        const deliveryIdHeader = request.headers['x-github-delivery'];
        const deliveryId = typeof deliveryIdHeader === 'string' ? deliveryIdHeader : '';
        const rawBody = request.body as Buffer;
        const outcome = await receiveReconcilerDeliveryLocally({
          keys: SYNTHETIC_KEYS,
          body: rawBody,
          signature: request.headers[RECONCILER_SIGNATURE_HEADER],
          appIdentity: RECONCILER_APP_IDENTITY,
          deliveryId,
          outbox,
          limits: { maxAttempts: MAX_ATTEMPTS },
        });
        captured.push({ deliveryId, body: Buffer.from(rawBody), outcome });
        if (outcome.kind === 'rejected') {
          return reply.code(401).send(outcome);
        }
        if (outcome.kind === 'duplicate') {
          return reply.code(200).send(outcome);
        }
        if (outcome.kind === 'dead-letter') {
          return reply.code(503).send(outcome);
        }
        return reply.code(202).send(outcome);
      },
    });
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as AddressInfo;
  return { port, captured };
}

function postRaw(
  port: number,
  body: Buffer,
  headers: Record<string, string | string[] | undefined>,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string | string[]> = {
      'content-type': 'application/json',
      'content-length': String(body.length),
    };
    for (const [name, value] of Object.entries(headers)) {
      if (value !== undefined) {
        reqHeaders[name] = value;
      }
    }

    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: TEST_ROUTE,
        method: 'POST',
        headers: reqHeaders,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            statusCode: res.statusCode ?? 0,
            body: JSON.parse(text) as Record<string, unknown>,
          });
        });
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

describe('planning reconciler HTTP intake proof', () => {
  it('preserves exact non-ASCII UTF-8 bytes across HTTP parsing and outbox reopen', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port, captured } = await createTestServer(outbox);
    const rawBody = Buffer.from(
      '{"action":"project_item_updated","title":"Planificación — café 日本語 🚀"}',
      'utf8',
    );

    const response = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-non-ascii',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody),
    });

    expect(response).toEqual({
      statusCode: 202,
      body: { kind: 'enqueued', attempts: 1 },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.body.equals(rawBody)).toBe(true);
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      const pending = reopened.listPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.appIdentity).toBe(RECONCILER_APP_IDENTITY);
      expect(pending[0]?.deliveryId).toBe('delivery-non-ascii');
      expect(pending[0]?.body.equals(rawBody)).toBe(true);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('preserves exact whitespace, tabs, CRLF and LF line endings across HTTP parsing and reopen', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port, captured } = await createTestServer(outbox);
    const rawBody = Buffer.from(
      '  {\r\n\t"action" :  "project_item_updated",\n  "note": "keep   spacing\\tand\\nlines"\r\n}  \r\n',
      'utf8',
    );

    const response = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-whitespace-eol',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody),
    });

    expect(response).toEqual({
      statusCode: 202,
      body: { kind: 'enqueued', attempts: 1 },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.body.equals(rawBody)).toBe(true);
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      const pending = reopened.listPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.appIdentity).toBe(RECONCILER_APP_IDENTITY);
      expect(pending[0]?.deliveryId).toBe('delivery-whitespace-eol');
      expect(pending[0]?.body.equals(rawBody)).toBe(true);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('rejects a signature computed over differently serialized JSON without storing rows', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port } = await createTestServer(outbox);
    const wireBody = Buffer.from('{\r\n  "action": "project_item_updated",\r\n  "id": 42\r\n}\n');
    const reserializedBody = Buffer.from(JSON.stringify(JSON.parse(wireBody.toString('utf8'))));
    expect(wireBody.equals(reserializedBody)).toBe(false);

    const response = await postRaw(port, wireBody, {
      'x-github-delivery': 'delivery-reserialized-sig',
      [RECONCILER_SIGNATURE_HEADER]: sign(reserializedBody),
    });

    expect(response).toEqual({
      statusCode: 401,
      body: { kind: 'rejected' },
    });
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      expect(reopened.listPending()).toHaveLength(0);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('rejects missing, malformed, uppercase, duplicate, and wrong-key signatures without storing rows', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port } = await createTestServer(outbox);
    const rawBody = Buffer.from('{"action":"project_item_updated"}');
    const validSig = sign(rawBody);
    const uppercaseSig = `sha256=${validSig.slice('sha256='.length).toUpperCase()}`;

    const badSignatures: Array<{
      readonly deliveryId: string;
      readonly signature: string | string[] | undefined;
    }> = [
      { deliveryId: 'delivery-missing', signature: undefined },
      { deliveryId: 'delivery-malformed', signature: 'not-a-signature' },
      { deliveryId: 'delivery-short', signature: 'sha256=deadbeef' },
      { deliveryId: 'delivery-sha1', signature: `sha1=${validSig.slice('sha256='.length)}` },
      { deliveryId: 'delivery-uppercase', signature: uppercaseSig },
      { deliveryId: 'delivery-duplicate-header', signature: [validSig, validSig] },
      { deliveryId: 'delivery-wrong-key', signature: sign(rawBody, SYNTHETIC_OTHER_APP_KEY) },
    ];

    for (const testCase of badSignatures) {
      const response = await postRaw(port, rawBody, {
        'x-github-delivery': testCase.deliveryId,
        [RECONCILER_SIGNATURE_HEADER]: testCase.signature,
      });
      expect(response).toEqual({
        statusCode: 401,
        body: { kind: 'rejected' },
      });
    }
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      expect(reopened.listPending()).toHaveLength(0);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('enqueues distinct delivery IDs with identical bodies as separate scoped intents', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port } = await createTestServer(outbox);
    const rawBody = Buffer.from('{"action":"project_item_updated","shared":true}\n');
    const signature = sign(rawBody);

    const first = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-identical-a',
      [RECONCILER_SIGNATURE_HEADER]: signature,
    });
    const second = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-identical-b',
      [RECONCILER_SIGNATURE_HEADER]: signature,
    });

    expect(first).toEqual({ statusCode: 202, body: { kind: 'enqueued', attempts: 1 } });
    expect(second).toEqual({ statusCode: 202, body: { kind: 'enqueued', attempts: 1 } });
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      const pending = reopened.listPending();
      expect(pending).toHaveLength(2);
      expect(pending.map((row) => [row.appIdentity, row.deliveryId])).toEqual([
        [RECONCILER_APP_IDENTITY, 'delivery-identical-a'],
        [RECONCILER_APP_IDENTITY, 'delivery-identical-b'],
      ]);
      for (const row of pending) {
        expect(row.body.equals(rawBody)).toBe(true);
      }
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('deduplicates repeated valid requests for the same scoped identity including key rotation', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port } = await createTestServer(outbox);
    const rawBody = Buffer.from('{"action":"project_item_updated","seq":7}\r\n');

    const first = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-repeat-1',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody, SYNTHETIC_CURRENT_KEY),
    });
    const secondSameKey = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-repeat-1',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody, SYNTHETIC_CURRENT_KEY),
    });
    const thirdPreviousKey = await postRaw(port, rawBody, {
      'x-github-delivery': 'delivery-repeat-1',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody, SYNTHETIC_PREVIOUS_KEY),
    });

    expect(first).toEqual({ statusCode: 202, body: { kind: 'enqueued', attempts: 1 } });
    expect(secondSameKey).toEqual({ statusCode: 200, body: { kind: 'duplicate', attempts: 1 } });
    expect(thirdPreviousKey).toEqual({ statusCode: 200, body: { kind: 'duplicate', attempts: 1 } });
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      const pending = reopened.listPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.appIdentity).toBe(RECONCILER_APP_IDENTITY);
      expect(pending[0]?.deliveryId).toBe('delivery-repeat-1');
      expect(pending[0]?.body.equals(rawBody)).toBe(true);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });

  it('preserves exact application/x-www-form-urlencoded bytes across HTTP parsing and reopen', async () => {
    const outboxPath = await createOutboxPath();
    const outbox = new LocalReconcilerOutbox(outboxPath);
    const { port, captured } = await createTestServer(outbox);
    const rawBody = Buffer.from(
      'payload=%7B%22action%22%3A%22project_item_updated%22%2C%22label%22%3A%22caf%C3%A9%22%7D',
      'utf8',
    );

    const response = await postRaw(port, rawBody, {
      'content-type': 'application/x-www-form-urlencoded',
      'x-github-delivery': 'delivery-form-encoded',
      [RECONCILER_SIGNATURE_HEADER]: sign(rawBody),
    });

    expect(response).toEqual({
      statusCode: 202,
      body: { kind: 'enqueued', attempts: 1 },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.body.equals(rawBody)).toBe(true);
    outbox.close();

    const reopened = new LocalReconcilerOutbox(outboxPath);
    try {
      const pending = reopened.listPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.appIdentity).toBe(RECONCILER_APP_IDENTITY);
      expect(pending[0]?.deliveryId).toBe('delivery-form-encoded');
      expect(pending[0]?.body.equals(rawBody)).toBe(true);
      expect(reopened.listDeadLetters()).toHaveLength(0);
    } finally {
      reopened.close();
    }
  });
});

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { KMSClient } from '@aws-sdk/client-kms';
import { S3Client } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { createAwsEvidenceAdapters, EvidenceAdapterError } from '../src/aws.js';
import { MAX_ENVELOPE_BYTES } from '../src/envelope.js';

const keyId = 'arn:aws:kms:us-east-1:123456789012:key/11111111-1111-4111-8111-111111111111';
const secretReference =
  'arn:aws:secretsmanager:us-east-1:123456789012:secret:evidence/download-AbCdEf';
const binding = {
  purpose: 'ctr-evidence-v1',
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
};
const plaintextKey = Buffer.alloc(32, 7);
const wrappedKey = Buffer.from('opaque KMS ciphertext');

interface Request {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/x-amz-json-1.1' });
  response.end(JSON.stringify(value));
}

async function loopback(
  respond: (request: Request, response: ServerResponse) => void,
  run: (
    adapters: ReturnType<typeof createAwsEvidenceAdapters>,
    requests: Request[],
  ) => Promise<void>,
): Promise<void> {
  const requests: Request[] = [];
  const handlerErrors: unknown[] = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const captured = {
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(captured);
      respond(captured, response);
    } catch (error) {
      handlerErrors.push(error);
      response.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Owned test server did not listen');
  const adapters = createAwsEvidenceAdapters({
    region: 'us-east-1',
    bucket: 'ctr-evidence-test',
    keyId,
    localEndpoint: `http://127.0.0.1:${address.port}`,
  });
  try {
    await run(adapters, requests);
    expect(handlerErrors).toEqual([]);
  } finally {
    adapters.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

async function expectSafeFailure(
  operation: Promise<unknown>,
  reason: 'invalid' | 'unavailable' = 'unavailable',
) {
  const error = await operation.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(EvidenceAdapterError);
  expect(error).toMatchObject({ reason, message: `Evidence adapter ${reason}` });
  expect((error as Error).cause).toBeUndefined();
  expect((error as Error).message).not.toContain('TOP_SECRET');
}

describe('AWS evidence SDK adapters over owned loopback HTTP', () => {
  it('uses conditional S3 creation and returns complete bounded object bytes', async () => {
    const encrypted = Buffer.from('{"version":1,"ciphertext":"opaque"}');
    await loopback(
      (request, response) => {
        if (request.method === 'PUT') response.end();
        else {
          response.writeHead(200, { 'content-length': encrypted.byteLength });
          response.end(encrypted);
        }
      },
      async (adapters, requests) => {
        expect(await adapters.objects.putIfAbsent('tenants/a/artifact.json', encrypted)).toBe(
          'created',
        );
        expect(await adapters.objects.read('tenants/a/artifact.json')).toEqual(encrypted);
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ method: 'PUT', body: encrypted });
        expect(requests[0]!.path).toMatch(
          /^\/ctr-evidence-test\/tenants\/a\/artifact\.json(?:\?|$)/,
        );
        expect(requests[0]!.headers['if-none-match']).toBe('*');
        expect(requests[0]!.headers['content-type']).toBe('application/json');
        expect(requests[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=test\//);
        expect(requests[1]!.method).toBe('GET');
      },
    );
  });

  it('treats S3 412 as an existing immutable object and 404 as absent', async () => {
    await loopback(
      (request, response) => {
        response.writeHead(request.method === 'PUT' ? 412 : 404, {
          'content-type': 'application/xml',
        });
        response.end('<Error><Code>NoSuchKey</Code><Message>TOP_SECRET</Message></Error>');
      },
      async (adapters, requests) => {
        expect(await adapters.objects.putIfAbsent('key', Buffer.from('encrypted'))).toBe('exists');
        expect(await adapters.objects.read('missing')).toBeUndefined();
        expect(requests).toHaveLength(2);
      },
    );
  });

  it.each([409, 403, 500])(
    'does not retry or misreport S3 write status %s as an existing object',
    async (status) => {
      await loopback(
        (_request, response) => {
          response.writeHead(status, { 'content-type': 'application/xml' });
          response.end('<Error><Code>InternalError</Code><Message>TOP_SECRET</Message></Error>');
        },
        async (adapters, requests) => {
          await expectSafeFailure(adapters.objects.putIfAbsent('key', Buffer.from('encrypted')));
          expect(requests).toHaveLength(1);
        },
      );
    },
  );

  it('rejects oversized PUT bodies before sending any request', async () => {
    await loopback(
      (_request, response) => response.end(),
      async (adapters, requests) => {
        await expectSafeFailure(
          adapters.objects.putIfAbsent('key', Buffer.alloc(MAX_ENVELOPE_BYTES + 1)),
          'invalid',
        );
        expect(requests).toHaveLength(0);
      },
    );
  });

  it.each(['oversized', 'zero', 'missing', 'truncated'])(
    'rejects an S3 GET with %s content length',
    async (kind) => {
      await loopback(
        (_request, response) => {
          const headers: Record<string, string | number> = { connection: 'close' };
          if (kind !== 'missing')
            headers['content-length'] =
              kind === 'oversized' ? MAX_ENVELOPE_BYTES + 1 : kind === 'zero' ? 0 : 100;
          response.writeHead(200, headers);
          response.end(kind === 'zero' ? undefined : Buffer.from('x'));
        },
        async (adapters) => {
          await expectSafeFailure(adapters.objects.read('bad-length'));
        },
      );
    },
  );

  it('uses exact KMS key references and encryption context through the real SDK protocol', async () => {
    await loopback(
      (request, response) => {
        const target = request.headers['x-amz-target'];
        json(
          response,
          target === 'TrentService.GenerateDataKey'
            ? {
                KeyId: keyId,
                Plaintext: plaintextKey.toString('base64'),
                CiphertextBlob: wrappedKey.toString('base64'),
              }
            : { KeyId: keyId, Plaintext: plaintextKey.toString('base64') },
        );
      },
      async (adapters, requests) => {
        const generated = await adapters.keys.generate(binding);
        expect(Buffer.from(generated.plaintext)).toEqual(plaintextKey);
        expect(Buffer.from(generated.wrapped)).toEqual(wrappedKey);
        expect(generated.keyId).toBe(keyId);
        const unwrapped = await adapters.keys.unwrap(generated.wrapped, generated.keyId, binding);
        expect(Buffer.from(unwrapped)).toEqual(plaintextKey);
        expect(requests).toHaveLength(2);
        expect(requests.map((request) => request.headers['x-amz-target'])).toEqual([
          'TrentService.GenerateDataKey',
          'TrentService.Decrypt',
        ]);
        expect(JSON.parse(requests[0]!.body.toString())).toEqual({
          KeyId: keyId,
          KeySpec: 'AES_256',
          EncryptionContext: binding,
        });
        expect(JSON.parse(requests[1]!.body.toString())).toEqual({
          KeyId: keyId,
          CiphertextBlob: wrappedKey.toString('base64'),
          EncryptionContext: binding,
        });
        generated.plaintext.fill(0);
        unwrapped.fill(0);
      },
    );
  });

  it('refuses another KMS key reference before any network access', async () => {
    await loopback(
      (_request, response) => response.end(),
      async (adapters, requests) => {
        await expectSafeFailure(
          adapters.keys.unwrap(wrappedKey, keyId.replace('11111111', '22222222'), binding),
          'invalid',
        );
        expect(requests).toHaveLength(0);
      },
    );
  });

  it.each([
    'short-plaintext',
    'missing-plaintext',
    'wrong-key',
    'missing-wrapped',
    'empty-wrapped',
    'oversized-wrapped',
  ])('rejects malformed KMS GenerateDataKey output: %s', async (kind) => {
    await loopback(
      (_request, response) => {
        const body: Record<string, string> = {
          KeyId: kind === 'wrong-key' ? keyId.replace('11111111', '22222222') : keyId,
          Plaintext: (kind === 'short-plaintext' ? Buffer.alloc(31) : plaintextKey).toString(
            'base64',
          ),
          CiphertextBlob:
            kind === 'empty-wrapped'
              ? ''
              : (kind === 'oversized-wrapped' ? Buffer.alloc(8193) : wrappedKey).toString('base64'),
        };
        if (kind === 'missing-plaintext') delete body.Plaintext;
        if (kind === 'missing-wrapped') delete body.CiphertextBlob;
        json(response, body);
      },
      async (adapters) => {
        await expectSafeFailure(adapters.keys.generate(binding));
      },
    );
  });

  it.each(['short-plaintext', 'missing-plaintext', 'wrong-key'])(
    'rejects malformed KMS Decrypt output: %s',
    async (kind) => {
      await loopback(
        (_request, response) => {
          const body: Record<string, string> = {
            KeyId: kind === 'wrong-key' ? keyId.replace('11111111', '22222222') : keyId,
            Plaintext: (kind === 'short-plaintext' ? Buffer.alloc(31) : plaintextKey).toString(
              'base64',
            ),
          };
          if (kind === 'missing-plaintext') delete body.Plaintext;
          json(response, body);
        },
        async (adapters) => {
          await expectSafeFailure(adapters.keys.unwrap(wrappedKey, keyId, binding));
        },
      );
    },
  );

  it('does not expose KMS errors or retry failed key operations', async () => {
    await loopback(
      (_request, response) =>
        json(response, { __type: 'KMSInternalException', message: 'TOP_SECRET SDK error' }, 500),
      async (adapters, requests) => {
        await expectSafeFailure(adapters.keys.generate(binding));
        expect(requests).toHaveLength(1);
      },
    );
  });

  it('cancels an in-flight KMS HTTP request', async () => {
    let arrived!: () => void;
    const requestArrived = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await loopback(
      () => arrived(),
      async (adapters, requests) => {
        const controller = new AbortController();
        const operation = adapters.keys.generate(binding, controller.signal);
        await requestArrived;
        controller.abort(new Error('TOP_SECRET cancellation'));
        await expectSafeFailure(operation);
        expect(requests).toHaveLength(1);
      },
    );
  });

  it('cancels an S3 read after the real response body has begun streaming', async () => {
    let consumed!: () => void;
    const firstChunkConsumed = new Promise<void>((resolve) => {
      consumed = resolve;
    });
    await loopback(
      (_request, response) => {
        response.writeHead(200, { 'content-length': 100 });
        response.write(Buffer.from('x'));
      },
      async (adapters) => {
        const controller = new AbortController();
        type Body = AsyncIterable<Uint8Array>;
        const original = S3Client.prototype.send as unknown as (
          command: unknown,
          options: unknown,
        ) => Promise<{ Body: Body }>;
        // Observe actual stream consumption; keep the real HTTP body and iterator behavior.
        const spy = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async function (
          this: S3Client,
          command: unknown,
          options: unknown,
        ) {
          const result = await original.call(this, command, options);
          const iterate = result.Body[Symbol.asyncIterator].bind(result.Body);
          result.Body[Symbol.asyncIterator] = async function* () {
            const iterator = iterate();
            try {
              for (;;) {
                const chunk = await iterator.next();
                if (chunk.done) return;
                yield chunk.value;
                consumed();
              }
            } finally {
              await iterator.return?.();
            }
          };
          return result;
        } as unknown as S3Client['send']);
        let timer: NodeJS.Timeout | undefined;
        try {
          const operation = adapters.objects.read('partial', controller.signal);
          await firstChunkConsumed;
          controller.abort();
          await Promise.race([
            expectSafeFailure(operation),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('Owned stream did not cancel')), 1000);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
          spy.mockRestore();
        }
      },
    );
  });

  it.each(['generate', 'unwrap'] as const)(
    'wipes a %s key if aborted just after actual SDK deserialization',
    async (method) => {
      await loopback(
        (_request, response) =>
          json(response, {
            KeyId: keyId,
            Plaintext: plaintextKey.toString('base64'),
            CiphertextBlob: wrappedKey.toString('base64'),
          }),
        async (adapters, requests) => {
          const controller = new AbortController();
          let returnedKey: Uint8Array | undefined;
          const original = KMSClient.prototype.send as unknown as (
            command: unknown,
            options: unknown,
          ) => Promise<{ Plaintext?: Uint8Array }>;
          // Preserve the complete actual SDK request/response; insert abort only at its return boundary.
          const spy = vi.spyOn(KMSClient.prototype, 'send').mockImplementation(async function (
            this: KMSClient,
            command: unknown,
            options: unknown,
          ) {
            const result = await original.call(this, command, options);
            returnedKey = result.Plaintext;
            controller.abort();
            return result;
          } as unknown as KMSClient['send']);
          try {
            await expectSafeFailure(
              method === 'generate'
                ? adapters.keys.generate(binding, controller.signal)
                : adapters.keys.unwrap(wrappedKey, keyId, binding, controller.signal),
            );
            expect(requests).toHaveLength(1);
            expect(returnedKey?.byteLength).toBe(32);
            expect(returnedKey?.every((byte) => byte === 0)).toBe(true);
          } finally {
            spy.mockRestore();
          }
        },
      );
    },
  );

  it('fetches Secrets Manager values by reference and never accepts a literal secret', async () => {
    await loopback(
      (_request, response) =>
        json(response, { ARN: secretReference, SecretString: 'development-only-reference-value' }),
      async (adapters, requests) => {
        expect(await adapters.readSecret(secretReference)).toBe('development-only-reference-value');
        expect(requests[0]!.headers['x-amz-target']).toBe('secretsmanager.GetSecretValue');
        expect(JSON.parse(requests[0]!.body.toString())).toEqual({ SecretId: secretReference });
        await expectSafeFailure(adapters.readSecret('TOP_SECRET literal value'), 'invalid');
        expect(requests).toHaveLength(1);
      },
    );
  });

  it.each(['empty', 'oversized-unicode', 'binary', 'service-error'])(
    'rejects unavailable or malformed secret result: %s',
    async (kind) => {
      await loopback(
        (_request, response) => {
          if (kind === 'service-error')
            json(response, { __type: 'InternalServiceError', message: 'TOP_SECRET' }, 500);
          else
            json(
              response,
              kind === 'binary'
                ? { SecretBinary: 'VE9QX1NFQ1JFVA==' }
                : { SecretString: kind === 'empty' ? '' : 'é'.repeat(4097) },
            );
        },
        async (adapters) => {
          await expectSafeFailure(adapters.readSecret(secretReference));
        },
      );
    },
  );

  it('does not send any pre-aborted operation', async () => {
    await loopback(
      (_request, response) => response.end(),
      async (adapters, requests) => {
        const signal = AbortSignal.abort();
        for (const operation of [
          () => adapters.keys.generate(binding, signal),
          () => adapters.keys.unwrap(wrappedKey, keyId, binding, signal),
          () => adapters.objects.putIfAbsent('key', Buffer.from('encrypted'), signal),
          () => adapters.objects.read('key', signal),
          () => adapters.readSecret(secretReference, signal),
        ])
          await expectSafeFailure(operation());
        expect(requests).toHaveLength(0);
      },
    );
  });

  it.each([
    'https://127.0.0.1:4566',
    'http://localhost:4566',
    'http://127.0.0.1',
    'http://user:password@127.0.0.1:4566',
    'http://127.0.0.1:4566/other',
    'http://127.0.0.1:4566/?query=1',
    'http://169.254.169.254:4566',
  ])('rejects unsupported local endpoint %s', (localEndpoint) => {
    expect(() =>
      createAwsEvidenceAdapters({
        region: 'us-east-1',
        bucket: 'ctr-evidence-test',
        keyId,
        localEndpoint,
      }),
    ).toThrow('Evidence adapter invalid');
  });
});

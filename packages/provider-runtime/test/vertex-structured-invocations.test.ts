import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderRequest } from '@ctr/core';
import { z } from 'zod';
import { VertexAnthropicProviderAdapter } from '../src/index.js';

const MODEL = 'claude-sonnet-4-6';
const PROJECT = 'fictional-review-project';
const REGION = 'us-east5';
const RAW_SENTINEL = 'FICTIONAL_RAW_RESPONSE_SENTINEL';

const schema = z.object({
  verdict: z.enum(['approve', 'block']),
  evidence: z.array(
    z.object({
      label: z.string(),
      checks: z.array(z.object({ name: z.string(), passed: z.boolean() })),
    }),
  ),
});

const validOutput = {
  verdict: 'approve' as const,
  evidence: [
    { label: 'synthetic-boundary-review', checks: [{ name: 'schema-shape', passed: true }] },
  ],
};

function sendJson(response: ServerResponse, text: string): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      id: 'msg_fictional_structured_route',
      type: 'message',
      role: 'assistant',
      model: MODEL,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 3, output_tokens: 4 },
    }),
  );
}

function publicSurface(error: unknown): string {
  return [String(error), error instanceof Error ? error.message : '', JSON.stringify(error)].join(
    '\n',
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('Vertex Anthropic structured invocations (local transport fixture)', () => {
  it('sends the schema on the configured Vertex route and isolates invalid responses', async () => {
    let responseText = JSON.stringify({
      ...validOutput,
      evidence: [{ label: 'array-case', checks: [] }],
    });
    const received: Array<{ url: string; body: Record<string, unknown> }> = [];
    const handlerErrors: unknown[] = [];
    const server = createServer(async (request, response) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        received.push({
          url: `http://${request.headers.host}${request.url}`,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
        });
        sendJson(response, responseText);
      } catch (error) {
        handlerErrors.push(error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });

    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const nativeFetch = globalThis.fetch;
      const fetcher = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        expect(url).toBe(
          `https://${REGION}-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/${REGION}/publishers/anthropic/models/${MODEL}:rawPredict`,
        );
        expect(init?.method).toBe('POST');
        expect(init?.redirect).toBe('error');
        return nativeFetch(`${origin}/rawPredict`, init);
      });
      vi.stubGlobal('fetch', fetcher);
      const authorize = vi.fn(async () => {});
      const adapter = new VertexAnthropicProviderAdapter({
        project: PROJECT,
        region: REGION,
        accessToken: 'synthetic-vertex-token',
        authorize,
      });
      const request: ProviderRequest<z.infer<typeof schema>> = {
        model: MODEL,
        messages: [{ role: 'user', content: 'Fictional structured review request.' }],
        structuredOutput: { name: 'fictional_verdict', schema },
      };
      const expectedSchema = z.toJSONSchema(schema, {
        target: 'draft-7',
        io: 'output',
        cycles: 'throw',
        unrepresentable: 'throw',
      });

      const invalidFixtures = [
        {
          id: 'missing-required-property',
          text: JSON.stringify({ verdict: 'approve', evidence: [{ label: RAW_SENTINEL }] }),
        },
        {
          id: 'wrong-inner-array-scalar',
          text: JSON.stringify({
            ...validOutput,
            evidence: [{ label: RAW_SENTINEL, checks: [{ name: 'count', passed: 'yes' }] }],
          }),
        },
        { id: 'malformed-json', text: `{"verdict":"approve","evidence":[${RAW_SENTINEL}` },
      ];

      for (const fixture of invalidFixtures) {
        responseText = fixture.text;
        const callsBefore = fetcher.mock.calls.length;
        await expect(adapter.invoke(request)).rejects.toSatisfy((error: unknown) => {
          expect(error).toBeInstanceOf(ProviderError);
          expect(error).toMatchObject({ provider: 'vertex-anthropic', kind: 'output_invalid' });
          expect(publicSurface(error)).not.toContain(fixture.text);
          expect(publicSurface(error)).not.toContain(RAW_SENTINEL);
          return true;
        });
        expect(fetcher).toHaveBeenCalledTimes(callsBefore + 1);
      }

      const unencodableRequest: ProviderRequest<unknown> = {
        ...request,
        structuredOutput: { name: 'fictional_date', schema: z.date() },
      };
      const callsBeforeUnencodable = fetcher.mock.calls.length;
      const authBeforeUnencodable = authorize.mock.calls.length;
      await expect(adapter.invoke(unencodableRequest)).rejects.toMatchObject({
        provider: 'vertex-anthropic',
        kind: 'invalid_request',
      });
      expect(fetcher).toHaveBeenCalledTimes(callsBeforeUnencodable);
      expect(authorize).toHaveBeenCalledTimes(authBeforeUnencodable);

      responseText = JSON.stringify(validOutput);
      const result = await adapter.invoke(request);
      expect(result).toMatchObject({
        provider: 'vertex-anthropic',
        model: MODEL,
        output: validOutput,
      });
      expect(received).toHaveLength(4);
      for (const item of received) {
        expect(item.url).toBe('http://127.0.0.1:' + new URL(item.url).port + '/rawPredict');
        expect(item.body).toMatchObject({
          anthropic_version: 'vertex-2023-10-16',
          stream: false,
          output_config: { format: { type: 'json_schema', schema: expectedSchema } },
        });
        expect(item.body).not.toHaveProperty('model');
      }
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(authorize).toHaveBeenCalledTimes(4);
      expect(handlerErrors).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

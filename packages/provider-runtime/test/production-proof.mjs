import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

// Explicitly synthetic emitted-package protocol proof. No real terms record,
// commercial key, vendor endpoint request or registry health write occurs here.
const target = process.argv[2];
assert.ok(target, 'pass the production-only deployment directory');
const { AnthropicProviderAdapter, probeProviderCapabilities } = await import(
  pathToFileURL(resolve(target, 'dist/index.js')).href
);
const nativeFetch = globalThis.fetch;
const key = 'synthetic-commercial-api-key-production-proof';
const model = 'claude-sonnet-4-6';
let requests = 0;
let admissions = 0;
const failures = [];
const message = (text, streamed = false) => ({
  id: 'msg_synthetic',
  type: 'message',
  role: 'assistant',
  model,
  content: streamed ? [] : [{ type: 'text', text }],
  stop_reason: streamed ? null : 'end_turn',
  usage: { input_tokens: 2, output_tokens: streamed ? 0 : 3 },
});
// CR-only framing includes a final CR at EOF, which production must disambiguate
// without accepting an unterminated event.
const event = (type, data) => `event: ${type}\rdata: ${JSON.stringify({ type, ...data })}\r\r`;
const server = createServer((request, response) => {
  void (async () => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    requests += 1;
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/messages');
    assert.equal(request.headers['x-api-key'], key);
    assert.equal(request.headers['anthropic-version'], '2026-10-21');
    assert.equal(input.model, model);
    if (
      input.messages[0].content === 'synthetic-spend-cap' ||
      input.messages[0].content === 'synthetic-transient-rate-limit'
    ) {
      response.writeHead(429, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          error: {
            type: 'rate_limit_error',
            message: 'synthetic-private-provider-diagnostic',
            details: {
              error_code:
                input.messages[0].content === 'synthetic-spend-cap'
                  ? 'enforced_spend_limit_reached'
                  : 'unknown_transient_ramp',
            },
          },
        }),
      );
      return;
    }
    if (!input.stream) {
      assert.equal(input.output_config.format.type, 'json_schema');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(message('{"verdict":"ok"}')));
    } else {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (input.messages[0].content === 'synthetic-upfront-refusal') {
        response.end(
          event('message_start', { message: message('', true) }) +
            event('message_delta', {
              delta: { stop_reason: 'refusal' },
              usage: { output_tokens: 0 },
            }) +
            event('message_stop', {}),
        );
        return;
      }
      response.end(
        event('message_start', { message: message('', true) }) +
          event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
          event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
          event('content_block_stop', { index: 0 }) +
          event('message_delta', {
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 3 },
          }) +
          event('message_stop', {}),
      );
    }
  })().catch((error) => {
    failures.push(error);
    response.writeHead(500);
    response.end();
  });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
try {
  const port = server.address().port;
  globalThis.fetch = (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(options.redirect, 'error');
    return nativeFetch(`http://127.0.0.1:${port}/v1/messages`, options);
  };
  const adapter = new AnthropicProviderAdapter({
    apiKey: key,
    authorize: async () => {
      admissions += 1;
    },
  });
  assert.ok(!JSON.stringify(adapter).includes(key));
  const report = await probeProviderCapabilities(adapter, model);
  assert.equal(report.profile, 'ctr-provider-text-json/v1');
  assert.equal(report.evidence, 'adapter-invocation');
  assert.deepEqual(report.usage, { inputTokens: 4, outputTokens: 6 });
  assert.equal(requests, 2);
  assert.equal(admissions, 2);
  let emitted = 0;
  await assert.rejects(
    async () => {
      for await (const _event of adapter.stream({
        model,
        messages: [{ role: 'user', content: 'synthetic-upfront-refusal' }],
        maxOutputTokens: 32,
      })) {
        emitted += 1;
      }
    },
    { kind: 'content_filtered', retryable: false },
  );
  assert.equal(emitted, 0);
  assert.equal(requests, 3);
  assert.equal(admissions, 3);
  for (const [prompt, kind, retryable] of [
    ['synthetic-spend-cap', 'quota_exhausted', false],
    ['synthetic-transient-rate-limit', 'rate_limited', true],
  ]) {
    const request = { model, messages: [{ role: 'user', content: prompt }], maxOutputTokens: 32 };
    await assert.rejects(adapter.invoke(request), { kind, retryable, statusCode: 429 });
    let streamed = 0;
    await assert.rejects(
      async () => {
        for await (const _event of adapter.stream(request)) streamed += 1;
      },
      { kind, retryable, statusCode: 429 },
    );
    assert.equal(streamed, 0);
  }
  assert.equal(requests, 7);
  assert.equal(admissions, 7);
  assert.deepEqual(failures, []);
  process.stdout.write(
    `${JSON.stringify({ productionImport: true, ownedHttpRequests: requests, liveVendor: false })}\n`,
  );
} finally {
  globalThis.fetch = nativeFetch;
  server.closeAllConnections();
  await new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
}

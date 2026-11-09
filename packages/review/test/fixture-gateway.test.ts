import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderRequest } from '@ctr/core';
import {
  FixtureReviewGateway,
  MissingPromptFixtureError,
  MockModelGateway,
  MockProviderAdapter,
  buildReviewRequest,
  definePromptFixtures,
  promptFixtureKey,
  runMockReview,
  type MockProviderFixture,
  type ReviewInput,
} from '../src/index.js';

const HEAD_SHA = 'a'.repeat(40);

const FILES = [
  { path: 'src/eval.ts', content: 'export const run = (code: string) => eval(code);\n' },
  { path: 'src/plain.ts', content: 'export const plain = 1;\n' },
  { path: 'src/plain.test.ts', content: "test('plain', () => {});\n" },
];

function reviewInput(files: ReviewInput['files'] = FILES): ReviewInput {
  return {
    tenantId: 'tenant-1',
    repository: 'acme/widgets',
    pullRequestNumber: 7,
    headSha: HEAD_SHA,
    files,
  };
}

/** What a fixture author would write for the heuristic's two findings on FILES. */
const REVIEW_FIXTURE_TEXT = JSON.stringify({
  findings: [
    {
      rule: 'security/no-eval',
      file: 'src/eval.ts',
      line: 1,
      title: 'Avoid eval() on untrusted input',
      body: '`eval()` executes arbitrary code. Parse or validate the input instead.',
      severity: 'blocker',
      source: 'static_tool',
      confidence: 0.99,
    },
    {
      rule: 'tests/missing',
      file: 'src/eval.ts',
      line: 1,
      title: 'Changed source file has no adjacent test',
      body: 'No `src/eval.test.ts` was included in this change. Add a test or explain why it is not needed.',
      severity: 'medium',
      source: 'model',
      confidence: 0.6,
    },
  ],
});

const REVIEW_USAGE = { inputTokens: 300, outputTokens: 48 };

function reviewFixtures(
  files: ReviewInput['files'] = FILES,
  fixture: MockProviderFixture = {
    outcome: 'success',
    text: REVIEW_FIXTURE_TEXT,
    usage: REVIEW_USAGE,
  },
) {
  return definePromptFixtures([
    { request: buildReviewRequest(files) as ProviderRequest<unknown>, fixture },
  ]);
}

function bridgeFor(fixtures = reviewFixtures()): FixtureReviewGateway {
  return new FixtureReviewGateway(new MockProviderAdapter({ fixtures }));
}

describe('FixtureReviewGateway', () => {
  it('produces the same findings as the heuristic gateway when a fixture encodes them', async () => {
    const heuristic = await new MockModelGateway().complete({ headSha: HEAD_SHA, files: FILES });
    const bridged = await bridgeFor().complete({ headSha: HEAD_SHA, files: FILES });

    expect(heuristic.findings).toHaveLength(2);
    expect(bridged.findings).toEqual(heuristic.findings);
  });

  it('passes the fixture usage through to the review response', async () => {
    const response = await bridgeFor().complete({ headSha: HEAD_SHA, files: FILES });

    expect(response.usage).toEqual({ inputTokens: 300, outputTokens: 48 });
  });

  it('fails loudly, through the pipeline, when no fixture covers the files', async () => {
    const other = [{ path: 'src/other.ts', content: 'export {};\n' }];
    const gateway = bridgeFor(reviewFixtures(other));

    const error = await runMockReview(reviewInput(), gateway).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MissingPromptFixtureError);
    expect(error).not.toBeInstanceOf(ProviderError);
    expect((error as Error).message).not.toContain('export const run');
  });

  it('does not echo file content from an unknown prompt', async () => {
    const secret = 'SENTINEL-FILE-BODY-93ab';
    const gateway = bridgeFor(definePromptFixtures([]));

    const error = await gateway
      .complete({ headSha: HEAD_SHA, files: [{ path: 'src/a.ts', content: secret }] })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MissingPromptFixtureError);
    expect((error as Error).message).not.toContain(secret);
  });

  it('rejects a structurally valid fixture whose finding is out of range, not as a ProviderError', async () => {
    const outOfRange = JSON.stringify({
      findings: [
        {
          rule: 'security/no-eval',
          file: 'src/eval.ts',
          line: 1,
          title: 'Avoid eval',
          body: 'Body.',
          severity: 'blocker',
          source: 'static_tool',
          confidence: 2,
        },
      ],
    });
    const gateway = bridgeFor(
      reviewFixtures(FILES, { outcome: 'success', text: outOfRange, usage: REVIEW_USAGE }),
    );

    const error = await gateway
      .complete({ headSha: HEAD_SHA, files: FILES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('reports fixture text that is not the declared JSON as output_invalid', async () => {
    const gateway = bridgeFor(
      reviewFixtures(FILES, {
        outcome: 'success',
        text: 'SENTINEL-NOT-JSON',
        usage: REVIEW_USAGE,
      }),
    );

    const error = await gateway
      .complete({ headSha: HEAD_SHA, files: FILES })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('output_invalid');
    expect((error as Error).message).not.toContain('SENTINEL-NOT-JSON');
  });
});

describe('runMockReview with the fixture bridge', () => {
  it('runs the whole pipeline from fixtures and returns the heuristic decision', async () => {
    const heuristic = await runMockReview(reviewInput());
    const bridged = await runMockReview(reviewInput(), bridgeFor());

    expect(bridged.findings).toEqual(heuristic.findings);
    expect(bridged.decision.outcome).toBe(heuristic.decision.outcome);
    expect(bridged.decision.blocking).toBe(heuristic.decision.blocking);
    expect(bridged.execution.usage).toEqual(REVIEW_USAGE);
    expect(bridged.runId).toBe(heuristic.runId);
  });

  it('gives the same findings and decision on repeated runs', async () => {
    const first = await runMockReview(reviewInput(), bridgeFor());
    const second = await runMockReview(reviewInput(), bridgeFor());

    expect(second.findings).toEqual(first.findings);
    expect(second.decision).toEqual(first.decision);
  });

  it('keys the review prompt on file content, not on the head SHA', () => {
    const key = promptFixtureKey(buildReviewRequest(FILES) as ProviderRequest<unknown>);

    expect(key).toBe(promptFixtureKey(buildReviewRequest(structuredClone(FILES))));
    expect(key).not.toBe(
      promptFixtureKey(
        buildReviewRequest([{ path: FILES[0]!.path, content: FILES[0]!.content + ' ' }]),
      ),
    );
  });

  it('makes no network call on the default heuristic path or the fixture path', async () => {
    const attempts: string[] = [];
    const refuse = (name: string) => () => {
      attempts.push(name);
      throw new Error(`network call attempted: ${name}`);
    };
    const spies = [
      vi.spyOn(globalThis, 'fetch').mockImplementation(refuse('fetch') as never),
      vi.spyOn(http, 'request').mockImplementation(refuse('http.request') as never),
      vi.spyOn(https, 'request').mockImplementation(refuse('https.request') as never),
      vi.spyOn(tls, 'connect').mockImplementation(refuse('tls.connect') as never),
      vi.spyOn(net, 'connect').mockImplementation(refuse('net.connect') as never),
      vi
        .spyOn(net.Socket.prototype, 'connect')
        .mockImplementation(refuse('net.Socket.connect') as never),
      vi.spyOn(net, 'createConnection').mockImplementation(refuse('net.createConnection') as never),
      vi.spyOn(dns, 'lookup').mockImplementation(refuse('dns.lookup') as never),
    ];

    try {
      await runMockReview(reviewInput());
      await runMockReview(reviewInput(), bridgeFor());
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    expect(attempts).toEqual([]);
  });
});

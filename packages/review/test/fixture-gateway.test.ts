import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderAdapter, type ProviderRequest } from '@ctr/core';
import {
  FixtureReviewGateway,
  FingerprintAnchorError,
  MissingPromptFixtureError,
  MockModelGateway,
  MockProviderAdapter,
  buildReviewRequest,
  definePromptFixtures,
  promptFixtureKey,
  renderDryRunPayload,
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
  // Two sequential workers each retain their five-second production deadline.
  it('preserves finding identities while keeping provider claims model-inferred', async () => {
    const heuristic = await new MockModelGateway().complete({ headSha: HEAD_SHA, files: FILES });
    const bridged = await bridgeFor().complete({ headSha: HEAD_SHA, files: FILES });

    expect(heuristic.findings).toHaveLength(2);
    expect(bridged.findings.map((f) => [f.fingerprint, f.file, f.line])).toEqual(
      heuristic.findings.map((f) => [f.fingerprint, f.file, f.line]),
    );
    expect(heuristic.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(bridged.findings.every((f) => f.evidenceLevel === 'model_inferred')).toBe(true);
  }, 15_000);

  it('preserves corrected identities through both gateways and the pipeline', async () => {
    const contents = [
      'class C { f(x: any) { eval(`a\nb`); } }',
      'class C { f(x: string): void; f(x: any) { eval(`a\r\nb`); } }',
    ];
    const fingerprints: string[] = [];
    for (const content of contents) {
      const files = [{ path: 'src/eval.ts', content }];
      const heuristic = await new MockModelGateway().complete({ headSha: HEAD_SHA, files });
      const fixture = await bridgeFor(reviewFixtures(files)).complete({ headSha: HEAD_SHA, files });
      const pipeline = await runMockReview(reviewInput(files));
      const find = (findings: typeof heuristic.findings) =>
        findings.find((f) => f.title === 'Avoid eval() on untrusted input')!.fingerprint;
      expect(find(fixture.findings)).toBe(find(heuristic.findings));
      expect(find(pipeline.findings)).toBe(find(heuristic.findings));
      fingerprints.push(find(heuristic.findings));
    }
    expect(fingerprints[0]).toBe(fingerprints[1]);
  }, 35_000);

  it('rejects duplicate producer findings through the fixture adapter', async () => {
    const parsed = JSON.parse(REVIEW_FIXTURE_TEXT) as { findings: unknown[] };
    parsed.findings.push(parsed.findings[0]);
    const gateway = bridgeFor(
      reviewFixtures(FILES, {
        outcome: 'success',
        text: JSON.stringify(parsed),
        usage: REVIEW_USAGE,
      }),
    );
    await expect(gateway.complete({ headSha: HEAD_SHA, files: FILES })).rejects.toThrow(
      'UNANCHORABLE',
    );
  });

  it('handles mixed repository files and JS-family extensions', async () => {
    const files = [
      { path: 'README.md', content: '# Readme' },
      { path: 'package.json', content: '{}' },
      ...['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx'].map((ext) => ({
        path: `src/a.${ext}`,
        content: 'eval(1);',
      })),
    ];
    const response = await new MockModelGateway().complete({ headSha: HEAD_SHA, files });
    expect(
      response.findings.filter((finding) => finding.title.startsWith('Avoid eval')),
    ).toHaveLength(8);
    await expect(
      new MockModelGateway().complete({
        headSha: HEAD_SHA,
        files: [{ path: 'src/b.js', content: 'function (' }],
      }),
    ).rejects.toThrow('UNANCHORABLE');
  }, 15_000);

  it.each([
    ['line rule bound', { rule: 'r'.repeat(1025), line: 1 }],
    ['file rule bound', { rule: 'r'.repeat(1025), scope: 'file', discriminator: 'd' }],
    ['core rule overflow', { rule: 'r'.repeat(65537), scope: 'file', discriminator: 'd' }],
    ['file with line', { scope: 'file', discriminator: 'd', line: 1 }],
    ['file with column', { scope: 'file', discriminator: 'd', column: 1 }],
    ['file without discriminator', { scope: 'file' }],
    ['unknown file scope', { file: 'absent.ts', scope: 'file', discriminator: 'd' }],
    ['unknown line scope', { file: 'absent.ts', line: 1 }],
  ])('rejects %s through the actual adapter', async (_name, fields) => {
    const spec = {
      rule: 'generic',
      file: 'src/eval.ts',
      title: 'title',
      body: 'body',
      severity: 'medium',
      source: 'model',
      confidence: 0.6,
      ...fields,
    };
    const gateway = bridgeFor(
      reviewFixtures(FILES, {
        outcome: 'success',
        text: JSON.stringify({ findings: [spec] }),
        usage: REVIEW_USAGE,
      }),
    );
    const error = await gateway
      .complete({ headSha: HEAD_SHA, files: FILES })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FingerprintAnchorError);
    expect((error as FingerprintAnchorError).code).toBe('INVALID_INPUT');
  });
  it('accepts 1024-character rules for both scopes', async () => {
    const base = {
      rule: 'r'.repeat(1024),
      file: 'src/plain.ts',
      title: 'title',
      body: 'body',
      severity: 'medium',
      source: 'model',
      confidence: 0.6,
    };
    for (const spec of [
      { ...base, line: 1 },
      { ...base, scope: 'file', discriminator: 'd' },
    ]) {
      const gateway = bridgeFor(
        reviewFixtures(FILES, {
          outcome: 'success',
          text: JSON.stringify({ findings: [spec] }),
          usage: REVIEW_USAGE,
        }),
      );
      await expect(gateway.complete({ headSha: HEAD_SHA, files: FILES })).resolves.toBeDefined();
    }
  }, 15000);
  it('detects uppercase and mixed-case source extensions with the correct parser', async () => {
    const files = [
      { path: 'src/A.JS', content: 'eval(1);' },
      { path: 'src/B.TsX', content: 'const x = <div/>; eval(2);' },
      { path: 'src/C.TS', content: 'declare const x: unknown; const y = <string>x; eval(3);' },
      { path: 'src/D.MtS', content: 'declare const x: unknown; const y = <string>x; eval(4);' },
    ];
    const response = await new MockModelGateway().complete({ headSha: HEAD_SHA, files });
    expect(
      response.findings
        .filter((finding) => finding.title.startsWith('Avoid eval'))
        .map((finding) => finding.file),
    ).toEqual(['src/A.JS', 'src/B.TsX', 'src/C.TS', 'src/D.MtS']);
  });

  it('keeps moved source identity across both actual pipelines', async () => {
    const after = FILES.map((file, index) =>
      index === 0 ? { ...file, content: `// unrelated\n\n${file.content}` } : file,
    );
    const beforeFixture = JSON.parse(REVIEW_FIXTURE_TEXT) as { findings: Array<{ line: number }> };
    const afterFixture = structuredClone(beforeFixture);
    afterFixture.findings[0]!.line = 3;
    const gateway = bridgeFor(
      definePromptFixtures([
        {
          request: buildReviewRequest(FILES),
          fixture: { outcome: 'success', text: JSON.stringify(beforeFixture), usage: REVIEW_USAGE },
        },
        {
          request: buildReviewRequest(after),
          fixture: { outcome: 'success', text: JSON.stringify(afterFixture), usage: REVIEW_USAGE },
        },
      ]),
    );
    const before = await runMockReview(reviewInput(FILES), gateway);
    const moved = await runMockReview({ ...reviewInput(after), headSha: 'b'.repeat(40) }, gateway);
    const defaultBefore = await runMockReview(reviewInput(FILES));
    const defaultAfter = await runMockReview({ ...reviewInput(after), headSha: 'b'.repeat(40) });
    expect(moved.findings.map((f) => f.fingerprint)).toEqual(
      before.findings.map((f) => f.fingerprint),
    );
    expect(defaultAfter.findings.map((f) => f.fingerprint)).toEqual(
      defaultBefore.findings.map((f) => f.fingerprint),
    );
    expect(defaultAfter.findings.map((f) => [f.fingerprint, f.file, f.line])).toEqual(
      moved.findings.map((f) => [f.fingerprint, f.file, f.line]),
    );
    expect(defaultAfter.findings[0]?.line).toBe(3);
    expect(moved.fingerprintIdentity?.algorithm).toBe('ctr-finding/v2');
    expect(JSON.parse(JSON.stringify(renderDryRunPayload(moved))).fingerprintIdentity).toEqual(
      moved.fingerprintIdentity,
    );
  }, 25_000);

  it('distinguishes a changed eval expression through both pipelines', async () => {
    const changed = FILES.map((file, index) =>
      index === 0
        ? { ...file, content: file.content.replace('eval(code)', 'eval("different")') }
        : file,
    );
    const gateway = bridgeFor(
      definePromptFixtures([
        {
          request: buildReviewRequest(FILES),
          fixture: { outcome: 'success', text: REVIEW_FIXTURE_TEXT, usage: REVIEW_USAGE },
        },
        {
          request: buildReviewRequest(changed),
          fixture: { outcome: 'success', text: REVIEW_FIXTURE_TEXT, usage: REVIEW_USAGE },
        },
      ]),
    );
    const original = await runMockReview(reviewInput(FILES), gateway);
    const modified = await runMockReview(reviewInput(changed), gateway);
    const mockOriginal = await runMockReview(reviewInput(FILES));
    const mockModified = await runMockReview(reviewInput(changed));
    expect(original.findings[0]?.fingerprint).not.toBe(modified.findings[0]?.fingerprint);
    expect(mockOriginal.findings[0]?.fingerprint).not.toBe(mockModified.findings[0]?.fingerprint);
    expect(modified.findings.map((f) => [f.fingerprint, f.file, f.line])).toEqual(
      mockModified.findings.map((f) => [f.fingerprint, f.file, f.line]),
    );
  }, 25_000);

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

describe('provider provenance boundary', () => {
  it('rejects changing findings accessors without invoking them', async () => {
    let reads = 0;
    const output = Object.defineProperty({}, 'findings', {
      get() {
        reads++;
        return reads === 1 ? [] : new Array(10001).fill({});
      },
    });
    const adapter = {
      invoke: async () => ({ output, usage: REVIEW_USAGE }),
    } as unknown as ProviderAdapter;
    await expect(
      new FixtureReviewGateway(adapter).complete({ headSha: HEAD_SHA, files: FILES }),
    ).rejects.toThrow('invalid structured review output');
    expect(reads).toBe(0);
  });

  it('rejects an ordinary array exceeding the finding limit', async () => {
    const adapter = {
      invoke: async () => ({
        output: { findings: new Array(10001).fill({}) },
        usage: REVIEW_USAGE,
      }),
    } as unknown as ProviderAdapter;
    const error = await new FixtureReviewGateway(adapter)
      .complete({ headSha: HEAD_SHA, files: FILES })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FingerprintAnchorError);
    expect((error as FingerprintAnchorError).code).toBe('RESOURCE_LIMIT');
  });

  it('rejects sparse and accessor array elements without invoking getters', async () => {
    let reads = 0;
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, '0', {
      get() {
        reads++;
        return {};
      },
      enumerable: true,
    });
    for (const findings of [new Array(1), accessor]) {
      const adapter = {
        invoke: async () => ({ output: { findings }, usage: REVIEW_USAGE }),
      } as unknown as ProviderAdapter;
      await expect(
        new FixtureReviewGateway(adapter).complete({ headSha: HEAD_SHA, files: FILES }),
      ).rejects.toThrow('invalid structured review output');
    }
    expect(reads).toBe(0);
  });

  it('rejects inherited findings rather than accepting a prototype value', async () => {
    const output = Object.create({ findings: [] }) as unknown;
    const adapter = {
      invoke: async () => ({ output, usage: REVIEW_USAGE }),
    } as unknown as ProviderAdapter;
    await expect(
      new FixtureReviewGateway(adapter).complete({ headSha: HEAD_SHA, files: FILES }),
    ).rejects.toThrow('invalid structured review output');
  });

  it.each(['static_tool', 'test', 'runtime'])(
    'treats a provider %s claim as model evidence throughout the pipeline',
    async (source) => {
      const spec = {
        rule: 'security/no-eval',
        file: 'src/eval.ts',
        line: 1,
        title: 'Avoid eval',
        body: 'Review this.',
        severity: 'blocker',
        source,
        confidence: 0.99,
      };
      const gateway = bridgeFor(
        reviewFixtures(FILES, {
          outcome: 'success',
          text: JSON.stringify({ findings: [spec] }),
          usage: REVIEW_USAGE,
        }),
      );
      const result = await runMockReview(reviewInput(), gateway);
      expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
      expect(result.lifecycles[0]?.state).toBe('verification');
      expect(result.decision.blocking).toBe(false);
      expect(renderDryRunPayload(result).summary.blocking).toBe(false);
    },
    15_000,
  );

  it.each([undefined, 'unknown', 7])(
    'rejects a nonconforming custom adapter source without leaking its output',
    async (source) => {
      const marker = 'SENTINEL-PRIVATE-MODEL-TEXT';
      const spec = {
        rule: 'security/no-eval',
        file: 'src/eval.ts',
        line: 1,
        title: marker,
        body: marker,
        severity: 'blocker',
        confidence: 0.99,
        ...(source === undefined ? {} : { source }),
      };
      const adapter = {
        invoke: async () => ({ output: { findings: [spec] }, usage: REVIEW_USAGE }),
      } as unknown as ProviderAdapter;
      const error = await new FixtureReviewGateway(adapter)
        .complete({ headSha: HEAD_SHA, files: FILES })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toBe('invalid structured review output');
      expect(String(error)).not.toContain(marker);
    },
  );

  const rangeSpec = {
    rule: 'security/no-eval',
    file: 'src/eval.ts',
    line: 1,
    title: 't',
    body: 'b',
    severity: 'high',
    source: 'model',
    confidence: 2,
  };

  it('anchors the same valid-confidence provider finding as model-inferred', async () => {
    const adapter = {
      invoke: async () => ({
        output: { findings: [{ ...rangeSpec, confidence: 0.99 }] },
        usage: REVIEW_USAGE,
      }),
    } as unknown as ProviderAdapter;
    const result = await new FixtureReviewGateway(adapter).complete({
      headSha: HEAD_SHA,
      files: FILES,
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      file: 'src/eval.ts',
      line: 1,
      evidenceLevel: 'model_inferred',
    });
  });

  it.each([{ findings: 'bad' }, { findings: [{ source: 'model' }] }, { findings: [rangeSpec] }])(
    'rejects malformed custom output and range violations with a bounded error',
    async (output) => {
      const adapter = {
        invoke: async () => ({ output, usage: REVIEW_USAGE }),
      } as unknown as ProviderAdapter;
      await expect(
        new FixtureReviewGateway(adapter).complete({ headSha: HEAD_SHA, files: FILES }),
      ).rejects.toThrow('invalid structured review output');
    },
  );
});

describe('model-inferred output through the fixture bridge', () => {
  // Synthetic output that claims only model judgement. It claims no tool, test or runtime proof.
  const MODEL_ONLY_TEXT = JSON.stringify({
    findings: [
      {
        rule: 'tests/missing',
        file: 'src/eval.ts',
        line: 1,
        title: 'Changed source file has no adjacent test',
        body: 'No test accompanies this change.',
        severity: 'medium',
        source: 'model',
        confidence: 0.6,
      },
    ],
  });

  it('keeps a model-sourced finding model_inferred and open through the real pipeline', async () => {
    const fixtures = reviewFixtures(FILES, {
      outcome: 'success',
      text: MODEL_ONLY_TEXT,
      usage: REVIEW_USAGE,
    });

    const result = await runMockReview(reviewInput(), bridgeFor(fixtures));

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ evidenceLevel: 'model_inferred', status: 'open' });
  }, 15_000);
});

describe('runMockReview with the fixture bridge', () => {
  it('keeps fixture claims advisory while the heuristic retains its blocking evidence', async () => {
    const heuristic = await runMockReview(reviewInput());
    const bridged = await runMockReview(reviewInput(), bridgeFor());

    expect(bridged.findings.map((f) => f.fingerprint)).toEqual(
      heuristic.findings.map((f) => f.fingerprint),
    );
    expect(heuristic.decision.blocking).toBe(true);
    expect(bridged.decision.blocking).toBe(false);
    expect(bridged.lifecycles.every((lifecycle) => lifecycle.state === 'verification')).toBe(true);
    expect(renderDryRunPayload(bridged).summary.blocking).toBe(false);
    expect(renderDryRunPayload(bridged).writes).toEqual([]);
    expect(bridged.execution.usage).toEqual(REVIEW_USAGE);
    expect(bridged.runId).toBe(heuristic.runId);
  }, 15_000);

  it('gives the same findings and decision on repeated runs', async () => {
    const first = await runMockReview(reviewInput(), bridgeFor());
    const second = await runMockReview(reviewInput(), bridgeFor());

    expect(second.findings).toEqual(first.findings);
    expect(second.decision).toEqual(first.decision);
  }, 15_000);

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
  }, 15_000);
});

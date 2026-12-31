import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import { normalizeCoverage, type NormalizedCoverage } from '../src/coverage.js';
import { normalizeJunit } from '../src/junit.js';
import { normalizeToolJson } from '../src/json-normalizer.js';
import { normalizeSarif } from '../src/sarif.js';
import {
  createOfflineToolPackExecutor,
  type SandboxPackBackend,
  type SandboxPackRequest,
  type SandboxPackSession,
} from '../src/sandbox-pack-executor.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  tenantId: binding.tenantId,
  reviewRunId: binding.reviewRunId,
  headSha: binding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const budgets = {
  cpuMillis: 1000,
  memoryBytes: 64_000_000,
  filesystemBytes: 128_000_000,
  timeMillis: 10_000,
};
const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }];
const formats = [
  {
    toolId: 'sarif-check',
    version: '1.2.3',
    normalizer: 'sarif' as const,
    report: JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'sarif-check', version: '1.2.3' } }, results: [] }],
    }),
  },
  {
    toolId: 'junit-check',
    version: '1.2.3',
    normalizer: 'junit' as const,
    report: '<testsuite><testcase name="passes" file="src/a.ts" line="1"/></testsuite>',
  },
  {
    toolId: 'coverage-lcov',
    version: '1.2.3',
    normalizer: 'lcov' as const,
    report: 'SF:src/a.ts\nDA:1,1\nDA:2,0\nend_of_record\n',
  },
  {
    toolId: 'coverage-cobertura',
    version: '1.2.3',
    normalizer: 'cobertura-xml' as const,
    report:
      '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class></classes></package></packages></coverage>',
  },
  {
    toolId: 'eslint',
    version: '1.2.3',
    normalizer: 'eslint-json' as const,
    report: JSON.stringify([
      { filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 },
    ]),
  },
  {
    toolId: 'vitest',
    version: '1.2.3',
    normalizer: 'vitest-json' as const,
    report: JSON.stringify({
      numTotalTestSuites: 1,
      numFailedTestSuites: 0,
      numPassedTestSuites: 1,
      numPendingTestSuites: 0,
      success: true,
      numTotalTests: 1,
      numPassedTests: 1,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: 'src/a.ts',
          status: 'passed',
          message: '',
          assertionResults: [{ fullName: 'passes', status: 'passed', failureMessages: [] }],
        },
      ],
    }),
  },
] as const;

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
function normalize(input: IngestInput) {
  if ('sarif' in input) return normalizeSarif(input.sarif, input.provenance);
  if (input.report.kind === 'junit')
    return normalizeJunit(
      input.report.bytes,
      input.provenance,
      input.report.changedFiles,
      input.report.options,
    );
  if (input.report.kind === 'coverage')
    return normalizeCoverage(
      input.report.bytes,
      input.provenance,
      input.report.changedFiles,
      input.report.options,
    );
  return normalizeToolJson(
    input.report.bytes,
    input.provenance,
    input.report.changedFiles,
    input.report.options,
  );
}

function fixture(report: Uint8Array) {
  const events: string[] = [];
  const requests: SandboxPackRequest[] = [];
  let latestRequest: SandboxPackRequest | undefined;
  const dispose = vi.fn(async () => {
    events.push('dispose');
  });
  const session: SandboxPackSession = {
    isolation: 'microvm',
    get snapshotBinding() {
      return {
        snapshotId: latestRequest!.snapshot.snapshotId,
        contentHash: latestRequest!.snapshot.contentHash,
      };
    },
    run: vi.fn(async () => ({ status: 'succeeded' as const, report })),
    dispose,
  };
  const backend: SandboxPackBackend = {
    acquire: vi.fn(async (request) => {
      latestRequest = request;
      requests.push(request);
      return session;
    }),
  };
  const ingested: IngestInput[] = [];
  const normalized: ReturnType<typeof normalize>[] = [];
  const ingest = vi.fn(async (input: IngestInput) => {
    events.push('ingest');
    ingested.push(input);
    const evidence = normalize(input);
    normalized.push(evidence);
    return { normalized: evidence } as never;
  });
  const execute = createOfflineToolPackExecutor({ backend, budgets });
  return { backend, requests, dispose, events, ingested, normalized, ingest, execute, session };
}

function makeRequest(
  item: {
    toolId: string;
    version: string;
    normalizer: 'sarif' | 'junit' | 'lcov' | 'cobertura-xml' | 'eslint-json' | 'vitest-json';
  },
  lines = changedFiles,
): ToolPackRequest {
  return {
    pack: {
      schemaVersion: 1,
      tools: { [item.toolId]: { version: item.version, normalizer: item.normalizer } },
    },
    toolId: item.toolId,
    version: item.version,
    configurationRef: 'cfg-static-v1',
    snapshot,
    binding,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: lines,
  };
}

describe('tool-pack sandbox to normalization format matrix', () => {
  it.each(formats)(
    'pins and normalizes $normalizer through an acquired offline session',
    async (item) => {
      const report = new TextEncoder().encode(item.report);
      const h = fixture(report);
      const result = await runToolPackReport(makeRequest(item), {
        execute: h.execute,
        ingest: h.ingest,
      });
      const sent = h.requests[0]!;
      expect(sent).toMatchObject({
        tool: { id: item.toolId, version: item.version },
        configurationRef: 'cfg-static-v1',
        snapshot: { ...snapshot, access: 'read-only' },
        scratch: { access: 'read-write', fresh: true },
        budgets,
        egress: 'proxy-only',
        maxReportBytes: expect.any(Number),
      });
      expect(sent.maxReportBytes).toBe(
        item.normalizer === 'junit'
          ? 8 * 1024 * 1024
          : item.normalizer === 'lcov' || item.normalizer === 'cobertura-xml'
            ? 16 * 1024 * 1024
            : 4 * 1024 * 1024,
      );
      expect(result.receipt).toMatchObject({
        toolId: item.toolId,
        version: item.version,
        normalizer: item.normalizer,
        configurationRef: 'cfg-static-v1',
        snapshot,
      });
      expect(h.normalized[0]).toMatchObject({
        tool: { name: item.toolId, version: item.version },
      });
      expect(result.evidence).toMatchObject({ normalized: h.normalized[0] });
      expect(h.events).toEqual(['dispose', 'ingest']);
      expect(h.dispose).toHaveBeenCalledOnce();
      if (item.normalizer === 'eslint-json' || item.normalizer === 'vitest-json') {
        expect(h.normalized[0]).toMatchObject({
          format: item.normalizer,
          origin: 'executed',
        });
      }
    },
  );

  it.each([
    {
      normalizer: 'sarif' as const,
      toolId: 'sarif-check',
      version: '1.2.3',
      payload: '<testsuite><testcase name="other"/></testsuite>',
    },
    {
      normalizer: 'junit' as const,
      toolId: 'junit-check',
      version: '1.2.3',
      payload: JSON.stringify({ version: '2.1.0', runs: [] }),
    },
    {
      normalizer: 'lcov' as const,
      toolId: 'coverage-lcov',
      version: '1.2.3',
      payload: '<coverage/>',
    },
    {
      normalizer: 'cobertura-xml' as const,
      toolId: 'coverage-cobertura',
      version: '1.2.3',
      payload: 'SF:src/a.ts\nDA:1,1\nend_of_record\n',
    },
    {
      normalizer: 'eslint-json' as const,
      toolId: 'eslint',
      version: '1.2.3',
      payload: JSON.stringify({ numTotalTests: 1, testResults: [] }),
    },
    { normalizer: 'vitest-json' as const, toolId: 'vitest', version: '1.2.3', payload: '[]' },
  ])(
    'rejects a plausible $normalizer declaration paired with another report format',
    async (item) => {
      const h = fixture(new TextEncoder().encode(item.payload));
      await expect(
        runToolPackReport(makeRequest(item), { execute: h.execute, ingest: h.ingest }),
      ).rejects.toThrow();
      expect(h.events).toEqual(['dispose', 'ingest']);
    },
  );

  it('replays root-independent cached bytes and normalizes them against the new changed lines', async () => {
    const item = formats[2]!;
    const report = new TextEncoder().encode(item.report);
    const first = fixture(report);
    const store = new MemoryToolResultStore(4096);
    const acquire = vi.fn(first.execute);
    const execute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest: 'c'.repeat(64),
        blobDigest: input.snapshot.contentHash,
      }),
      execute: acquire,
    });
    const firstResult = await runToolPackReport(
      makeRequest(item, [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }]),
      { execute, ingest: first.ingest },
    );
    const secondFixture = fixture(report);
    const secondResult = await runToolPackReport(
      makeRequest(item, [{ path: 'src/a.ts', lines: [{ start: 2, end: 2 }] }]),
      { execute, ingest: secondFixture.ingest },
    );
    expect(acquire).toHaveBeenCalledOnce();
    expect(secondFixture.backend.acquire).not.toHaveBeenCalled();
    expect(firstResult.evidence).toMatchObject({ normalized: first.normalized[0] });
    expect(secondResult.evidence).toMatchObject({ normalized: secondFixture.normalized[0] });
    expect((first.normalized[0] as NormalizedCoverage).files[0]?.covered).toEqual([
      { start: 1, end: 1 },
    ]);
    expect((secondFixture.normalized[0] as NormalizedCoverage).files[0]?.uncovered).toEqual([
      { start: 2, end: 2 },
    ]);
  });

  it('does not ingest an unsuccessful session and does not return clean evidence for malformed bytes', async () => {
    const item = formats[0]!;
    const failed = fixture(new Uint8Array([1]));
    vi.mocked(failed.session.run).mockResolvedValueOnce({ status: 'failed' });
    await expect(
      runToolPackReport(makeRequest(item), { execute: failed.execute, ingest: failed.ingest }),
    ).rejects.toThrow();
    expect(failed.ingest).not.toHaveBeenCalled();
    const malformed = fixture(new TextEncoder().encode('{ definitely not SARIF }'));
    await expect(
      runToolPackReport(makeRequest(item), {
        execute: malformed.execute,
        ingest: malformed.ingest,
      }),
    ).rejects.toThrow();
    expect(malformed.ingest).toHaveBeenCalledOnce();
    expect(malformed.events).toEqual(['dispose', 'ingest']);
  });
});

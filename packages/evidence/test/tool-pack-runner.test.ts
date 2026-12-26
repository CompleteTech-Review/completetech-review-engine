import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runToolPackReport, ToolPackRunnerError } from '../src/tool-pack-runner.js';
import { normalizeSarif, SARIF_MAX_BYTES } from '../src/sarif.js';
import { normalizeJunit } from '../src/junit.js';
import { normalizeCoverage } from '../src/coverage.js';
import { normalizeToolJson } from '../src/json-normalizer.js';
import { createEvidenceRuntime, type EvidenceRuntime } from '../src/runtime.js';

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
const changes = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
const cases = [
  [
    'example',
    'sarif',
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
    }),
    'sarif-2.1.0',
  ],
  [
    'example',
    'junit',
    '<testsuite><testcase name="test" file="src/a.ts" line="1"/></testsuite>',
    'junit-xml',
  ],
  ['example', 'lcov', 'SF:src/a.ts\nDA:1,1\nend_of_record\n', 'lcov'],
  [
    'example',
    'cobertura-xml',
    '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>',
    'cobertura-xml',
  ],
  [
    'eslint',
    'eslint-json',
    JSON.stringify([{ filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 }]),
    'eslint-json',
  ],
  [
    'vitest',
    'vitest-json',
    JSON.stringify({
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
          assertionResults: [{ fullName: 'test', status: 'passed', failureMessages: [] }],
        },
      ],
    }),
    'vitest-json',
  ],
] as const;

function setup(id: string, format: (typeof cases)[number][1], report: string) {
  const request = {
    pack: { schemaVersion: 1 as const, tools: { [id]: { version: '1.2.3', normalizer: format } } },
    toolId: id,
    version: '1.2.3',
    configurationRef: 'config-v1',
    snapshot,
    binding,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: changes,
  };
  const execute = vi.fn(async () => ({
    status: 'succeeded' as const,
    report: Buffer.from(report),
  }));
  const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
    const r = input.report;
    const normalized = !r
      ? normalizeSarif(input.sarif, input.provenance)
      : r.kind === 'junit'
        ? normalizeJunit(r.bytes, input.provenance, r.changedFiles, r.options)
        : r.kind === 'coverage'
          ? normalizeCoverage(r.bytes, input.provenance, r.changedFiles, r.options)
          : normalizeToolJson(r.bytes, input.provenance, r.changedFiles, r.options);
    return normalized as never;
  });
  return { request, execute, ingest };
}

describe('tool pack report runner', () => {
  it.each(cases)(
    'routes %s %s to the existing normalizer',
    async (id, format, report, expected) => {
      const { request, execute, ingest } = setup(id, format, report);
      const result = await runToolPackReport(request, { execute, ingest });
      expect(result).toMatchObject({
        receipt: {
          toolId: id,
          version: '1.2.3',
          normalizer: format,
          configurationRef: 'config-v1',
          snapshot,
        },
        evidence: { format: expected, tool: { name: id, version: '1.2.3' } },
      });
      expect(execute).toHaveBeenCalledOnce();
      expect(ingest).toHaveBeenCalledOnce();
      if (format.endsWith('-json')) expect(result.evidence).toMatchObject({ origin: 'executed' });
    },
  );
  it.each([
    ['eslint', 'eslint-json', 'eslint-10.15.0-suppressed.json', 'lint/b.js'],
    ['vitest', 'vitest-json', 'vitest-5.1.0-empty-failure.json', 'failure.test.ts'],
  ] as const)(
    'maps absolute paths in the %s producer fixture',
    async (id, format, fixture, path) => {
      // Relocate the synthetic CI checkout to the executor's mount.
      const report = readFileSync(
        new URL(`./fixtures/${fixture}`, import.meta.url),
        'utf8',
      ).replaceAll(
        /\/[^"]+\/work\/completetech-review-engine\/completetech-review-engine\//gu,
        '/repo/',
      );
      const { request, execute, ingest } = setup(id, format, report);
      const run = (repositoryRoot: string) =>
        runToolPackReport(request, {
          execute: async () => ({ ...(await execute()), repositoryRoot }),
          ingest,
        });
      await expect(run('/repo')).resolves.toMatchObject({
        evidence: { origin: 'executed', results: [{ path }] },
      });
      await expect(run('/rep')).rejects.toMatchObject({ reason: 'invalid_json' });
    },
  );
  it.each([cases[1], cases[2], cases[3]])(
    'maps absolute %s %s paths under the executor checkout',
    async (id, format, report, expected) => {
      const { request, execute, ingest } = setup(
        id,
        format,
        report.replace('src/a.ts', '/repo/src/a.ts'),
      );
      const result = await runToolPackReport(request, {
        execute: async () => ({ ...(await execute()), repositoryRoot: '/repo' }),
        ingest,
      });
      expect(result.evidence).toMatchObject({ format: expected });
    },
  );
  it('passes malformed SARIF to ingestion, which rejects it before reserving storage', async () => {
    const { request, execute } = setup('example', 'sarif', '{');
    const reserve = vi.fn();
    const runtime = createEvidenceRuntime({
      now: () => Date.parse(request.expiresAt) - 60_000,
      capabilityKey: Buffer.alloc(32),
      downloadOrigin: 'https://example.test',
      metadata: { reserve, find: vi.fn(), finalize: vi.fn() },
      objects: { read: vi.fn(), putIfAbsent: vi.fn() },
      keys: { generate: vi.fn(), unwrap: vi.fn() },
    });
    const ingest = vi.fn(runtime.ingest);
    await expect(runToolPackReport(request, { execute, ingest })).rejects.toMatchObject({
      name: 'EvidenceRuntimeError',
      reason: 'invalid',
    });
    expect(ingest).toHaveBeenCalledOnce();
    expect(reserve).not.toHaveBeenCalled();
    runtime.close();
  });
  it('rejects undeclared, mismatched versions, invalid bindings and incompatible JSON before execution', async () => {
    const s = setup('example', 'sarif', cases[0][2]);
    for (const request of [
      { ...s.request, toolId: 'missing' },
      { ...s.request, version: '1.2.4' },
      { ...s.request, snapshot: { ...snapshot, headSha: 'c'.repeat(40) } },
      { ...s.request, configurationRef: '../command' },
      {
        ...s.request,
        pack: {
          schemaVersion: 1 as const,
          tools: { example: { version: '1.2.3', normalizer: 'eslint-json' as const } },
        },
      },
    ]) {
      await expect(runToolPackReport(request, s)).rejects.toBeInstanceOf(ToolPackRunnerError);
    }
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('does not ingest failed, oversized or cancelled executions', async () => {
    const s = setup('example', 'sarif', cases[0][2]);
    const failed = { ...s, execute: vi.fn(async () => ({ status: 'failed' as const })) };
    await expect(runToolPackReport(s.request, failed)).rejects.toMatchObject({
      reason: 'execution_failed',
    });
    const oversized = {
      ...s,
      execute: vi.fn(async () => ({
        status: 'succeeded' as const,
        report: new Uint8Array(SARIF_MAX_BYTES + 1),
      })),
    };
    await expect(runToolPackReport(s.request, oversized)).rejects.toMatchObject({
      reason: 'invalid_report',
    });
    const controller = new AbortController();
    controller.abort();
    await expect(runToolPackReport(s.request, s, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(s.execute).not.toHaveBeenCalled();
    const during = new AbortController();
    const late = {
      ...s,
      execute: vi.fn(async () => {
        during.abort();
        return { status: 'succeeded' as const, report: Buffer.from(cases[0][2]) };
      }),
    };
    await expect(runToolPackReport(s.request, late, during.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(s.ingest).not.toHaveBeenCalled();
  });
  it('snapshots selection and binding while concurrent executions are pending', async () => {
    const s = setup('example', 'sarif', cases[0][2]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async () => {
      await gate;
      return { status: 'succeeded' as const, report: Buffer.from(cases[0][2]) };
    });
    const mutable = structuredClone(s.request);
    const first = runToolPackReport(mutable, { execute, ingest: s.ingest });
    const second = runToolPackReport(mutable, { execute, ingest: s.ingest });
    mutable.pack.tools.example!.version = '9.9.9';
    mutable.binding.headSha = 'c'.repeat(40);
    release();
    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.receipt.version)).toEqual(['1.2.3', '1.2.3']);
    expect(s.ingest.mock.calls.map(([input]) => input.binding.headSha)).toEqual([
      'a'.repeat(40),
      'a'.repeat(40),
    ]);
  });
  it('does not report success when execution or ingestion throws', async () => {
    const s = setup('example', 'sarif', cases[0][2]);
    await expect(
      runToolPackReport(s.request, {
        ...s,
        execute: async () => {
          throw new Error('private');
        },
      }),
    ).rejects.toMatchObject({ reason: 'execution_failed' });
    expect(s.ingest).not.toHaveBeenCalled();
    await expect(
      runToolPackReport(s.request, {
        ...s,
        ingest: async () => {
          throw new Error('storage failed');
        },
      }),
    ).rejects.toThrow('storage failed');
  });
});

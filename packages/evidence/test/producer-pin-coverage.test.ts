import { describe, expect, it, vi } from 'vitest';
import { createEvidenceRuntime, type EvidenceRuntimeOptions } from '../src/runtime.js';
import { runToolPackReport } from '../src/tool-pack-runner.js';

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

const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
const expiresAt = '2030-01-01T01:00:00.000Z';

const cases = [
  {
    toolId: 'junit-runner',
    version: '1.2.3',
    normalizer: 'junit' as const,
    expectedFormat: 'junit-xml',
    expectedOrigin: undefined,
    report: '<testsuite><testcase name="test" file="src/a.ts" line="1"/></testsuite>',
  },
  {
    toolId: 'coverage-lcov',
    version: '2.0.1',
    normalizer: 'lcov' as const,
    expectedFormat: 'lcov',
    expectedOrigin: undefined,
    report: 'SF:src/a.ts\nDA:1,1\nend_of_record\n',
  },
  {
    toolId: 'coverage-cobertura',
    version: '3.4.5',
    normalizer: 'cobertura-xml' as const,
    expectedFormat: 'cobertura-xml',
    expectedOrigin: undefined,
    report:
      '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>',
  },
  {
    toolId: 'eslint',
    version: '10.15.0',
    normalizer: 'eslint-json' as const,
    expectedFormat: 'eslint-json',
    expectedOrigin: 'executed',
    report: JSON.stringify([
      { filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 },
    ]),
  },
  {
    toolId: 'vitest',
    version: '5.1.0',
    normalizer: 'vitest-json' as const,
    expectedFormat: 'vitest-json',
    expectedOrigin: 'executed',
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
          assertionResults: [{ fullName: 'test', status: 'passed', failureMessages: [] }],
        },
      ],
    }),
  },
] as const;

function createOwnedRuntime() {
  type Row = Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>>;
  let row: Row | undefined;
  let object: Uint8Array | undefined;
  const metadata: EvidenceRuntimeOptions['metadata'] = {
    reserve: vi.fn(
      async (value: Parameters<EvidenceRuntimeOptions['metadata']['reserve']>[0]): Promise<Row> => {
        if (
          row &&
          (row.plaintextDigest !== value.plaintextDigest ||
            row.plaintextBytes !== value.plaintextBytes ||
            row.expiresAt !== value.expiresAt)
        )
          throw Object.assign(new Error('conflict'), { reason: 'conflict' });
        row ??= { ...value, status: 'pending', cipherDigest: null };
        return { ...row };
      },
    ),
    find: vi.fn(async () => row),
    finalize: vi.fn(async (_binding, cipherDigest) => {
      row = { ...row!, status: 'ready', cipherDigest };
      return { ...row };
    }),
  };
  const objects: EvidenceRuntimeOptions['objects'] = {
    read: vi.fn(async () => object),
    putIfAbsent: vi.fn(async (_key, bytes) => {
      if (object) return 'exists';
      object = Uint8Array.from(bytes);
      return 'created';
    }),
  };
  const keys: EvidenceRuntimeOptions['keys'] = {
    generate: vi.fn(async () => ({
      plaintext: Buffer.alloc(32, 1),
      wrapped: Buffer.alloc(32, 2),
      keyId: 'owned-test-key',
    })),
    unwrap: vi.fn(async () => Buffer.alloc(32, 1)),
  };
  const runtime = createEvidenceRuntime({
    metadata,
    objects,
    keys,
    capabilityKey: Buffer.alloc(32, 3),
    downloadOrigin: 'https://example.test',
    now: () => Date.parse('2030-01-01T00:00:00.000Z'),
  });
  return { runtime, metadata, objects, keys };
}

describe('producer pin coverage across non-SARIF formats', () => {
  it.each(cases)(
    'round-trips exact toolPack pins through encrypted runtime storage for $normalizer',
    async ({ toolId, version, normalizer, expectedFormat, expectedOrigin, report }) => {
      const h = createOwnedRuntime();
      const request = {
        pack: { schemaVersion: 1 as const, tools: { [toolId]: { version, normalizer } } },
        toolId,
        version,
        configurationRef: 'config-v1',
        binding,
        snapshot,
        expiresAt,
        changedFiles,
      };
      const execute = vi.fn(async () => ({
        status: 'succeeded' as const,
        report: Buffer.from(report),
      }));
      const ports = { execute, ingest: h.runtime.ingest };

      try {
        const first = await runToolPackReport(request, ports);
        expect(first.evidence.status).toBe('ready');

        const url = await h.runtime.issueDownload(binding);
        const plaintext = await h.runtime.download(url, binding);
        const downloaded = JSON.parse(Buffer.from(plaintext).toString('utf8')) as Record<
          string,
          unknown
        >;

        expect(downloaded).toMatchObject({
          schemaVersion: 1,
          format: expectedFormat,
          tool: { name: toolId, version },
          toolPack: {
            toolId,
            version,
            normalizer,
            configurationRef: 'config-v1',
            snapshot,
          },
          ...(expectedOrigin ? { origin: expectedOrigin } : {}),
        });
        expect(downloaded.toolPack).toEqual(first.receipt);
        expect(h.objects.putIfAbsent).toHaveBeenCalledOnce();

        // Identical replay succeeds idempotently without writing a new object.
        await runToolPackReport(request, ports);
        expect(h.objects.putIfAbsent).toHaveBeenCalledOnce();

        // Changed configuration pin conflicts on replay for the same binding.
        await expect(
          runToolPackReport({ ...request, configurationRef: 'config-v2' }, ports),
        ).rejects.toMatchObject({ reason: 'conflict' });
      } finally {
        h.runtime.close();
      }
    },
  );
});

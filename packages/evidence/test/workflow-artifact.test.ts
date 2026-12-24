import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile, symlink, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type * as Database from '@ctr/db';
import { runEvidenceCommand } from '../src/cli.js';
import { createEvidenceRuntime, type EvidenceRuntimeOptions } from '../src/runtime.js';
import { selectIngest } from '../src/ingest-selection.js';

// Exercise the same CLI and encrypted runtime as the operator, replacing only external services.
const services = vi.hoisted(() => ({
  adapters: vi.fn(),
  metadata: vi.fn(),
  databaseClose: vi.fn(),
  adaptersClose: vi.fn(),
}));
vi.mock('../src/aws.js', () => ({ createAwsEvidenceAdapters: services.adapters }));
vi.mock('@ctr/db', async (load) => ({
  ...(await load<typeof Database>()),
  openTenantDatabase: () => ({ close: services.databaseClose }),
  createEvidenceMetadataStore: services.metadata,
}));

const binding = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  artifactId: '33333333-3333-4333-8333-333333333333',
  headSha: 'a'.repeat(40),
};
const source = {
  repository: 'owner/repo',
  runId: '123',
  artifactId: '456',
  headSha: binding.headSha,
  member: 'reports/result.json',
};
const changes = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
const now = Date.parse('2030-01-01T00:00:00.000Z');
const cases = [
  {
    args: [] as string[],
    tool: 'scanner',
    bytes: JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'scanner', version: '1' } }, results: [] }],
    }),
    format: 'sarif-2.1.0',
  },
  {
    args: ['junit', 'changes'],
    tool: 'test',
    bytes:
      '<testsuite><testcase name="addition" file="src/example.ts" line="7"><failure message="mismatch"/></testcase></testsuite>',
    format: 'junit-xml',
  },
  {
    args: ['lcov', 'changes'],
    tool: 'coverage',
    bytes: 'SF:src/example.ts\nDA:7,1\nend_of_record\n',
    format: 'lcov',
  },
  {
    args: ['cobertura-xml', 'changes'],
    tool: 'coverage',
    bytes:
      '<coverage><packages><package name="example"><classes><class name="example" filename="src/example.ts"><lines><line number="7" hits="1"/></lines></class></classes></package></packages></coverage>',
    format: 'cobertura-xml',
  },
  {
    args: ['eslint-json', 'changes', 'caller_claimed'],
    tool: 'eslint',
    bytes: JSON.stringify([
      {
        filePath: 'src/example.ts',
        messages: [],
        errorCount: 0,
        warningCount: 0,
        suppressedMessages: [],
      },
    ]),
    format: 'eslint-json',
  },
  {
    args: ['vitest-json', 'changes', 'caller_claimed'],
    tool: 'vitest',
    bytes: JSON.stringify({
      numTotalTestSuites: 0,
      numFailedTestSuites: 0,
      numPassedTestSuites: 0,
      numPendingTestSuites: 0,
      success: true,
      numTotalTests: 0,
      numPassedTests: 0,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [],
    }),
    format: 'vitest-json',
  },
];
function harness() {
  let row: Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>> | undefined;
  let object: Uint8Array | undefined;
  const metadata: EvidenceRuntimeOptions['metadata'] = {
    reserve: vi.fn(async (value) => (row = { ...value, status: 'pending', cipherDigest: null })),
    finalize: vi.fn(
      async (_binding, cipherDigest) => (row = { ...row!, status: 'ready', cipherDigest }),
    ),
    find: vi.fn(async () => row),
  };
  const options: EvidenceRuntimeOptions = {
    metadata,
    objects: {
      putIfAbsent: async (_key, bytes) => {
        object = Buffer.from(bytes);
        return 'created';
      },
      read: async () => object,
    },
    keys: {
      generate: async () => ({
        plaintext: Buffer.alloc(32, 1),
        wrapped: Buffer.alloc(32, 1),
        keyId: 'test',
      }),
      unwrap: async () => Buffer.alloc(32, 1),
    },
    capabilityKey: Buffer.alloc(32, 2),
    downloadOrigin: 'https://example.com',
    now: () => now,
  };
  services.databaseClose.mockClear();
  services.adaptersClose.mockClear();
  services.metadata.mockReturnValue(metadata);
  services.adapters.mockReturnValue({
    ...options,
    readSecret: async (id: string) =>
      id === 'db'
        ? JSON.stringify({ connectionString: 'postgres://localhost/fixture' })
        : Buffer.alloc(32, 2).toString('base64'),
    close: services.adaptersClose,
  });
  return { runtime: createEvidenceRuntime(options), metadata };
}

async function fixture<T>(
  item: (typeof cases)[number],
  run: (f: {
    dir: string;
    config: string;
    manifestPath: string;
    reportPath: string;
    changesPath: string;
    manifest: {
      version: number;
      binding: typeof binding;
      source: typeof source;
      report: { format: string; size: number; sha256: string; origin?: string };
    };
  }) => Promise<T>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-test-'));
  try {
    const config = join(dir, 'config');
    const manifestPath = join(dir, 'manifest');
    const reportPath = join(dir, 'report');
    const changesPath = join(dir, 'changes');
    const format = item.args[0] ?? 'sarif';
    const manifest = {
      version: 1,
      binding,
      source: { ...source, ignored: 'private text' },
      report: {
        format,
        size: Buffer.byteLength(item.bytes),
        sha256: createHash('sha256').update(item.bytes).digest('hex'),
        ...(item.args[2] ? { origin: item.args[2] } : {}),
      },
    };
    await writeFile(
      config,
      JSON.stringify({
        binding,
        expiresAt: '2030-01-01T01:00:00.000Z',
        provenance: { toolName: item.tool, toolVersion: '1', tier: 0 },
        databaseSecretId: 'db',
        capabilityKeySecretId: 'key',
        databaseSchema: 'test',
        downloadOrigin: 'https://example.com',
      }),
    );
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(reportPath, item.bytes);
    await writeFile(changesPath, JSON.stringify(changes));
    return await run({ dir, config, manifestPath, reportPath, changesPath, manifest });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('workflow artifact operator command', () => {
  it.each(cases)('reads, verifies, normalizes and stores $format', async (item) =>
    fixture(item, async (f) => {
      const { runtime } = harness();
      const receipt = await runEvidenceCommand([
        'ingest-workflow',
        f.config,
        f.manifestPath,
        f.reportPath,
        ...(item.args.length ? [f.changesPath] : []),
      ]);
      expect(receipt).toEqual({ status: 'ready', binding, source, report: f.manifest.report });
      expect(services.adaptersClose).toHaveBeenCalledOnce();
      expect(services.databaseClose).toHaveBeenCalledOnce();
      const url = await runtime.issueDownload(binding);
      const stored = JSON.parse(Buffer.from(await runtime.download(url, binding)).toString());
      expect(stored.format).toBe(item.format);
      runtime.close();
    }),
  );
  it.each(cases)('rejects an oversized $format member before storage', async (item) =>
    fixture(item, async (f) => {
      const { runtime, metadata } = harness();
      const size = selectIngest(item.args).limit + 1;
      f.manifest.report.size = size;
      // The declared size must fail before a report is read or hashed.
      await rm(f.reportPath);
      await writeFile(f.manifestPath, JSON.stringify(f.manifest));
      await expect(
        runEvidenceCommand([
          'ingest-workflow',
          f.config,
          f.manifestPath,
          f.reportPath,
          ...(item.args.length ? [f.changesPath] : []),
        ]),
      ).rejects.toMatchObject({ reason: 'invalid' });
      expect(metadata.reserve).not.toHaveBeenCalled();
      runtime.close();
    }),
  );
  it.each([
    'digest',
    'size',
    'head',
    'binding',
    'member',
    'format',
    'manifest-size',
    'report-size',
    'symlink',
    'changes-size',
  ])('rejects %s before storage', async (kind) =>
    fixture(cases[kind === 'changes-size' ? 1 : 0]!, async (f) => {
      const { runtime, metadata } = harness();
      if (kind === 'digest') f.manifest.report.sha256 = '0'.repeat(64);
      if (kind === 'size') f.manifest.report.size++;
      if (kind === 'head') f.manifest.source = { ...source, headSha: 'b'.repeat(40) };
      if (kind === 'binding')
        f.manifest.binding = { ...binding, tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
      if (kind === 'member') f.manifest.source = { ...source, member: '../secret' };
      if (kind === 'format') f.manifest.report.format = 'unknown';
      if (kind === 'report-size') await truncate(f.reportPath, 4 * 1024 * 1024 + 1);
      if (kind === 'symlink') {
        await rm(f.reportPath);
        await symlink(f.config, f.reportPath);
      }
      if (kind === 'changes-size') await truncate(f.changesPath, 1024 * 1024 + 1);
      await writeFile(
        f.manifestPath,
        kind === 'manifest-size' ? Buffer.alloc(16385) : JSON.stringify(f.manifest),
      );
      await expect(
        runEvidenceCommand([
          'ingest-workflow',
          f.config,
          f.manifestPath,
          f.reportPath,
          ...(kind === 'changes-size' ? [f.changesPath] : []),
        ]),
      ).rejects.toThrow();
      expect(metadata.reserve).not.toHaveBeenCalled();
      expect(services.adaptersClose).toHaveBeenCalledOnce();
      expect(services.databaseClose).toHaveBeenCalledOnce();
      runtime.close();
    }),
  );
});

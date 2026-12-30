import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { KeyService } from '../src/envelope.js';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  digest,
  EvidenceRuntimeError,
  type EvidenceObjectStore,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import { normalizeSarif, SARIF_MAX_BYTES } from '../src/sarif.js';
import { selectIngest, selectedReport } from '../src/ingest-selection.js';
import { runThreatPack } from '../src/threat-pack.js';
import { runSupplySnapshotBundle } from '../src/supply-snapshot.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackPorts,
} from '../src/tool-pack-runner.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Binding = Parameters<MetadataStore['find']>[0];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Hook = () => void | Promise<void>;

const binding: Binding = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  artifactId: '33333333-3333-4333-8333-333333333333',
};
const provenance = { toolName: 'owned-scanner', toolVersion: '1.0', tier: 0 as const };
const source = Buffer.from(
  JSON.stringify({
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: provenance.toolName, version: provenance.toolVersion } },
        results: [
          {
            ruleId: 'SEC001',
            level: 'error',
            message: { text: 'Sensitive analysis result; do not log this message.' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: 'src/example.ts' },
                  region: { startLine: 7 },
                },
              },
            ],
          },
        ],
      },
    ],
  }),
);
const START = Date.parse('2030-01-01T00:00:00.000Z');
const expiresAt = new Date(START + 3_600_000).toISOString();
const input = () => ({
  binding: { ...binding },
  sarif: Buffer.from(source),
  provenance,
  expiresAt,
});
const sameBinding = (a: Binding, b: Binding) =>
  a.tenantId === b.tenantId &&
  a.reviewRunId === b.reviewRunId &&
  a.headSha === b.headSha &&
  a.artifactId === b.artifactId;

/** Unit-only ports: real AES wrapping; no claim that this is KMS or durable storage. */
function harness() {
  const clock = { now: START };
  const hooks: {
    afterReserve?: Hook;
    beforePut?: Hook;
    afterPut?: Hook;
    beforeRead?: Hook;
    beforeFinalize?: Hook;
    afterFinalize?: Hook;
    afterGenerate?: Hook;
    afterUnwrap?: Hook;
  } = {};
  const rows = new Map<string, Metadata>();
  const objects = new Map<string, Uint8Array>();
  const putResults: Array<'created' | 'exists'> = [];
  const transferredKeys: Uint8Array[] = [];
  const contexts: Readonly<Record<string, string>>[] = [];
  const rowKey = (value: Binding) => `${value.tenantId}/${value.artifactId}`;
  const metadata: MetadataStore = {
    reserve: vi.fn(async (reservation: Reservation) => {
      const previous = rows.get(rowKey(reservation));
      if (
        previous &&
        (!sameBinding(previous, reservation) ||
          previous.plaintextDigest !== reservation.plaintextDigest ||
          previous.plaintextBytes !== reservation.plaintextBytes ||
          previous.expiresAt !== reservation.expiresAt)
      )
        throw Object.assign(new Error('not for runtime diagnostics'), { reason: 'conflict' });
      const row = previous ?? { ...reservation, status: 'pending' as const, cipherDigest: null };
      rows.set(rowKey(row), row);
      await hooks.afterReserve?.();
      return { ...row };
    }),
    find: vi.fn(async (value: Binding) => {
      const row = rows.get(rowKey(value));
      return row && sameBinding(row, value) ? { ...row } : undefined;
    }),
    finalize: vi.fn(async (value: Binding, cipherDigest: string) => {
      await hooks.beforeFinalize?.();
      const row = rows.get(rowKey(value));
      if (!row || !sameBinding(row, value)) throw new Error('missing metadata');
      if (row.status === 'ready' && row.cipherDigest !== cipherDigest)
        throw Object.assign(new Error('not for runtime diagnostics'), { reason: 'conflict' });
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(rowKey(value), ready);
      await hooks.afterFinalize?.();
      return { ...ready };
    }),
  };
  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key: string, bytes: Uint8Array) => {
      await hooks.beforePut?.();
      if (objects.has(key)) {
        putResults.push('exists');
        return 'exists';
      }
      objects.set(key, Buffer.from(bytes));
      putResults.push('created');
      await hooks.afterPut?.();
      return 'created';
    }),
    read: vi.fn(async (key: string) => {
      await hooks.beforeRead?.();
      const value = objects.get(key);
      return value ? Buffer.from(value) : undefined;
    }),
  };
  const wrappingKey = Buffer.alloc(32, 0x73);
  let sequence = 0;
  const keyService: KeyService = {
    generate: vi.fn(async (context: Readonly<Record<string, string>>) => {
      const plaintext = Buffer.alloc(32, ++sequence);
      const nonce = Buffer.alloc(12, sequence);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const wrapped = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
      contexts.push({ ...context });
      transferredKeys.push(plaintext);
      await hooks.afterGenerate?.();
      return { plaintext, wrapped, keyId: 'unit-only-wrapping-key' };
    }),
    unwrap: vi.fn(
      async (wrapped: Uint8Array, keyId: string, context: Readonly<Record<string, string>>) => {
        if (keyId !== 'unit-only-wrapping-key') throw new Error('unknown key');
        const bytes = Buffer.from(wrapped);
        const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(JSON.stringify(context)));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
        contexts.push({ ...context });
        transferredKeys.push(plaintext);
        await hooks.afterUnwrap?.();
        return plaintext;
      },
    ),
  };
  const capabilityKey = Buffer.alloc(32, 0x45);
  const options: EvidenceRuntimeOptions = {
    metadata,
    objects: objectStore,
    keys: keyService,
    capabilityKey,
    downloadOrigin: 'https://evidence.example.test',
    now: () => clock.now,
  };
  const runtime = createEvidenceRuntime(options);
  const currentRow = () => rows.get(rowKey(binding))!;
  const replaceRow = (changes: Partial<Metadata>) =>
    rows.set(rowKey(binding), { ...currentRow(), ...changes });
  return {
    runtime,
    options,
    metadata,
    objectStore,
    keyService,
    rows,
    objects,
    clock,
    hooks,
    contexts,
    putResults,
    transferredKeys,
    capabilityKey,
    currentRow,
    replaceRow,
  };
}

async function ready() {
  const state = harness();
  await state.runtime.ingest(input());
  const url = await state.runtime.issueDownload(binding);
  return { ...state, url };
}

function signedUrl(state: ReturnType<typeof harness>, claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createHmac('sha256', state.capabilityKey).update(payload).digest('base64url');
  return `${state.options.downloadOrigin}/evidence/download?cap=${payload}.${signature}`;
}

function claims(url: string): Record<string, unknown> {
  const payload = new URL(url).searchParams.get('cap')!.split('.')[0]!;
  return JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
}

describe('encrypted evidence runtime with unit-only storage ports', () => {
  it('rejects oversized SARIF before copying its bytes or touching storage and keys', async () => {
    const state = harness();
    const oversized = new Uint8Array(SARIF_MAX_BYTES + 1);
    const copy = vi.spyOn(Buffer, 'from');
    try {
      await expect(state.runtime.ingest({ ...input(), sarif: oversized })).rejects.toMatchObject({
        reason: 'invalid',
      });
      expect(
        copy.mock.calls.some(
          ([value]) => value instanceof Uint8Array && value.byteLength > SARIF_MAX_BYTES,
        ),
      ).toBe(false);
      expect(state.metadata.reserve).not.toHaveBeenCalled();
      expect(state.keyService.generate).not.toHaveBeenCalled();
      expect(state.objectStore.read).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
  });

  it('encrypts and verifies a signed normalized SARIF roundtrip without exposing original bytes', async () => {
    const state = await ready();
    const stored = state.objects.get(artifactObjectKey(binding))!;
    expect(Buffer.from(stored).equals(source)).toBe(false);
    expect(Buffer.from(stored).includes(Buffer.from('Sensitive analysis result'))).toBe(false);
    const plaintext = await state.runtime.download(state.url, binding);
    expect(JSON.parse(Buffer.from(plaintext).toString())).toEqual({
      schemaVersion: 1,
      sourceDigest: digest(source),
      ...normalizeSarif(source, provenance),
    });
    expect(state.currentRow()).toMatchObject({
      ...binding,
      status: 'ready',
      cipherDigest: digest(stored),
      plaintextDigest: digest(plaintext),
      plaintextBytes: plaintext.byteLength,
      expiresAt,
    });
    expect(state.contexts.every((context) => context.tenantId === binding.tenantId)).toBe(true);
    expect(state.transferredKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
    expect(source.toString()).toContain('Sensitive analysis result');
    plaintext.fill(0);
  });

  it('stores explicitly selected synthetic JUnit, coverage and JSON reports', async () => {
    const changedFiles = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
    const cases = [
      {
        report: {
          kind: 'junit' as const,
          bytes: Buffer.from(
            '<testsuites><testsuite name="preview" tests="2" failures="1"><testcase name="journey"/><testcase name="checkout"><failure message="failed"/></testcase></testsuite></testsuites>',
          ),
          changedFiles: [],
        },
        provenance: { toolName: 'playwright', toolVersion: 'synthetic', tier: 2 as const },
        expected: {
          format: 'junit-xml',
          tier: 2,
          tool: { name: 'playwright', version: 'synthetic' },
          summary: { tests: 2, passed: 1, failed: 1 },
        },
      },
      {
        report: {
          kind: 'junit' as const,
          bytes: Buffer.from(
            '<testsuite><testcase name="addition" file="src/example.ts" line="7"><failure message="mismatch"/></testcase></testsuite>',
          ),
          changedFiles,
        },
        provenance,
        expected: {
          format: 'junit-xml',
          summary: { tests: 1, failed: 1, failingOnChangedLines: 1 },
        },
      },
      {
        report: {
          kind: 'coverage' as const,
          bytes: Buffer.from('SF:src/example.ts\nDA:7,1\nend_of_record\n'),
          changedFiles,
          options: { format: 'lcov' as const },
        },
        provenance,
        expected: { format: 'lcov', summary: { changedLines: 1, changedLinesCovered: 1 } },
      },
      {
        report: {
          kind: 'tool-json' as const,
          bytes: Buffer.from(
            JSON.stringify([
              {
                filePath: 'src/example.ts',
                messages: [
                  { ruleId: 'example', severity: 1, message: 'notice', line: 7, column: 1 },
                ],
                errorCount: 0,
                warningCount: 1,
                suppressedMessages: [],
              },
            ]),
          ),
          changedFiles,
          options: { format: 'eslint-json' as const, origin: 'executed' as const },
        },
        provenance: { toolName: 'eslint', toolVersion: '1.0', tier: 0 as const },
        expected: { format: 'eslint-json', results: [{ name: 'example', change: 'changed_line' }] },
      },
    ];
    for (const { report, provenance: tool, expected } of cases) {
      const state = harness();
      await state.runtime.ingest({ binding, expiresAt, provenance: tool, report });
      const stored = state.objects.get(artifactObjectKey(binding))!;
      expect(Buffer.from(stored).includes(report.bytes)).toBe(false);
      const url = await state.runtime.issueDownload(binding);
      const plaintext = await state.runtime.download(url, binding);
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(report.bytes),
        ...expected,
      });
      expect(state.currentRow()).toMatchObject({ ...binding, status: 'ready' });
      plaintext.fill(0);
    }
  });

  it('roundtrips selected synthetic Cobertura and Vitest reports in the offline runtime', async () => {
    const changedFiles = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
    const cases = [
      {
        args: ['cobertura-xml', 'changes.json'],
        bytes: Buffer.from(
          '<coverage><packages><package name="example"><classes><class name="example" filename="src/example.ts"><lines><line number="7" hits="1"/></lines></class></classes></package></packages></coverage>',
        ),
        tool: provenance,
        expected: {
          format: 'cobertura-xml',
          summary: {
            changedLines: 1,
            changedLinesCovered: 1,
            changedLinesUncovered: 0,
            changedLinesNotInstrumented: 0,
          },
          files: [
            {
              path: 'src/example.ts',
              reported: true,
              covered: [{ start: 7, end: 7 }],
              uncovered: [],
              notInstrumented: [],
            },
          ],
        },
      },
      {
        args: ['vitest-json', 'changes.json', 'caller_claimed'],
        bytes: Buffer.from(
          JSON.stringify({
            numTotalTestSuites: 1,
            numFailedTestSuites: 1,
            numPassedTestSuites: 0,
            numPendingTestSuites: 0,
            success: false,
            numTotalTests: 1,
            numPassedTests: 0,
            numFailedTests: 1,
            numPendingTests: 0,
            numTodoTests: 0,
            testResults: [
              {
                name: 'src/example.ts',
                status: 'failed',
                message: '',
                assertionResults: [
                  {
                    fullName: 'addition',
                    status: 'failed',
                    failureMessages: ['mismatch'],
                    location: { line: 7, column: 1 },
                  },
                ],
              },
            ],
          }),
        ),
        tool: { toolName: 'vitest', toolVersion: '1.0', tier: 0 as const },
        expected: {
          format: 'vitest-json',
          origin: 'caller_claimed',
          results: [
            {
              name: 'addition',
              status: 'failed',
              path: 'src/example.ts',
              startLine: 7,
              endLine: 7,
              change: 'changed_line',
            },
          ],
        },
      },
    ];
    for (const { args, bytes, tool, expected } of cases) {
      const selection = selectIngest(args);
      if (selection.kind === 'sarif') throw new Error('wrong selection');
      const report = selectedReport(selection, bytes, changedFiles);
      const state = harness();
      await state.runtime.ingest({ binding, expiresAt, provenance: tool, report });
      const stored = Buffer.from(state.objects.get(artifactObjectKey(binding))!);
      expect(stored.includes(bytes)).toBe(false);
      const url = await state.runtime.issueDownload(binding);
      const plaintext = await state.runtime.download(url, binding);
      expect(stored.includes(Buffer.from(plaintext))).toBe(false);
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(bytes),
        ...expected,
      });
      expect(state.currentRow()).toMatchObject({ ...binding, status: 'ready' });
      expect(
        state.contexts.every(
          (context) => context.headSha === binding.headSha && context.tenantId === binding.tenantId,
        ),
      ).toBe(true);
      plaintext.fill(0);
    }
  });

  it('roundtrips every declared non-SARIF pack format through the runner and evidence runtime', async () => {
    const schema = JSON.parse(
      readFileSync(new URL('../../../schemas/tool-pack.v1.schema.json', import.meta.url), 'utf8'),
    ) as {
      properties: {
        tools: { additionalProperties: { properties: { normalizer: { enum: string[] } } } };
      };
    };
    const declared = schema.properties.tools.additionalProperties.properties.normalizer.enum;
    const snapshot = {
      tenantId: binding.tenantId,
      reviewRunId: binding.reviewRunId,
      headSha: binding.headSha,
      snapshotId: '44444444-4444-4444-8444-444444444444',
      contentHash: 'b'.repeat(64),
    };
    const changedFiles = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
    const cases = [
      {
        toolId: 'junit-tool',
        format: 'junit',
        report:
          '<testsuite><testcase name="changed failure" file="src/example.ts" line="7"><failure message="assertion failed"/></testcase></testsuite>',
        expected: {
          format: 'junit-xml',
          tier: 0,
          tool: { name: 'junit-tool', version: '2.3.4' },
          summary: { tests: 1, failed: 1, failingOnChangedLines: 1 },
          toolPack: { toolId: 'junit-tool', version: '2.3.4', normalizer: 'junit' },
        },
      },
      {
        toolId: 'lcov-tool',
        format: 'lcov',
        report: 'SF:src/example.ts\nDA:7,0\nend_of_record\n',
        expected: {
          format: 'lcov',
          tier: 0,
          tool: { name: 'lcov-tool', version: '2.3.4' },
          summary: { changedLines: 1, changedLinesUncovered: 1 },
          files: [{ path: 'src/example.ts', uncovered: [{ start: 7, end: 7 }] }],
          toolPack: { toolId: 'lcov-tool', version: '2.3.4', normalizer: 'lcov' },
        },
      },
      {
        toolId: 'cobertura-tool',
        format: 'cobertura-xml',
        report:
          '<coverage><packages><package name="example"><classes><class filename="src/example.ts"><lines><line number="7" hits="1"/></lines></class></classes></package></packages></coverage>',
        expected: {
          format: 'cobertura-xml',
          tier: 0,
          tool: { name: 'cobertura-tool', version: '2.3.4' },
          summary: { changedLines: 1, changedLinesCovered: 1 },
          files: [{ path: 'src/example.ts', covered: [{ start: 7, end: 7 }] }],
          toolPack: { toolId: 'cobertura-tool', version: '2.3.4', normalizer: 'cobertura-xml' },
        },
      },
      {
        toolId: 'eslint',
        format: 'eslint-json',
        report: JSON.stringify([
          {
            filePath: 'src/example.ts',
            messages: [
              { ruleId: 'example-rule', severity: 2, message: 'lint failure', line: 7, column: 1 },
            ],
            errorCount: 1,
            warningCount: 0,
          },
        ]),
        expected: {
          format: 'eslint-json',
          tier: 0,
          origin: 'executed',
          tool: { name: 'eslint', version: '2.3.4' },
          results: [{ name: 'example-rule', change: 'changed_line' }],
          toolPack: { toolId: 'eslint', version: '2.3.4', normalizer: 'eslint-json' },
        },
      },
      {
        toolId: 'vitest',
        format: 'vitest-json',
        report: JSON.stringify({
          numTotalTestSuites: 1,
          numFailedTestSuites: 1,
          numPassedTestSuites: 0,
          numPendingTestSuites: 0,
          success: false,
          numTotalTests: 1,
          numPassedTests: 0,
          numFailedTests: 1,
          numPendingTests: 0,
          numTodoTests: 0,
          testResults: [
            {
              name: 'src/example.ts',
              status: 'failed',
              message: '',
              assertionResults: [
                {
                  fullName: 'changed assertion',
                  status: 'failed',
                  failureMessages: ['mismatch'],
                  location: { line: 7, column: 1 },
                },
              ],
            },
          ],
        }),
        expected: {
          format: 'vitest-json',
          tier: 0,
          origin: 'executed',
          tool: { name: 'vitest', version: '2.3.4' },
          results: [
            {
              name: 'changed assertion',
              status: 'failed',
              path: 'src/example.ts',
              startLine: 7,
              endLine: 7,
              change: 'changed_line',
            },
          ],
          toolPack: { toolId: 'vitest', version: '2.3.4', normalizer: 'vitest-json' },
        },
      },
    ] as const;

    const exercised = cases.map((testCase) => testCase.format).sort();
    expect(exercised).toEqual(declared.filter((format) => format !== 'sarif').sort());

    for (const { toolId, format, report, expected } of cases) {
      const state = harness();
      const reportBytes = Buffer.from(report);
      const execute = vi.fn(
        async (selection: {
          toolId: string;
          version: string;
          snapshot: typeof snapshot;
          maxReportBytes: number;
        }) => {
          expect(selection).toMatchObject({ toolId, version: '2.3.4', snapshot });
          expect(selection.maxReportBytes).toBeGreaterThan(reportBytes.byteLength);
          return { status: 'succeeded' as const, report: reportBytes };
        },
      );
      const result = await runToolPackReport(
        {
          pack: { schemaVersion: 1, tools: { [toolId]: { version: '2.3.4', normalizer: format } } },
          toolId,
          version: '2.3.4',
          configurationRef: 'config-v1',
          snapshot,
          binding,
          expiresAt,
          changedFiles,
        },
        { execute, ingest: state.runtime.ingest },
      );
      expect(result.receipt).toMatchObject({
        toolId,
        version: '2.3.4',
        normalizer: format,
        configurationRef: 'config-v1',
        snapshot,
      });
      expect(execute).toHaveBeenCalledOnce();
      const stored = state.objects.get(artifactObjectKey(binding))!;
      expect(Buffer.from(stored).includes(reportBytes)).toBe(false);
      expect(state.currentRow()).toMatchObject({ ...binding, status: 'ready' });
      const url = await state.runtime.issueDownload(binding);
      const plaintext = await state.runtime.download(url, binding);
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(reportBytes),
        ...expected,
      });
      expect(state.contexts.every((context) => context.headSha === binding.headSha)).toBe(true);
      plaintext.fill(0);
    }
  });

  it('rejects malformed pack output before reserving evidence and incompatible JSON producers before execution', async () => {
    const snapshot = {
      tenantId: binding.tenantId,
      reviewRunId: binding.reviewRunId,
      headSha: binding.headSha,
      snapshotId: '44444444-4444-4444-8444-444444444444',
      contentHash: 'b'.repeat(64),
    };
    const base = {
      pack: {
        schemaVersion: 1 as const,
        tools: { 'junit-tool': { version: '2.3.4', normalizer: 'junit' as const } },
      },
      toolId: 'junit-tool',
      version: '2.3.4',
      configurationRef: 'config-v1',
      snapshot,
      binding,
      expiresAt,
      changedFiles: [],
    };
    const state = harness();
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: Buffer.from('<testsuite><testcase>'),
    }));
    await expect(
      runToolPackReport(base, { execute, ingest: state.runtime.ingest }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(execute).toHaveBeenCalledOnce();
    expect(state.metadata.reserve).not.toHaveBeenCalled();
    expect(state.keyService.generate).not.toHaveBeenCalled();
    expect(state.objectStore.putIfAbsent).not.toHaveBeenCalled();

    const incompatibleState = harness();
    const incompatibleExecute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: Buffer.from('[]'),
    }));
    await expect(
      runToolPackReport(
        {
          ...base,
          pack: {
            schemaVersion: 1,
            tools: { eslint: { version: '2.3.4', normalizer: 'vitest-json' } },
          },
          toolId: 'eslint',
        },
        { execute: incompatibleExecute, ingest: incompatibleState.runtime.ingest },
      ),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);
    expect(incompatibleExecute).not.toHaveBeenCalled();
    expect(incompatibleState.metadata.reserve).not.toHaveBeenCalled();
  });

  it('normalizes Tier 1 test and coverage reports before storage and rejects malformed reports without effects', async () => {
    const cases = [
      {
        args: ['junit', 'changes.json'],
        bytes: Buffer.from('<testsuite><testcase name="a"><failure/></testcase></testsuite>'),
        expected: { format: 'junit-xml', tier: 1, summary: { tests: 1, failed: 1 } },
      },
      {
        args: ['lcov', 'changes.json'],
        bytes: Buffer.from('SF:src/example.ts\nDA:7,0\nend_of_record\n'),
        expected: { format: 'lcov', tier: 1, summary: { changedLinesUncovered: 1 } },
      },
    ];
    for (const { args, bytes, expected } of cases) {
      const selection = selectIngest(args);
      if (selection.kind === 'sarif') throw new Error('wrong selection');
      const changedFiles = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
      const tool = { ...provenance, tier: 1 as const };
      const state = harness();
      const report = selectedReport(selection, bytes, changedFiles);
      await state.runtime.ingest({ binding, expiresAt, provenance: tool, report });
      const url = await state.runtime.issueDownload(binding);
      const plaintext = await state.runtime.download(url, binding);
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(bytes),
        ...expected,
      });
      plaintext.fill(0);

      const refused = harness();
      const invalid = selectedReport(selection, Buffer.from('invalid report'), changedFiles);
      await expect(
        refused.runtime.ingest({ binding, expiresAt, provenance: tool, report: invalid }),
      ).rejects.toMatchObject({ reason: 'invalid' });
      expect(refused.metadata.reserve).not.toHaveBeenCalled();
      expect(refused.keyService.generate).not.toHaveBeenCalled();
      expect(refused.objectStore.read).not.toHaveBeenCalled();
      expect(refused.objectStore.putIfAbsent).not.toHaveBeenCalled();
    }
  });

  it('rejects a report selected with the wrong parser before reserving storage', async () => {
    const state = harness();
    await expect(
      state.runtime.ingest({
        binding,
        expiresAt,
        provenance,
        report: {
          kind: 'junit',
          bytes: Buffer.from('SF:src/example.ts\nDA:7,1\nend_of_record\n'),
          changedFiles: [],
        },
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(state.metadata.reserve).not.toHaveBeenCalled();
  });

  it('durably reserves pending metadata before any key generation or object upload', async () => {
    const state = harness();
    state.hooks.afterGenerate = () => {
      expect(state.currentRow().status).toBe('pending');
      expect(state.objects.size).toBe(0);
    };
    state.hooks.beforePut = () => {
      expect(state.currentRow().status).toBe('pending');
      expect(state.metadata.finalize).not.toHaveBeenCalled();
    };
    await state.runtime.ingest(input());
    expect(state.currentRow().status).toBe('ready');
  });

  it('replays the same immutable identity without another upload or data key', async () => {
    const state = harness();
    const first = await state.runtime.ingest(input());
    const object = Buffer.from(state.objects.get(artifactObjectKey(binding))!);
    const second = await state.runtime.ingest(input());
    expect(second).toEqual(first);
    expect(state.objects.get(artifactObjectKey(binding))).toEqual(object);
    expect(state.keyService.generate).toHaveBeenCalledTimes(1);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
  });

  it.each(['source', 'expiry'] as const)(
    'rejects changed %s for an existing identity',
    async (field) => {
      const state = await ready();
      const changed = input();
      if (field === 'source') changed.sarif = Buffer.concat([source, Buffer.from(' ')]);
      else changed.expiresAt = new Date(Date.parse(expiresAt) + 1).toISOString();
      await expect(state.runtime.ingest(changed)).rejects.toMatchObject({ reason: 'conflict' });
      expect(state.objects.size).toBe(1);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
    },
  );

  it('concurrent conditional creation converges on the one winning encrypted object', async () => {
    const state = harness();
    const results = await Promise.all([
      state.runtime.ingest(input()),
      state.runtime.ingest(input()),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(state.objects.size).toBe(1);
    expect(state.putResults.sort()).toEqual(['created', 'exists']);
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);
    expect(state.currentRow().cipherDigest).toBe(digest(state.objects.values().next().value!));
  });

  it('recovers an accepted upload whose transport reported failure without overwriting or false readiness', async () => {
    const state = harness();
    state.hooks.afterPut = () => {
      throw new Error('provider diagnostic with sensitive evidence body');
    };
    const failure: unknown = await state.runtime.ingest(input()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EvidenceRuntimeError);
    expect(failure).toMatchObject({ reason: 'unavailable' });
    expect((failure as Error).message).toBe('Evidence unavailable');
    expect((failure as Error).cause).toBeUndefined();
    expect(state.currentRow().status).toBe('pending');
    expect(state.objects.size).toBe(1);
    expect(state.metadata.finalize).not.toHaveBeenCalled();
    delete state.hooks.afterPut;
    await expect(state.runtime.ingest(input())).resolves.toMatchObject({ status: 'ready' });
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
    expect(state.keyService.generate).toHaveBeenCalledTimes(1);
  });

  it('retains a pending receipt if object upload fails before acceptance', async () => {
    const state = harness();
    state.hooks.beforePut = () => {
      throw new Error('service unavailable');
    };
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'unavailable' });
    expect(state.currentRow().status).toBe('pending');
    expect(state.objects.size).toBe(0);
    await expect(state.runtime.issueDownload(binding)).rejects.toMatchObject({ reason: 'denied' });
  });

  it('retains pending state when finalization fails and recovers without another object upload', async () => {
    const state = harness();
    state.hooks.beforeFinalize = () => {
      throw new Error('database commit unavailable; sensitive diagnostic omitted');
    };
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'unavailable' });
    expect(state.currentRow().status).toBe('pending');
    expect(state.objects.size).toBe(1);
    await expect(state.runtime.issueDownload(binding)).rejects.toMatchObject({ reason: 'denied' });
    delete state.hooks.beforeFinalize;
    await expect(state.runtime.ingest(input())).resolves.toMatchObject({ status: 'ready' });
    expect(state.keyService.generate).toHaveBeenCalledTimes(1);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['tenantId', '44444444-4444-4444-8444-444444444444'],
    ['artifactId', '66666666-6666-4666-8666-666666666666'],
  ])('rejects an existing encrypted object copied into another %s prefix', async (field, value) => {
    const state = await ready();
    const other = { ...binding, [field]: value };
    const stored = state.objects.get(artifactObjectKey(binding))!;
    state.objects.set(artifactObjectKey(other), Buffer.from(stored));
    await expect(state.runtime.ingest({ ...input(), binding: other })).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await expect(state.runtime.issueDownload(other)).rejects.toMatchObject({ reason: 'denied' });
    expect(state.rows.get(`${other.tenantId}/${other.artifactId}`)?.status).toBe('pending');
    expect(state.keyService.generate).toHaveBeenCalledTimes(1);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
  });

  it('rejects a pending corrupt object and leaves its immutable bytes and pending state intact', async () => {
    const state = harness();
    state.objects.set(artifactObjectKey(binding), Buffer.from('corrupt immutable object'));
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'unavailable' });
    expect(state.currentRow().status).toBe('pending');
    expect(state.keyService.generate).not.toHaveBeenCalled();
    expect(state.objectStore.putIfAbsent).not.toHaveBeenCalled();
    expect(Buffer.from(state.objects.get(artifactObjectKey(binding))!).toString()).toBe(
      'corrupt immutable object',
    );
  });

  it.each(['missing', 'ciphertext', 'cipherDigest', 'plaintextDigest', 'plaintextBytes'] as const)(
    'does not release plaintext when ready %s is inconsistent',
    async (caseName) => {
      const state = await ready();
      const key = artifactObjectKey(binding);
      if (caseName === 'missing') state.objects.delete(key);
      if (caseName === 'ciphertext') {
        const object = Buffer.from(state.objects.get(key)!);
        object[object.length - 2] = object[object.length - 2]! ^ 1;
        state.objects.set(key, object);
      }
      if (caseName === 'cipherDigest') state.replaceRow({ cipherDigest: '0'.repeat(64) });
      if (caseName === 'plaintextDigest') state.replaceRow({ plaintextDigest: '0'.repeat(64) });
      if (caseName === 'plaintextBytes')
        state.replaceRow({ plaintextBytes: state.currentRow().plaintextBytes + 1 });
      await expect(state.runtime.download(state.url, binding)).rejects.toMatchObject({
        reason: caseName === 'cipherDigest' ? 'denied' : 'unavailable',
      });
    },
  );

  it('refuses to replay a ready receipt if its object disappeared', async () => {
    const state = await ready();
    state.objects.clear();
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'unavailable' });
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
  });

  it('cancels before reservation without creating an object or requesting any key', async () => {
    const state = harness();
    await expect(state.runtime.ingest(input(), AbortSignal.abort())).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(state.rows.size).toBe(0);
    expect(state.objects.size).toBe(0);
    expect(state.keyService.generate).not.toHaveBeenCalled();
  });

  it('does not issue a capability when cancellation arrives while metadata lookup is pending', async () => {
    const state = await ready();
    const controller = new AbortController();
    vi.mocked(state.metadata.find).mockImplementationOnce(async () => {
      controller.abort();
      return { ...state.currentRow() };
    });
    await expect(state.runtime.issueDownload(binding, 60, controller.signal)).rejects.toMatchObject(
      {
        reason: 'cancelled',
      },
    );
  });

  it.each(['afterReserve', 'afterGenerate', 'afterPut'] as const)(
    'cancellation at %s preserves pending state and never finalizes',
    async (point) => {
      const state = harness();
      const controller = new AbortController();
      state.hooks[point] = () => controller.abort();
      await expect(state.runtime.ingest(input(), controller.signal)).rejects.toMatchObject({
        reason: 'cancelled',
      });
      expect(state.currentRow().status).toBe('pending');
      expect(state.objects.size).toBe(point === 'afterPut' ? 1 : 0);
      expect(state.metadata.finalize).not.toHaveBeenCalled();
      expect(state.transferredKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
      delete state.hooks[point];
      await expect(state.runtime.ingest(input())).resolves.toMatchObject({ status: 'ready' });
    },
  );

  it('does not report completion when cancellation arrives after metadata commit', async () => {
    const state = harness();
    const controller = new AbortController();
    state.hooks.afterFinalize = () => controller.abort();
    await expect(state.runtime.ingest(input(), controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(state.currentRow().status).toBe('ready');
    delete state.hooks.afterFinalize;
    await expect(state.runtime.ingest(input())).resolves.toMatchObject({ status: 'ready' });
    expect(state.objects.size).toBe(1);
  });

  it('leaves an expired pending upload pending instead of finalizing it', async () => {
    const state = harness();
    state.hooks.afterUnwrap = () => {
      state.clock.now = Date.parse(expiresAt);
    };
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'denied' });
    expect(state.currentRow().status).toBe('pending');
    expect(state.objects.size).toBe(1);
    expect(state.metadata.finalize).not.toHaveBeenCalled();
    await expect(state.runtime.issueDownload(binding)).rejects.toMatchObject({ reason: 'denied' });
  });

  it.each(['beforeRead', 'afterUnwrap'] as const)(
    'download cancellation at %s never releases plaintext',
    async (point) => {
      const state = await ready();
      const controller = new AbortController();
      state.hooks[point] = () => controller.abort();
      await expect(
        state.runtime.download(state.url, binding, controller.signal),
      ).rejects.toMatchObject({
        reason: 'cancelled',
      });
      expect(state.transferredKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
    },
  );

  it.each(['capability', 'artifact'] as const)(
    'rechecks %s expiry after asynchronous key unwrapping',
    async (expiry) => {
      const state = await ready();
      state.hooks.afterUnwrap = () => {
        state.clock.now = expiry === 'capability' ? START + 60_000 : Date.parse(expiresAt);
      };
      await expect(state.runtime.download(state.url, binding)).rejects.toMatchObject({
        reason: 'denied',
      });
      expect(state.transferredKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
    },
  );

  it.each([
    ['tenantId', '44444444-4444-4444-8444-444444444444'],
    ['reviewRunId', '55555555-5555-4555-8555-555555555555'],
    ['artifactId', '66666666-6666-4666-8666-666666666666'],
    ['headSha', 'b'.repeat(40)],
  ])(
    'rejects a signed capability presented with another %s before object access',
    async (field, value) => {
      const state = await ready();
      vi.mocked(state.objectStore.read).mockClear();
      vi.mocked(state.keyService.unwrap).mockClear();
      const other = { ...binding, [field]: value };
      await expect(state.runtime.download(state.url, other)).rejects.toMatchObject({
        reason: 'denied',
      });
      await expect(state.runtime.issueDownload(other)).rejects.toMatchObject({ reason: 'denied' });
      expect(state.objectStore.read).not.toHaveBeenCalled();
      expect(state.keyService.unwrap).not.toHaveBeenCalled();
    },
  );

  it('rejects a modified signed payload rather than trusting its tenant claim', async () => {
    const state = await ready();
    const parsed = new URL(state.url);
    const token = parsed.searchParams.get('cap')!;
    const changedClaims = { ...claims(state.url), tenantId: '4'.repeat(36) };
    parsed.searchParams.set(
      'cap',
      `${Buffer.from(JSON.stringify(changedClaims)).toString('base64url')}.${token.split('.')[1]}`,
    );
    await expect(state.runtime.download(parsed.href, binding)).rejects.toMatchObject({
      reason: 'denied',
    });
  });

  it.each([
    { version: 2 },
    { expires: Math.floor(START / 1000) },
    { issuedAt: Math.floor(START / 1000) + 1 },
    { expires: Math.floor(START / 1000) + 61 },
    { issuedAt: '2030' },
    { cipherDigest: 'f'.repeat(64) },
  ])('rejects invalid but correctly signed claims %s', async (changes) => {
    const state = await ready();
    const url = signedUrl(state, { ...claims(state.url), ...changes });
    await expect(state.runtime.download(url, binding)).rejects.toMatchObject({ reason: 'denied' });
  });

  it.each([
    'origin',
    'path',
    'duplicate',
    'extra',
    'credentials',
    'fragment',
    'long',
    'malformed',
  ] as const)('rejects an unauthorized download URL %s', async (change) => {
    const state = await ready();
    const parsed = new URL(state.url);
    if (change === 'origin') parsed.hostname = 'different.example.test';
    if (change === 'path') parsed.pathname = '/evidence/another-download';
    if (change === 'duplicate') parsed.searchParams.append('cap', parsed.searchParams.get('cap')!);
    if (change === 'extra') parsed.searchParams.append('debug', '1');
    if (change === 'credentials') parsed.username = 'untrusted';
    if (change === 'fragment') parsed.hash = '#fragment';
    if (change === 'long') parsed.searchParams.set('cap', 'a'.repeat(2048));
    const url = change === 'malformed' ? 'this is not a URL' : parsed.href;
    vi.mocked(state.objectStore.read).mockClear();
    await expect(state.runtime.download(url, binding)).rejects.toMatchObject({ reason: 'denied' });
    expect(state.objectStore.read).not.toHaveBeenCalled();
  });

  it('denies an already expired capability before reading encrypted bytes', async () => {
    const state = await ready();
    state.clock.now += 60_000;
    vi.mocked(state.objectStore.read).mockClear();
    await expect(state.runtime.download(state.url, binding)).rejects.toMatchObject({
      reason: 'denied',
    });
    expect(state.objectStore.read).not.toHaveBeenCalled();
  });

  it('does not issue a capability lasting beyond artifact retention', async () => {
    const state = await ready();
    state.clock.now = Date.parse(expiresAt) - 10_000;
    const url = await state.runtime.issueDownload(binding, 60);
    expect(claims(url).expires).toBe(Math.floor(Date.parse(expiresAt) / 1000));
  });

  it.each([
    new Date(START).toISOString(),
    new Date(START - 1).toISOString(),
    new Date(START + 30 * 86_400_000 + 1).toISOString(),
    '2030-01-01T00:00:01Z',
    'not a date',
  ])('rejects expired, over-retained or noncanonical artifact expiry %s', async (expiry) => {
    const state = harness();
    await expect(state.runtime.ingest({ ...input(), expiresAt: expiry })).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(state.metadata.reserve).not.toHaveBeenCalled();
    expect(state.objects.size).toBe(0);
  });

  it('rejects malformed SARIF before reserving metadata or generating a key', async () => {
    const state = harness();
    await expect(
      state.runtime.ingest({ ...input(), sarif: Buffer.from('{"secret":"do not report",}') }),
    ).rejects.toMatchObject({ reason: 'invalid' });
    expect(state.metadata.reserve).not.toHaveBeenCalled();
    expect(state.keyService.generate).not.toHaveBeenCalled();
  });

  it.each([0, 61, -1, 1.5, NaN])('rejects unsafe capability TTL %s', async (ttl) => {
    const state = await ready();
    await expect(state.runtime.issueDownload(binding, ttl)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it.each([null, undefined, 42, [], {}, { ...binding, headSha: 42 }, { ...binding, tenantId: {} }])(
    'rejects invalid binding types before metadata access %s',
    async (value) => {
      const state = harness();
      const invalid = value as Binding;
      await expect(state.runtime.ingest({ ...input(), binding: invalid })).rejects.toMatchObject({
        reason: 'invalid',
      });
      await expect(state.runtime.issueDownload(invalid)).rejects.toMatchObject({
        reason: 'invalid',
      });
      await expect(
        state.runtime.download('https://evidence.example.test', invalid),
      ).rejects.toMatchObject({
        reason: 'invalid',
      });
      expect(state.metadata.reserve).not.toHaveBeenCalled();
      expect(state.metadata.find).not.toHaveBeenCalled();
    },
  );

  it.each([
    'http://example.test',
    'http://localhost',
    'file:///tmp/evidence',
    'https://user:secret@example.test',
    'https://example.test/subpath',
    'https://example.test?query=1',
    'https://example.test#fragment',
  ])('rejects an unsafe deployment origin %s', (downloadOrigin) => {
    const state = harness();
    expect(() => createEvidenceRuntime({ ...state.options, downloadOrigin })).toThrow(
      'Evidence invalid',
    );
  });

  it('supports explicitly configured IPv4 loopback HTTP for local service tests', async () => {
    const state = harness();
    const runtime = createEvidenceRuntime({
      ...state.options,
      downloadOrigin: 'http://127.0.0.1:3456',
    });
    await runtime.ingest(input());
    const url = await runtime.issueDownload(binding);
    expect(new URL(url).origin).toBe('http://127.0.0.1:3456');
    const plaintext = await runtime.download(url, binding);
    expect(digest(plaintext)).toBe(state.currentRow().plaintextDigest);
    plaintext.fill(0);
  });

  it('copies the capability key and refuses operations after close', async () => {
    const state = await ready();
    state.capabilityKey.fill(0);
    const plaintext = await state.runtime.download(state.url, binding);
    plaintext.fill(0);
    state.runtime.close();
    await expect(state.runtime.download(state.url, binding)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    await expect(state.runtime.ingest(input())).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(state.runtime.issueDownload(binding)).rejects.toMatchObject({
      reason: 'unavailable',
    });
  });

  it('does not release plaintext when the runtime closes during key unwrapping', async () => {
    const state = await ready();
    state.hooks.afterUnwrap = () => state.runtime.close();
    await expect(state.runtime.download(state.url, binding)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(state.transferredKeys.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });
});

describe('threat pack roundtrip through encrypted evidence runtime', () => {
  const threatBindings = {
    semgrep: { ...binding },
    gitleaks: { ...binding, artifactId: '77777777-7777-4777-8777-777777777777' },
  };
  const threatSnapshot = {
    tenantId: binding.tenantId,
    reviewRunId: binding.reviewRunId,
    headSha: binding.headSha,
    snapshotId: '88888888-8888-4888-8888-888888888888',
    contentHash: 'c'.repeat(64),
  };
  const syntheticSarif = (toolId: string, version: string, ruleId: string, message: string) =>
    Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: toolId, version } },
            results: [
              {
                ruleId,
                level: 'warning',
                message: { text: message },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'src/example.ts' },
                      region: { startLine: 7 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
  const makeRequest = (overrides?: { semgrepVersion?: string; platformConfigRef?: string }) => {
    const semgrepVersion = overrides?.semgrepVersion ?? '1.2.3';
    const gitleaksVersion = '2.3.4';
    return {
      pack: {
        schemaVersion: 1 as const,
        tools: {
          semgrep: { version: semgrepVersion, normalizer: 'sarif' as const },
          gitleaks: { version: gitleaksVersion, normalizer: 'sarif' as const },
        },
      },
      versions: { semgrep: semgrepVersion, gitleaks: gitleaksVersion },
      snapshot: threatSnapshot,
      repositoryIdentity: { baseRepositoryId: '100', headRepositoryId: '200' },
      repositoryConfigRef: 'repo-config-ignored',
      platformConfigRef: overrides?.platformConfigRef ?? 'platform-threat-v1',
      bindings: threatBindings,
      expiresAt,
      changedFiles: [],
    };
  };

  it('stores separate fork-pinned outputs, reuses immutable artifacts on replay, and rejects pin changes without replacement', async () => {
    const state = harness();
    const reports = {
      semgrep: syntheticSarif(
        'semgrep',
        '1.2.3',
        'SG001',
        'Synthetic Semgrep finding; do not store in plaintext.',
      ),
      gitleaks: syntheticSarif(
        'gitleaks',
        '2.3.4',
        'GL001',
        'Synthetic Gitleaks finding; do not store in plaintext.',
      ),
    };
    const execute = vi.fn(async (input: { toolId: string; version: string }) => ({
      status: 'succeeded' as const,
      report: input.toolId === 'semgrep' ? reports.semgrep : reports.gitleaks,
    }));

    const first = await runThreatPack(makeRequest(), {
      execute,
      ingest: state.runtime.ingest,
    });
    expect(first.status).toBe('complete');
    if (first.status !== 'complete') throw new Error('expected complete');
    expect(first.configuration).toEqual({
      source: 'platform',
      configurationRef: 'platform-threat-v1',
    });
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [callInput] of execute.mock.calls) {
      expect(callInput).toMatchObject({
        configuration: { source: 'platform', configurationRef: 'platform-threat-v1' },
        snapshot: threatSnapshot,
      });
    }
    expect(state.objects.size).toBe(2);
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);

    const semgrepKey = artifactObjectKey(threatBindings.semgrep);
    const gitleaksKey = artifactObjectKey(threatBindings.gitleaks);
    const semgrepStored = Buffer.from(state.objects.get(semgrepKey)!);
    const gitleaksStored = Buffer.from(state.objects.get(gitleaksKey)!);
    expect(semgrepStored.includes(Buffer.from('Synthetic Semgrep finding'))).toBe(false);
    expect(gitleaksStored.includes(Buffer.from('Synthetic Gitleaks finding'))).toBe(false);

    for (const tool of ['semgrep', 'gitleaks'] as const) {
      const toolBinding = threatBindings[tool];
      const expectedVersion = tool === 'semgrep' ? '1.2.3' : '2.3.4';
      const expectedRule = tool === 'semgrep' ? 'SG001' : 'GL001';
      const url = await state.runtime.issueDownload(toolBinding);
      const plaintext = await state.runtime.download(url, toolBinding);
      try {
        const stored = JSON.parse(Buffer.from(plaintext).toString()) as Record<string, unknown>;
        expect(stored).toMatchObject({
          schemaVersion: 1,
          sourceDigest: digest(reports[tool]),
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: tool, version: expectedVersion },
          toolPack: {
            toolId: tool,
            version: expectedVersion,
            normalizer: 'sarif',
            configurationRef: 'platform-threat-v1',
            snapshot: threatSnapshot,
          },
          results: [{ ruleId: expectedRule }],
        });
        expect(stored.toolPack).toEqual(first.reports[tool].receipt);
      } finally {
        plaintext.fill(0);
      }
    }

    const replay = await runThreatPack(makeRequest(), {
      execute,
      ingest: state.runtime.ingest,
    });
    expect(replay.status).toBe('complete');
    if (replay.status !== 'complete') throw new Error('expected complete');
    expect(replay.reports.semgrep.evidence).toEqual(first.reports.semgrep.evidence);
    expect(replay.reports.gitleaks.evidence).toEqual(first.reports.gitleaks.evidence);
    expect(state.objects.size).toBe(2);
    expect(state.objects.get(semgrepKey)).toEqual(semgrepStored);
    expect(state.objects.get(gitleaksKey)).toEqual(gitleaksStored);
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);

    const changedExecute = vi.fn(async (input: { toolId: string; version: string }) => ({
      status: 'succeeded' as const,
      report:
        input.toolId === 'semgrep'
          ? syntheticSarif(
              'semgrep',
              input.version,
              'SG001',
              'Synthetic Semgrep finding; do not store in plaintext.',
            )
          : reports.gitleaks,
    }));
    const changedPin = await runThreatPack(makeRequest({ semgrepVersion: '1.2.4' }), {
      execute: changedExecute,
      ingest: state.runtime.ingest,
    });
    expect(changedPin).toMatchObject({
      status: 'partial',
      configuration: { source: 'platform', configurationRef: 'platform-threat-v1' },
      reports: {
        semgrep: { status: 'failed', reason: 'ingestion_failed' },
        gitleaks: { status: 'succeeded' },
      },
    });
    await expect(
      state.runtime.ingest({
        binding: threatBindings.semgrep,
        expiresAt,
        provenance: { toolName: 'semgrep', toolVersion: '1.2.3', tier: 0 },
        sarif: reports.semgrep,
        toolPack: {
          ...first.reports.semgrep.receipt,
          configurationRef: 'platform-threat-v2',
        },
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.objects.size).toBe(2);
    expect(state.objects.get(semgrepKey)).toEqual(semgrepStored);
    expect(state.objects.get(gitleaksKey)).toEqual(gitleaksStored);
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);

    const afterConflictUrl = await state.runtime.issueDownload(threatBindings.semgrep);
    const afterConflictBytes = await state.runtime.download(
      afterConflictUrl,
      threatBindings.semgrep,
    );
    try {
      expect(JSON.parse(Buffer.from(afterConflictBytes).toString())).toMatchObject({
        toolPack: first.reports.semgrep.receipt,
      });
    } finally {
      afterConflictBytes.fill(0);
    }
  });

  it('returns partial results when a sibling SARIF report is malformed and leaves no side effects for the failed artifact', async () => {
    const state = harness();
    const validGitleaks = syntheticSarif(
      'gitleaks',
      '2.3.4',
      'GL002',
      'Synthetic Gitleaks finding in partial run.',
    );
    const execute = vi.fn(async (input: { toolId: string }) => ({
      status: 'succeeded' as const,
      report: input.toolId === 'semgrep' ? Buffer.from('{malformed') : validGitleaks,
    }));

    const result = await runThreatPack(makeRequest(), {
      execute,
      ingest: state.runtime.ingest,
    });
    expect(result).toMatchObject({
      status: 'partial',
      configuration: { source: 'platform', configurationRef: 'platform-threat-v1' },
      reports: {
        semgrep: { status: 'failed', reason: 'ingestion_failed' },
        gitleaks: {
          status: 'succeeded',
          receipt: {
            toolId: 'gitleaks',
            version: '2.3.4',
            normalizer: 'sarif',
            configurationRef: 'platform-threat-v1',
            snapshot: threatSnapshot,
          },
          evidence: { status: 'ready' },
        },
      },
    });
    expect(state.objects.size).toBe(1);
    expect(state.rows.size).toBe(1);
    expect(state.keyService.generate).toHaveBeenCalledTimes(1);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
    await expect(state.runtime.issueDownload(threatBindings.semgrep)).rejects.toMatchObject({
      reason: 'denied',
    });

    const url = await state.runtime.issueDownload(threatBindings.gitleaks);
    const plaintext = await state.runtime.download(url, threatBindings.gitleaks);
    try {
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        schemaVersion: 1,
        sourceDigest: digest(validGitleaks),
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        tier: 0,
        tool: { name: 'gitleaks', version: '2.3.4' },
        toolPack: {
          toolId: 'gitleaks',
          version: '2.3.4',
          normalizer: 'sarif',
          configurationRef: 'platform-threat-v1',
          snapshot: threatSnapshot,
        },
        results: [{ ruleId: 'GL002' }],
      });
    } finally {
      plaintext.fill(0);
    }
  });

  it.each(['afterPut', 'afterFinalize'] as const)(
    'reports partial work and recovers a cancelled %s interruption through the runtime',
    async (point) => {
      const state = harness();
      const reports = {
        semgrep: syntheticSarif('semgrep', '1.2.3', 'SG003', 'Synthetic interrupted Semgrep.'),
        gitleaks: syntheticSarif('gitleaks', '2.3.4', 'GL003', 'Synthetic recovered Gitleaks.'),
      };
      const execute = vi.fn(async (input: { toolId: string }) => ({
        status: 'succeeded' as const,
        report: reports[input.toolId as keyof typeof reports],
      }));
      const controller = new AbortController();
      state.hooks[point] = () => controller.abort();

      const interrupted = await runThreatPack(
        makeRequest(),
        { execute, ingest: state.runtime.ingest },
        controller.signal,
      );
      expect(interrupted).toMatchObject({
        status: 'partial',
        configuration: { source: 'platform', configurationRef: 'platform-threat-v1' },
        reports: {
          semgrep: { status: 'failed', reason: 'cancelled' },
          gitleaks: { status: 'failed', reason: 'cancelled' },
        },
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]?.[0]).toMatchObject({
        toolId: 'semgrep',
        version: '1.2.3',
        configuration: { source: 'platform', configurationRef: 'platform-threat-v1' },
      });

      const semgrepKey = artifactObjectKey(threatBindings.semgrep);
      const gitleaksKey = artifactObjectKey(threatBindings.gitleaks);
      const objectAfterInterrupt = state.objects.get(semgrepKey);
      expect(state.objects.size).toBe(1);
      expect(state.objects.has(gitleaksKey)).toBe(false);
      expect(
        state.rows.get(`${binding.tenantId}/${threatBindings.semgrep.artifactId}`)?.status,
      ).toBe(point === 'afterFinalize' ? 'ready' : 'pending');
      expect(state.rows.has(`${binding.tenantId}/${threatBindings.gitleaks.artifactId}`)).toBe(
        false,
      );
      if (point === 'afterFinalize')
        await expect(state.runtime.issueDownload(threatBindings.semgrep)).resolves.toContain(
          '/evidence/download?cap=',
        );
      else
        await expect(state.runtime.issueDownload(threatBindings.semgrep)).rejects.toMatchObject({
          reason: 'denied',
        });
      await expect(state.runtime.issueDownload(threatBindings.gitleaks)).rejects.toMatchObject({
        reason: 'denied',
      });

      delete state.hooks[point];
      const replay = await runThreatPack(makeRequest(), {
        execute,
        ingest: state.runtime.ingest,
      });
      expect(replay.status).toBe('complete');
      if (replay.status !== 'complete') throw new Error('expected complete replay');
      expect(execute).toHaveBeenCalledTimes(3);
      expect(execute.mock.calls.slice(1).map(([call]) => call.toolId)).toEqual([
        'semgrep',
        'gitleaks',
      ]);
      expect(state.objects.size).toBe(2);
      expect(state.objects.get(semgrepKey)).toEqual(objectAfterInterrupt);
      const gitleaksStored = Buffer.from(state.objects.get(gitleaksKey)!);
      expect(
        state.rows.get(`${binding.tenantId}/${threatBindings.semgrep.artifactId}`)?.status,
      ).toBe('ready');
      expect(
        state.rows.get(`${binding.tenantId}/${threatBindings.gitleaks.artifactId}`)?.status,
      ).toBe('ready');
      expect(state.keyService.generate).toHaveBeenCalledTimes(2);
      expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);

      for (const tool of ['semgrep', 'gitleaks'] as const) {
        const toolBinding = threatBindings[tool];
        const url = await state.runtime.issueDownload(toolBinding);
        const plaintext = await state.runtime.download(url, toolBinding);
        try {
          expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
            source: 'static_tool',
            evidenceLevel: 'static_tool',
            tool: { name: tool, version: tool === 'semgrep' ? '1.2.3' : '2.3.4' },
            toolPack: {
              toolId: tool,
              version: tool === 'semgrep' ? '1.2.3' : '2.3.4',
              configurationRef: 'platform-threat-v1',
              snapshot: threatSnapshot,
            },
          });
        } finally {
          plaintext.fill(0);
        }
      }

      const changedPinExecute = vi.fn(async () => ({
        status: 'succeeded' as const,
        report: syntheticSarif('semgrep', '1.2.4', 'SG003', 'Changed pin must not replace.'),
      }));
      const changedPin = await runThreatPack(makeRequest({ semgrepVersion: '1.2.4' }), {
        execute: changedPinExecute,
        ingest: state.runtime.ingest,
      });
      expect(changedPin).toMatchObject({
        status: 'partial',
        reports: { semgrep: { status: 'failed', reason: 'ingestion_failed' } },
      });
      expect(changedPinExecute).toHaveBeenCalledTimes(2);
      expect(state.objects.get(semgrepKey)).toEqual(objectAfterInterrupt);
      expect(state.objects.get(gitleaksKey)).toEqual(gitleaksStored);
      expect(state.objects.size).toBe(2);
    },
  );
});

describe('SupplyShield bundle roundtrip through encrypted evidence runtime', () => {
  const syntheticSupplySarif = (toolId: string, version: string, ruleId: string, message: string) =>
    Buffer.from(
      JSON.stringify({
        version: '2.1.0',
        runs: [
          {
            tool: { driver: { name: toolId, version } },
            results: [
              {
                ruleId,
                level: 'warning',
                message: { text: message },
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'src/supply.ts' },
                      region: { startLine: 3 },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
  const snapshot = {
    tenantId: binding.tenantId,
    reviewRunId: binding.reviewRunId,
    headSha: binding.headSha,
    snapshotId: '44444444-4444-4444-8444-444444444444',
    contentHash: 'b'.repeat(64),
  };
  const scannerBindings = {
    'osv-scanner': { ...binding, artifactId: '55555555-5555-4555-8555-555555555555' },
    'trivy-filesystem': { ...binding, artifactId: '66666666-6666-4666-8666-666666666666' },
  };

  function makeSupplyRequest(ingest: ToolPackPorts['ingest']) {
    const request = {
      reports: {
        pack: {
          schemaVersion: 1 as const,
          tools: {
            'osv-scanner': { version: '1.2.3', normalizer: 'sarif' as const },
            'trivy-filesystem': { version: '4.5.6', normalizer: 'sarif' as const },
          },
        },
        snapshot: { ...snapshot },
        expiresAt,
        changedFiles: [],
        tools: [
          {
            toolId: 'osv-scanner',
            version: '1.2.3',
            configurationRef: 'osv-config-v1',
            binding: { ...scannerBindings['osv-scanner'] },
          },
          {
            toolId: 'trivy-filesystem',
            version: '4.5.6',
            configurationRef: 'trivy-config-v1',
            binding: { ...scannerBindings['trivy-filesystem'] },
          },
        ],
      },
      sbom: {
        binding: { ...binding, artifactId: '77777777-7777-4777-8777-777777777777' },
        snapshot: { ...snapshot },
        tool: 'syft' as const,
        version: '1.9.0',
        configurationRef: 'syft-config-v1',
      },
    };
    const reports: Record<string, Buffer> = {
      'osv-scanner': syntheticSupplySarif(
        'osv-scanner',
        '1.2.3',
        'OSV001',
        'Synthetic OSV result.',
      ),
      'trivy-filesystem': syntheticSupplySarif(
        'trivy-filesystem',
        '4.5.6',
        'TRIVY001',
        'Synthetic Trivy result.',
      ),
    };
    const execute = vi.fn(async (input: { toolId: string }) => ({
      status: 'succeeded' as const,
      report: reports[input.toolId]!,
    }));
    const sbomBytes = Buffer.from('{"bomFormat":"CycloneDX","components":[]}');
    const storedSboms: Array<{ bytes: Buffer; sha256: string }> = [];
    const executeSbom = vi.fn(async (input: { identity: typeof request.sbom }) => ({
      status: 'succeeded' as const,
      identity: input.identity,
      bytes: sbomBytes,
    }));
    const storeSbom = vi.fn(
      async (input: { identity: typeof request.sbom; bytes: Uint8Array; sha256: string }) => {
        storedSboms.push({ bytes: Buffer.from(input.bytes), sha256: input.sha256 });
        return {
          status: 'stored' as const,
          identity: input.identity,
          sha256: input.sha256,
          byteLength: input.bytes.byteLength,
        };
      },
    );
    return {
      request,
      reports,
      execute,
      executeSbom,
      storeSbom,
      storedSboms,
      ports: {
        reports: { execute, ingest },
        sbom: { execute: executeSbom, store: storeSbom },
      },
    };
  }

  it('stores distinct scanner evidence through the runtime, replays it, and acknowledges retained SBOM bytes', async () => {
    const state = harness();
    const s = makeSupplyRequest(state.runtime.ingest);
    const result = await runSupplySnapshotBundle(s.request, s.ports);
    expect(result.reports.map((item) => item.status)).toEqual(['succeeded', 'succeeded']);
    expect(result.sbom).toMatchObject({ status: 'stored', receipt: { status: 'stored' } });
    expect(s.storedSboms).toHaveLength(1);
    expect(s.storedSboms[0]!.bytes).toEqual(
      Buffer.from('{"bomFormat":"CycloneDX","components":[]}'),
    );
    expect(s.storedSboms[0]!.sha256).toBe(digest(s.storedSboms[0]!.bytes));
    expect(state.objects.size).toBe(2);
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);

    const expected = [
      ['osv-scanner', '1.2.3', 'osv-config-v1', 'OSV001'],
      ['trivy-filesystem', '4.5.6', 'trivy-config-v1', 'TRIVY001'],
    ] as const;
    for (const [toolId, version, configurationRef, ruleId] of expected) {
      const toolBinding = scannerBindings[toolId];
      const url = await state.runtime.issueDownload(toolBinding);
      const plaintext = await state.runtime.download(url, toolBinding);
      try {
        expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
          source: 'static_tool',
          evidenceLevel: 'static_tool',
          tier: 0,
          tool: { name: toolId, version },
          toolPack: { toolId, version, normalizer: 'sarif', configurationRef, snapshot },
          results: [{ ruleId }],
        });
      } finally {
        plaintext.fill(0);
      }
    }

    const firstStored = new Map(state.objects);
    const replay = await runSupplySnapshotBundle(s.request, s.ports);
    expect(replay.reports).toEqual(result.reports);
    expect(replay.sbom.status).toBe('stored');
    expect(state.keyService.generate).toHaveBeenCalledTimes(2);
    expect(state.objects).toEqual(firstStored);
  });

  it('keeps the healthy scanner downloadable when its sibling report is malformed on fresh bindings', async () => {
    const state = harness();
    const s = makeSupplyRequest(state.runtime.ingest);
    s.request.reports.tools[0]!.binding.artifactId = '88888888-8888-4888-8888-888888888888';
    s.request.reports.tools[1]!.binding.artifactId = '99999999-9999-4999-8999-999999999999';
    s.request.sbom.binding.artifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    s.execute.mockImplementation(async (input) => ({
      status: 'succeeded' as const,
      report: input.toolId === 'osv-scanner' ? Buffer.from('{malformed') : s.reports[input.toolId]!,
    }));
    const result = await runSupplySnapshotBundle(s.request, s.ports);
    expect(result.reports).toMatchObject([
      { toolId: 'osv-scanner', status: 'failed', reason: 'ingestion_failed' },
      { toolId: 'trivy-filesystem', status: 'succeeded' },
    ]);
    await expect(
      state.runtime.issueDownload(s.request.reports.tools[0]!.binding),
    ).rejects.toMatchObject({
      reason: 'denied',
    });
    const trivyBinding = s.request.reports.tools[1]!.binding;
    const url = await state.runtime.issueDownload(trivyBinding);
    const plaintext = await state.runtime.download(url, trivyBinding);
    try {
      expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
        tool: { name: 'trivy-filesystem', version: '4.5.6' },
        evidenceLevel: 'static_tool',
        toolPack: { configurationRef: 'trivy-config-v1', snapshot },
      });
    } finally {
      plaintext.fill(0);
    }
  });

  it('reports an SBOM storage mismatch independently of successful scanner evidence', async () => {
    const state = harness();
    const s = makeSupplyRequest(state.runtime.ingest);
    s.storeSbom.mockImplementation(async (input) => ({
      status: 'stored' as const,
      identity: input.identity,
      sha256: '0'.repeat(64),
      byteLength: input.bytes.byteLength,
    }));
    const result = await runSupplySnapshotBundle(s.request, s.ports);
    expect(result.reports.map((item) => item.status)).toEqual(['succeeded', 'succeeded']);
    expect(result.sbom).toEqual({ status: 'failed', reason: 'storage_mismatch' });
    for (const toolBinding of Object.values(scannerBindings)) {
      const url = await state.runtime.issueDownload(toolBinding);
      await expect(state.runtime.download(url, toolBinding)).resolves.toBeInstanceOf(Uint8Array);
    }
  });
});

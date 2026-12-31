import { describe, expect, it, vi } from 'vitest';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackRequest,
  type ValidatedToolPack,
} from '../src/tool-pack-runner.js';
import { normalizeCoverage, COVERAGE_MAX_BYTES } from '../src/coverage.js';
import { normalizeToolJson, TOOL_JSON_MAX_BYTES } from '../src/json-normalizer.js';
import { normalizeJunit } from '../src/junit.js';
import { normalizeSarif, SARIF_MAX_BYTES } from '../src/sarif.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const baseBinding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const mutatedBinding = {
  tenantId: '55555555-5555-5555-5555-555555555555',
  reviewRunId: '66666666-6666-6666-6666-666666666666',
  artifactId: '77777777-7777-7777-7777-777777777777',
  headSha: 'c'.repeat(40),
};
const baseSnapshot = {
  tenantId: baseBinding.tenantId,
  reviewRunId: baseBinding.reviewRunId,
  headSha: baseBinding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const mutatedSnapshot = {
  tenantId: mutatedBinding.tenantId,
  reviewRunId: mutatedBinding.reviewRunId,
  headSha: mutatedBinding.headSha,
  snapshotId: '88888888-8888-8888-8888-888888888888',
  contentHash: 'd'.repeat(64),
};
const baseChanges = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
const expiresAt = '2030-01-01T00:00:00.000Z';

function flippingGetter<T>(values: readonly T[], onRead?: (count: number) => void) {
  let reads = 0;
  return {
    get value(): T {
      const index = Math.min(reads, values.length - 1);
      reads += 1;
      onRead?.(reads);
      return values[index]!;
    },
    get reads(): number {
      return reads;
    },
  };
}

function makePorts(report: string) {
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
  return { execute, ingest };
}

const formatCases = [
  {
    name: 'SARIF',
    toolId: 'example',
    normalizer: 'sarif' as const,
    mutatedNormalizer: 'junit' as const,
    maxBytes: SARIF_MAX_BYTES,
    expectedFormat: 'sarif-2.1.0',
    report: JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
    }),
  },
  {
    name: 'coverage (lcov)',
    toolId: 'coverage-tool',
    normalizer: 'lcov' as const,
    mutatedNormalizer: 'cobertura-xml' as const,
    maxBytes: COVERAGE_MAX_BYTES,
    expectedFormat: 'lcov',
    report: 'SF:src/a.ts\nDA:1,1\nend_of_record\n',
  },
  {
    name: 'tool JSON (eslint-json)',
    toolId: 'eslint',
    normalizer: 'eslint-json' as const,
    mutatedNormalizer: 'vitest-json' as const,
    maxBytes: TOOL_JSON_MAX_BYTES,
    expectedFormat: 'eslint-json',
    report: JSON.stringify([
      { filePath: 'src/a.ts', messages: [], errorCount: 0, warningCount: 0 },
    ]),
  },
] as const;

describe('pack declaration capture', () => {
  it.each(formatCases)(
    'captures changing property readers once for $name through execution, ingestion and receipt',
    async ({ toolId, normalizer, mutatedNormalizer, maxBytes, expectedFormat, report }) => {
      const versionReader = flippingGetter(['1.2.3', '9.9.9']);
      const normalizerReader = flippingGetter([normalizer, mutatedNormalizer]);
      const declaredVersionReader = flippingGetter(['1.2.3', '8.8.8']);
      const bindingReaders = {
        tenantId: flippingGetter([baseBinding.tenantId, mutatedBinding.tenantId]),
        reviewRunId: flippingGetter([baseBinding.reviewRunId, mutatedBinding.reviewRunId]),
        artifactId: flippingGetter([baseBinding.artifactId, mutatedBinding.artifactId]),
        headSha: flippingGetter([baseBinding.headSha, mutatedBinding.headSha]),
      };
      const snapshotReaders = {
        tenantId: flippingGetter([baseSnapshot.tenantId, mutatedSnapshot.tenantId]),
        reviewRunId: flippingGetter([baseSnapshot.reviewRunId, mutatedSnapshot.reviewRunId]),
        headSha: flippingGetter([baseSnapshot.headSha, mutatedSnapshot.headSha]),
        snapshotId: flippingGetter([baseSnapshot.snapshotId, mutatedSnapshot.snapshotId]),
        contentHash: flippingGetter([baseSnapshot.contentHash, mutatedSnapshot.contentHash]),
      };
      const declaration = {
        get version() {
          return declaredVersionReader.value;
        },
        get normalizer() {
          return normalizerReader.value;
        },
      };
      const tools = { [toolId]: declaration };
      const toolsReader = flippingGetter([tools, {}]);
      const pack: ValidatedToolPack = {
        schemaVersion: 1,
        get tools() {
          return toolsReader.value;
        },
      };
      const request: ToolPackRequest = {
        pack,
        toolId,
        get version() {
          return versionReader.value;
        },
        configurationRef: 'config-v1',
        binding: {
          get tenantId() {
            return bindingReaders.tenantId.value;
          },
          get reviewRunId() {
            return bindingReaders.reviewRunId.value;
          },
          get artifactId() {
            return bindingReaders.artifactId.value;
          },
          get headSha() {
            return bindingReaders.headSha.value;
          },
        },
        snapshot: {
          get tenantId() {
            return snapshotReaders.tenantId.value;
          },
          get reviewRunId() {
            return snapshotReaders.reviewRunId.value;
          },
          get headSha() {
            return snapshotReaders.headSha.value;
          },
          get snapshotId() {
            return snapshotReaders.snapshotId.value;
          },
          get contentHash() {
            return snapshotReaders.contentHash.value;
          },
        },
        expiresAt,
        changedFiles: baseChanges,
      };
      const ports = makePorts(report);

      const result = await runToolPackReport(request, ports);

      expect(versionReader.reads).toBe(1);
      expect(normalizerReader.reads).toBe(1);
      expect(declaredVersionReader.reads).toBe(1);
      expect(toolsReader.reads).toBe(1);
      for (const reader of Object.values(bindingReaders)) {
        expect(reader.reads).toBe(1);
      }
      for (const reader of Object.values(snapshotReaders)) {
        expect(reader.reads).toBe(1);
      }

      const expectedReceipt = {
        toolId,
        version: '1.2.3',
        normalizer,
        configurationRef: 'config-v1',
        snapshot: baseSnapshot,
      };
      expect(ports.execute).toHaveBeenCalledOnce();
      expect(ports.execute).toHaveBeenCalledWith(
        {
          toolId,
          version: '1.2.3',
          configurationRef: 'config-v1',
          snapshot: baseSnapshot,
          maxReportBytes: maxBytes,
        },
        undefined,
      );
      expect(ports.ingest).toHaveBeenCalledOnce();
      expect(ports.ingest.mock.calls[0]?.[0]).toMatchObject({
        binding: baseBinding,
        expiresAt,
        provenance: { toolName: toolId, toolVersion: '1.2.3', tier: 0 },
        toolPack: expectedReceipt,
      });
      if (normalizer === 'lcov') {
        expect(ports.ingest.mock.calls[0]?.[0].report).toMatchObject({
          kind: 'coverage',
          options: { format: 'lcov' },
        });
      } else if (normalizer === 'eslint-json') {
        expect(ports.ingest.mock.calls[0]?.[0].report).toMatchObject({
          kind: 'tool-json',
          options: { format: 'eslint-json', origin: 'executed' },
        });
      }
      expect(Object.isFrozen(result.receipt)).toBe(true);
      expect(result.receipt).toEqual(expectedReceipt);
      expect(result.evidence).toMatchObject({
        format: expectedFormat,
        tool: { name: toolId, version: '1.2.3' },
      });
    },
  );

  it('ignores synchronous mutation of earlier inputs during changed-files traversal', async () => {
    const pack = {
      schemaVersion: 1 as const,
      tools: {
        example: { version: '1.2.3', normalizer: 'sarif' as const },
      },
    };
    const mutableBinding = { ...baseBinding };
    const mutableSnapshot = { ...baseSnapshot };
    const mutableRequest = {
      pack,
      toolId: 'example',
      version: '1.2.3',
      configurationRef: 'config-v1',
      binding: mutableBinding,
      snapshot: mutableSnapshot,
      expiresAt,
      changedFiles: [
        {
          get path() {
            mutableRequest.version = '9.9.9';
            mutableRequest.toolId = 'other-tool';
            mutableRequest.configurationRef = 'tampered-config';
            mutableRequest.expiresAt = '2099-01-01T00:00:00.000Z';
            pack.tools.example.version = '9.9.9';
            pack.tools.example.normalizer = 'junit' as 'sarif';
            Object.assign(mutableBinding, mutatedBinding);
            Object.assign(mutableSnapshot, mutatedSnapshot);
            return 'src/a.ts';
          },
          lines: [{ start: 1, end: 1 }],
        },
      ],
    };
    const ports = makePorts(formatCases[0].report);

    const result = await runToolPackReport(mutableRequest, ports);

    expect(ports.execute).toHaveBeenCalledOnce();
    expect(ports.execute).toHaveBeenCalledWith(
      {
        toolId: 'example',
        version: '1.2.3',
        configurationRef: 'config-v1',
        snapshot: baseSnapshot,
        maxReportBytes: SARIF_MAX_BYTES,
      },
      undefined,
    );
    expect(ports.ingest).toHaveBeenCalledOnce();
    expect(ports.ingest.mock.calls[0]?.[0]).toMatchObject({
      binding: baseBinding,
      expiresAt,
      provenance: { toolName: 'example', toolVersion: '1.2.3', tier: 0 },
      toolPack: {
        toolId: 'example',
        version: '1.2.3',
        normalizer: 'sarif',
        configurationRef: 'config-v1',
        snapshot: baseSnapshot,
      },
    });
    expect(result.receipt).toEqual({
      toolId: 'example',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-v1',
      snapshot: baseSnapshot,
    });
  });

  it('rejects mismatched selections before calling either port, including changing readers', async () => {
    const ports = makePorts(formatCases[0].report);
    const baseRequest: ToolPackRequest = {
      pack: {
        schemaVersion: 1,
        tools: { example: { version: '1.2.3', normalizer: 'sarif' } },
      },
      toolId: 'example',
      version: '1.2.3',
      configurationRef: 'config-v1',
      binding: baseBinding,
      snapshot: baseSnapshot,
      expiresAt,
      changedFiles: baseChanges,
    };
    const invalidVersionReader = flippingGetter(['9.9.9', '1.2.3']);
    const invalidNormalizerReader = flippingGetter(['eslint-json', 'sarif']);
    const invalidBindingHeadReader = flippingGetter(['c'.repeat(40), baseBinding.headSha]);

    const invalidRequests: ToolPackRequest[] = [
      {
        ...baseRequest,
        get version() {
          return invalidVersionReader.value;
        },
      },
      {
        ...baseRequest,
        pack: {
          schemaVersion: 1,
          tools: {
            example: {
              version: '1.2.3',
              get normalizer() {
                return invalidNormalizerReader.value as 'sarif';
              },
            },
          },
        },
      },
      {
        ...baseRequest,
        binding: {
          ...baseBinding,
          get headSha() {
            return invalidBindingHeadReader.value;
          },
        },
      },
      {
        ...baseRequest,
        pack: {
          schemaVersion: 1,
          tools: { example: { version: '1.2.3', normalizer: 'vitest-json' } },
        },
      },
      {
        ...baseRequest,
        snapshot: { ...baseSnapshot, tenantId: mutatedSnapshot.tenantId },
      },
      {
        ...baseRequest,
        snapshot: { ...baseSnapshot, reviewRunId: mutatedSnapshot.reviewRunId },
      },
    ];

    for (const request of invalidRequests) {
      await expect(runToolPackReport(request, ports)).rejects.toMatchObject({
        name: 'ToolPackRunnerError',
        reason: 'invalid',
      });
    }
    expect(ports.execute).not.toHaveBeenCalled();
    expect(ports.ingest).not.toHaveBeenCalled();
  });

  it('preserves abort handling before execution and after execution', async () => {
    const ports = makePorts(formatCases[0].report);
    const request: ToolPackRequest = {
      pack: {
        schemaVersion: 1,
        tools: { example: { version: '1.2.3', normalizer: 'sarif' } },
      },
      toolId: 'example',
      version: '1.2.3',
      configurationRef: 'config-v1',
      binding: baseBinding,
      snapshot: baseSnapshot,
      expiresAt,
      changedFiles: baseChanges,
    };

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(runToolPackReport(request, ports, preAborted.signal)).rejects.toBeInstanceOf(
      ToolPackRunnerError,
    );
    expect(ports.execute).not.toHaveBeenCalled();
    expect(ports.ingest).not.toHaveBeenCalled();

    const midAborted = new AbortController();
    const latePorts = {
      ...ports,
      execute: vi.fn(async () => {
        midAborted.abort();
        return { status: 'succeeded' as const, report: Buffer.from(formatCases[0].report) };
      }),
    };
    await expect(runToolPackReport(request, latePorts, midAborted.signal)).rejects.toMatchObject({
      name: 'ToolPackRunnerError',
      reason: 'cancelled',
    });
    expect(ports.ingest).not.toHaveBeenCalled();
  });
});

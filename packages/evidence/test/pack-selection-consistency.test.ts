import { describe, expect, it, vi } from 'vitest';
import { JUNIT_MAX_BYTES } from '../src/junit.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';
import {
  runToolPackReport,
  ToolPackRunnerError,
  type ToolPackPorts,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';

const baseBinding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const baseSnapshot = {
  tenantId: baseBinding.tenantId,
  reviewRunId: baseBinding.reviewRunId,
  headSha: baseBinding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const altBinding = {
  tenantId: '55555555-5555-5555-5555-555555555555',
  reviewRunId: '66666666-6666-6666-6666-666666666666',
  artifactId: '77777777-7777-7777-7777-777777777777',
  headSha: 'c'.repeat(40),
};
const altSnapshot = {
  tenantId: altBinding.tenantId,
  reviewRunId: altBinding.reviewRunId,
  headSha: altBinding.headSha,
  snapshotId: '88888888-8888-8888-8888-888888888888',
  contentHash: 'd'.repeat(64),
};

const sarifReport = JSON.stringify({
  version: '2.1.0',
  runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
});
const junitReport = '<testsuite><testcase name="test" file="src/a.ts" line="1"/></testsuite>';

function makePorts(report: string = sarifReport) {
  const execute = vi.fn<ToolPackPorts['execute']>(async () => ({
    status: 'succeeded' as const,
    report: Buffer.from(report),
  }));
  const ingest = vi.fn<ToolPackPorts['ingest']>(async () => ({ ok: true }) as never);
  return { execute, ingest };
}

function makeRequest(): ToolPackRequest {
  return {
    pack: {
      schemaVersion: 1,
      tools: {
        example: { version: '1.2.3', normalizer: 'sarif' },
        reporter: { version: '2.0.0', normalizer: 'junit' },
      },
    },
    toolId: 'example',
    version: '1.2.3',
    configurationRef: 'config-v1',
    snapshot: { ...baseSnapshot },
    binding: { ...baseBinding },
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
  };
}

describe('tool pack selection consistency', () => {
  it('reads request.version once even when the accessor changes on later reads', async () => {
    const ports = makePorts();
    let versionReads = 0;
    const base = makeRequest();
    const request: ToolPackRequest = {
      ...base,
      get version() {
        versionReads += 1;
        return versionReads === 1 ? '1.2.3' : '9.9.9';
      },
    };

    const result = await runToolPackReport(request, ports);

    expect(versionReads).toBe(1);
    expect(ports.execute).toHaveBeenCalledOnce();
    expect(ports.execute.mock.calls[0]?.[0]).toMatchObject({
      toolId: 'example',
      version: '1.2.3',
      maxReportBytes: SARIF_MAX_BYTES,
      snapshot: baseSnapshot,
    });
    expect(ports.ingest).toHaveBeenCalledOnce();
    const ingestInput = ports.ingest.mock.calls[0]![0];
    expect(ingestInput.provenance).toEqual({
      toolName: 'example',
      toolVersion: '1.2.3',
      tier: 0,
    });
    expect(ingestInput.toolPack).toEqual({
      toolId: 'example',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-v1',
      snapshot: baseSnapshot,
    });
    expect(ingestInput.binding).toEqual(baseBinding);
    expect(result.receipt).toEqual(ingestInput.toolPack);
  });

  it('reads declaration normalizer and tools map once even when accessors change', async () => {
    const ports = makePorts();
    let toolsReads = 0;
    let normalizerReads = 0;
    let declaredVersionReads = 0;
    const declaration = {
      get version() {
        declaredVersionReads += 1;
        return declaredVersionReads === 1 ? '1.2.3' : '8.8.8';
      },
      get normalizer() {
        normalizerReads += 1;
        return (normalizerReads === 1 ? 'sarif' : 'junit') as 'sarif';
      },
    };
    const tools = { example: declaration };
    const request: ToolPackRequest = {
      ...makeRequest(),
      pack: {
        schemaVersion: 1,
        get tools() {
          toolsReads += 1;
          return toolsReads === 1
            ? tools
            : { example: { version: '9.9.9', normalizer: 'junit' as const } };
        },
      },
    };

    const result = await runToolPackReport(request, ports);

    expect(toolsReads).toBe(1);
    expect(declaredVersionReads).toBe(1);
    expect(normalizerReads).toBe(1);
    expect(ports.execute.mock.calls[0]?.[0]).toMatchObject({
      toolId: 'example',
      version: '1.2.3',
      maxReportBytes: SARIF_MAX_BYTES,
    });
    const ingestInput = ports.ingest.mock.calls[0]![0];
    expect(ingestInput.report).toBeUndefined();
    expect(ingestInput.toolPack?.normalizer).toBe('sarif');
    expect(result.receipt.normalizer).toBe('sarif');
  });

  it('preserves validated pins when request fields mutate during changed-file indexing', async () => {
    const ports = makePorts();
    const mutable = structuredClone(makeRequest()) as {
      -readonly [K in keyof ToolPackRequest]: ToolPackRequest[K];
    } & {
      pack: { schemaVersion: 1; tools: Record<string, { version: string; normalizer: 'sarif' }> };
      binding: { tenantId: string; reviewRunId: string; artifactId: string; headSha: string };
      snapshot: {
        tenantId: string;
        reviewRunId: string;
        headSha: string;
        snapshotId: string;
        contentHash: string;
      };
    };
    const originalExpiresAt = mutable.expiresAt;
    mutable.changedFiles = [
      {
        get path() {
          mutable.version = '9.9.9';
          mutable.pack.tools.example!.version = '9.9.9';
          mutable.binding.reviewRunId = altBinding.reviewRunId;
          mutable.binding.headSha = altBinding.headSha;
          mutable.snapshot.reviewRunId = altSnapshot.reviewRunId;
          mutable.snapshot.headSha = altSnapshot.headSha;
          mutable.snapshot.snapshotId = altSnapshot.snapshotId;
          mutable.snapshot.contentHash = altSnapshot.contentHash;
          mutable.expiresAt = '2099-12-31T23:59:59.000Z';
          return 'src/a.ts';
        },
        lines: [{ start: 1, end: 1 }],
      },
    ];

    const result = await runToolPackReport(mutable, ports);

    expect(ports.execute).toHaveBeenCalledOnce();
    expect(ports.execute.mock.calls[0]?.[0]).toEqual({
      toolId: 'example',
      version: '1.2.3',
      configurationRef: 'config-v1',
      snapshot: baseSnapshot,
      maxReportBytes: SARIF_MAX_BYTES,
    });
    expect(ports.ingest).toHaveBeenCalledOnce();
    const ingestInput = ports.ingest.mock.calls[0]![0];
    expect(ingestInput.binding).toEqual(baseBinding);
    expect(ingestInput.expiresAt).toBe(originalExpiresAt);
    expect(ingestInput.provenance).toEqual({
      toolName: 'example',
      toolVersion: '1.2.3',
      tier: 0,
    });
    expect(ingestInput.toolPack).toEqual({
      toolId: 'example',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-v1',
      snapshot: baseSnapshot,
    });
    expect(result.receipt).toEqual(ingestInput.toolPack);
  });

  it('rejects changing invalid accessors and inconsistent run or head inputs without calling either port', async () => {
    const ports = makePorts();
    let badVersionReads = 0;
    let badNormalizerReads = 0;
    const cases: ToolPackRequest[] = [
      {
        ...makeRequest(),
        get version() {
          badVersionReads += 1;
          return badVersionReads === 1 ? '1.2.4' : '1.2.3';
        },
      },
      {
        ...makeRequest(),
        pack: {
          schemaVersion: 1,
          tools: {
            example: {
              version: '1.2.3',
              get normalizer() {
                badNormalizerReads += 1;
                return (badNormalizerReads === 1 ? 'eslint-json' : 'sarif') as 'sarif';
              },
            },
          },
        },
      },
      {
        ...makeRequest(),
        snapshot: { ...baseSnapshot, reviewRunId: altSnapshot.reviewRunId },
      },
      {
        ...makeRequest(),
        snapshot: { ...baseSnapshot, headSha: altSnapshot.headSha },
      },
      {
        ...makeRequest(),
        snapshot: { ...baseSnapshot, tenantId: altSnapshot.tenantId },
      },
    ];

    for (const req of cases) {
      await expect(runToolPackReport(req, ports)).rejects.toThrow(ToolPackRunnerError);
    }

    expect(ports.execute).not.toHaveBeenCalled();
    expect(ports.ingest).not.toHaveBeenCalled();
  });

  it('keeps two concurrent selections isolated with identical pins through execution and ingestion', async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });

    const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
      if (input.toolId === 'example') {
        await firstGate;
        return { status: 'succeeded' as const, report: Buffer.from(sarifReport) };
      }
      await secondGate;
      return { status: 'succeeded' as const, report: Buffer.from(junitReport) };
    });
    const ingest = vi.fn<ToolPackPorts['ingest']>(async () => ({ ok: true }) as never);

    const req1 = structuredClone(makeRequest());
    const req2: ToolPackRequest = {
      pack: req1.pack,
      toolId: 'reporter',
      version: '2.0.0',
      configurationRef: 'config-v2',
      snapshot: { ...altSnapshot },
      binding: { ...altBinding },
      expiresAt: '2031-01-01T00:00:00.000Z',
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
    };

    const p1 = runToolPackReport(req1, { execute, ingest });
    const p2 = runToolPackReport(req2, { execute, ingest });

    // Mutate shared pack and bindings while both executions are in flight.
    (req1.pack.tools.example as { version: string }).version = '9.9.9';
    (req1.pack.tools.reporter as { version: string }).version = '8.8.8';
    (req1.binding as { headSha: string }).headSha = 'f'.repeat(40);
    (req2.binding as { reviewRunId: string }).reviewRunId = '00000000-0000-0000-0000-000000000000';

    releaseSecond();
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(execute.mock.calls.map(([input]) => input)).toEqual([
      {
        toolId: 'example',
        version: '1.2.3',
        configurationRef: 'config-v1',
        snapshot: baseSnapshot,
        maxReportBytes: SARIF_MAX_BYTES,
      },
      {
        toolId: 'reporter',
        version: '2.0.0',
        configurationRef: 'config-v2',
        snapshot: altSnapshot,
        maxReportBytes: JUNIT_MAX_BYTES,
      },
    ]);

    expect(r1.receipt).toEqual({
      toolId: 'example',
      version: '1.2.3',
      normalizer: 'sarif',
      configurationRef: 'config-v1',
      snapshot: baseSnapshot,
    });
    expect(r2.receipt).toEqual({
      toolId: 'reporter',
      version: '2.0.0',
      normalizer: 'junit',
      configurationRef: 'config-v2',
      snapshot: altSnapshot,
    });

    const ingestedByTool = new Map(
      ingest.mock.calls.map(([input]) => [input.provenance.toolName, input]),
    );
    expect(ingestedByTool.get('example')).toMatchObject({
      binding: baseBinding,
      provenance: { toolName: 'example', toolVersion: '1.2.3', tier: 0 },
      toolPack: r1.receipt,
    });
    expect(ingestedByTool.get('reporter')).toMatchObject({
      binding: altBinding,
      provenance: { toolName: 'reporter', toolVersion: '2.0.0', tier: 0 },
      toolPack: r2.receipt,
      report: { kind: 'junit' },
    });
  });
});

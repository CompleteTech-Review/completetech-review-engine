import { describe, expect, it, vi } from 'vitest';
import type { EvidenceRuntime } from '../src/runtime.js';
import type { TerraformInventoryFile } from '../src/terraform-lint-evidence.js';
import { replayTerraformPack } from '../src/terraform-pack-replay.js';
import { ToolPackRunnerError, type ToolPackRequest } from '../src/tool-pack-runner.js';

type IngestInput = Parameters<EvidenceRuntime['ingest']>[0];
type IngestResult = Awaited<ReturnType<EvidenceRuntime['ingest']>>;

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const artifactId = '33333333-3333-3333-3333-333333333333';
const snapshotId = '44444444-4444-4444-4444-444444444444';
const headSha = 'c'.repeat(40);
const version = '0.54.0';

function makeSarif(
  results: Array<{
    ruleId: string;
    path: string;
    line: number;
    level?: string;
    message?: string;
  }>,
  toolName?: string,
  toolVersion?: string,
) {
  const driver: Record<string, unknown> = {};
  if (toolName !== undefined) driver.name = toolName;
  if (toolVersion !== undefined) driver.version = toolVersion;

  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver },
          results: results.map((item) => ({
            ruleId: item.ruleId,
            level: item.level ?? 'warning',
            message: { text: item.message ?? 'private diagnostic text' },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: item.path },
                  region: { startLine: item.line },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

function makeRequest(
  overrides: Partial<Omit<ToolPackRequest, 'changedFiles'>> = {},
): Omit<ToolPackRequest, 'changedFiles'> {
  return {
    pack: {
      schemaVersion: 1,
      tools: { tflint: { version, normalizer: 'sarif' } },
    },
    toolId: 'tflint',
    version,
    configurationRef: 'tflint-config-v1',
    snapshot: {
      tenantId,
      reviewRunId: runId,
      headSha,
      snapshotId,
      contentHash: 'b'.repeat(64),
    },
    binding: {
      tenantId,
      reviewRunId: runId,
      artifactId,
      headSha,
    },
    expiresAt: '2030-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const inventory: readonly TerraformInventoryFile[] = [
  { path: 'infra/live/main.tf', changedRanges: [{ start: 4, end: 6 }] },
  { path: 'infra/modules/a/main.tf', changedRanges: [] },
];

describe('Terraform tool-pack replay', () => {
  it('captures ingestion bytes and provenance and projects deterministic static_tool observations after ingestion succeeds', async () => {
    const events: string[] = [];
    const report = makeSarif(
      [
        {
          ruleId: 'terraform_unused_declarations',
          path: 'infra/modules/c/main.tf',
          line: 12,
        },
        {
          ruleId: 'terraform_required_providers',
          path: 'infra/live/main.tf',
          line: 5,
        },
        {
          ruleId: 'terraform_naming_convention',
          path: 'infra/live/main.tf',
          line: 20,
        },
        {
          ruleId: 'terraform_deprecated_interpolation',
          path: 'infra/modules/a/main.tf',
          line: 10,
        },
      ],
      'tflint',
      version,
    );

    const request = makeRequest();
    const execute = vi.fn(async () => {
      events.push('execute');
      return { status: 'succeeded' as const, report };
    });
    const ingested: IngestInput[] = [];
    const ingest = vi.fn(async (input: IngestInput) => {
      events.push('ingest:start');
      ingested.push(input);
      events.push('ingest:done');
      return { id: 'stub-evidence' } as unknown as IngestResult;
    });

    const result = await replayTerraformPack({
      request,
      inventory,
      ports: { execute, ingest },
    });

    expect(events).toEqual(['execute', 'ingest:start', 'ingest:done']);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolId: 'tflint',
        version,
        configurationRef: 'tflint-config-v1',
        snapshot: request.snapshot,
      }),
      undefined,
    );
    expect(ingest).toHaveBeenCalledOnce();
    expect(Buffer.from(ingested[0]!.sarif as Uint8Array)).toEqual(report);
    expect(ingested[0]!.provenance).toEqual({
      toolName: 'tflint',
      toolVersion: version,
      tier: 0,
    });
    expect(ingested[0]!.binding).toEqual(request.binding);
    expect(ingested[0]!.toolPack).toEqual(result.receipt);
    expect(result.receipt).toEqual({
      toolId: 'tflint',
      version,
      normalizer: 'sarif',
      configurationRef: 'tflint-config-v1',
      snapshot: request.snapshot,
    });
    expect(result.projection.tool).toEqual({ name: 'tflint', version });
    expect(result.projection.evidenceLevel).toBe('static_tool');
    expect(
      result.projection.observations.map(({ ruleId, path, startLine, correlation }) => [
        ruleId,
        path,
        startLine,
        correlation,
      ]),
    ).toEqual([
      ['terraform_required_providers', 'infra/live/main.tf', 5, 'changed'],
      ['terraform_naming_convention', 'infra/live/main.tf', 20, 'unchanged'],
      ['terraform_deprecated_interpolation', 'infra/modules/a/main.tf', 10, 'unchanged'],
      ['terraform_unused_declarations', 'infra/modules/c/main.tf', 12, 'uncorrelated'],
    ]);
    expect(result.projection.observations.every((obs) => obs.evidenceLevel === 'static_tool')).toBe(
      true,
    );
    expect(JSON.stringify(result.projection)).not.toContain('private diagnostic text');
  });

  it('rejects mismatched tool or version before execution and ingestion', async () => {
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: makeSarif([], 'tflint', version),
    }));
    const ingest = vi.fn(async () => ({}) as IngestResult);

    await expect(
      replayTerraformPack({
        request: makeRequest({ version: '0.55.0' }),
        inventory,
        ports: { execute, ingest },
      }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);

    await expect(
      replayTerraformPack({
        request: makeRequest({
          toolId: 'ruff',
          pack: { schemaVersion: 1, tools: { ruff: { version, normalizer: 'sarif' } } },
        }),
        inventory,
        ports: { execute, ingest },
      }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);

    await expect(
      replayTerraformPack({
        request: makeRequest({
          pack: { schemaVersion: 1, tools: { tflint: { version, normalizer: 'junit' } } },
        }),
        inventory,
        ports: { execute, ingest },
      }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);

    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });

  it('does not allow report metadata to supply the trusted tool identity', async () => {
    for (const [driverName, driverVersion] of [
      ['other', version],
      ['TFLint', version],
      ['tflint', '0.55.0'],
      [undefined, undefined],
      ['tflint', undefined],
    ] as const) {
      const execute = vi.fn(async () => ({
        status: 'succeeded' as const,
        report: makeSarif([], driverName, driverVersion),
      }));
      const ingest = vi.fn(async () => ({}) as IngestResult);

      await expect(
        replayTerraformPack({
          request: makeRequest(),
          inventory,
          ports: { execute, ingest },
        }),
      ).rejects.toThrow();
    }
  });

  it('does not release observations when ingestion fails', async () => {
    const ingestFailure = new Error('ingestion unavailable');
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: makeSarif(
        [{ ruleId: 'terraform_required_providers', path: 'infra/live/main.tf', line: 5 }],
        'tflint',
        version,
      ),
    }));
    const ingest = vi.fn(async () => {
      throw ingestFailure;
    });

    await expect(
      replayTerraformPack({
        request: makeRequest(),
        inventory,
        ports: { execute, ingest },
      }),
    ).rejects.toBe(ingestFailure);

    expect(execute).toHaveBeenCalledOnce();
    expect(ingest).toHaveBeenCalledOnce();
  });

  it('does not execute or release observations when cancelled', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: makeSarif([], 'tflint', version),
    }));
    const ingest = vi.fn(async () => ({}) as IngestResult);

    await expect(
      replayTerraformPack({
        request: makeRequest(),
        inventory,
        ports: { execute, ingest },
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ name: 'ToolPackRunnerError', reason: 'cancelled' });
    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();

    const duringIngest = new AbortController();
    const ingestWithAbort = vi.fn(async () => {
      duringIngest.abort();
      return {} as IngestResult;
    });

    await expect(
      replayTerraformPack({
        request: makeRequest(),
        inventory,
        ports: { execute, ingest: ingestWithAbort },
        signal: duringIngest.signal,
      }),
    ).rejects.toMatchObject({ name: 'ToolPackRunnerError', reason: 'cancelled' });
    expect(execute).toHaveBeenCalledOnce();
    expect(ingestWithAbort).toHaveBeenCalledOnce();
  });

  it('rejects invalid or unbounded Terraform inventory before execution', async () => {
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: makeSarif([], 'tflint', version),
    }));
    const ingest = vi.fn(async () => ({}) as IngestResult);

    const invalidInventories: unknown[] = [
      [{ path: 'src/index.ts', changedRanges: [] }],
      [inventory[0]!, inventory[0]!],
      [{ path: 'infra/main.tf', changedRanges: [{ start: 0, end: 1 }] }],
      [{ path: 'infra/main.tf', changedRanges: [{ start: 5, end: 3 }] }],
      Array.from({ length: 5001 }, (_, i) => ({
        path: `infra/file-${i}.tf`,
        changedRanges: [],
      })),
    ];

    for (const badInventory of invalidInventories) {
      await expect(
        replayTerraformPack({
          request: makeRequest(),
          inventory: badInventory as readonly TerraformInventoryFile[],
          ports: { execute, ingest },
        }),
      ).rejects.toBeInstanceOf(ToolPackRunnerError);
    }

    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });
});

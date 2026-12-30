import { describe, expect, it, vi } from 'vitest';
import { mapExecutedEslintAriaEvidence } from '../src/eslint-aria-mapping.js';
import { runToolPackReport, ToolPackRunnerError } from '../src/tool-pack-runner.js';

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
const changedFiles = [{ path: 'src/page.tsx', lines: [{ start: 4, end: 8 }] }];
const mapping = {
  version: 'accessfirst-review-2026-12',
  rules: [
    {
      tool: 'eslint',
      toolVersion: '10.15.0',
      rule: 'jsx-a11y/alt-text',
      findingType: 'semantics' as const,
      wcag: ['1.1.1'],
    },
  ],
};
const report = (line: number | null = 5) =>
  Buffer.from(
    JSON.stringify([
      {
        filePath: '/trusted/checkout/src/page.tsx',
        messages: [
          {
            ruleId: 'jsx-a11y/alt-text',
            severity: 2,
            message: 'Image needs text alternative',
            ...(line === null ? {} : { line }),
            ...(line === null ? {} : { column: 3 }),
          },
        ],
        errorCount: 1,
        warningCount: 0,
      },
    ]),
  );

function request(version = '10.15.0') {
  return {
    pack: {
      schemaVersion: 1 as const,
      tools: { eslint: { version, normalizer: 'eslint-json' as const } },
    },
    toolId: 'eslint',
    version,
    configurationRef: 'accessfirst-tier0',
    snapshot,
    binding,
    expiresAt: '2030-01-01T00:00:00.000Z',
    changedFiles,
  };
}

describe('AccessFirst ESLint tool-pack replay', () => {
  it('maps the runner report using trusted checkout, changed lines and provenance', async () => {
    const executedReport = report();
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: executedReport,
      repositoryRoot: '/trusted/checkout',
    }));
    const ingest = vi.fn(
      async (input: Parameters<Parameters<typeof runToolPackReport>[1]['ingest']>[0]) => {
        expect(input.report?.kind).toBe('tool-json');
        if (input.report?.kind !== 'tool-json') throw new Error('expected ESLint JSON');
        const result = mapExecutedEslintAriaEvidence({
          report: input.report.bytes,
          repositoryRoot: input.report.options.repositoryRoot!,
          changedFiles: input.report.changedFiles,
          provenance: input.provenance,
          mappings: mapping,
        });
        return result as never;
      },
    );

    const result = await runToolPackReport(request(), { execute, ingest });

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ toolId: 'eslint', version: '10.15.0', snapshot }),
      undefined,
    );
    expect(ingest).toHaveBeenCalledOnce();
    const ingested = ingest.mock.calls[0]![0];
    expect(ingested).toMatchObject({
      binding,
      provenance: { toolName: 'eslint', toolVersion: '10.15.0', tier: 0 },
      toolPack: { toolId: 'eslint', version: '10.15.0', snapshot },
      report: {
        kind: 'tool-json',
        changedFiles,
        options: { format: 'eslint-json', origin: 'executed', repositoryRoot: '/trusted/checkout' },
      },
    });
    const ingestedReport = ingested.report;
    expect(ingestedReport?.kind).toBe('tool-json');
    if (ingestedReport?.kind !== 'tool-json') throw new Error('expected ESLint JSON');
    expect(Array.from(ingestedReport.bytes)).toEqual(Array.from(executedReport));
    expect(result).toMatchObject({
      receipt: { toolId: 'eslint', version: '10.15.0', snapshot },
      evidence: {
        status: 'complete',
        mappingVersion: mapping.version,
        evidenceLevel: 'static_tool',
        tier: 0,
        diagnostics: [
          {
            rule: 'jsx-a11y/alt-text',
            location: { path: 'src/page.tsx', line: 5 },
            mapping: 'mapped',
            findingType: 'semantics',
            wcag: ['1.1.1'],
            evidenceLevel: 'static_tool',
            evidence: { source: 'static_tool', tier: 0 },
          },
        ],
      },
    });
    expect(result.evidence).not.toHaveProperty('success');
  });

  it('keeps stale rule mappings and diagnostics without a line incomplete or unmapped', async () => {
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: report(null),
      repositoryRoot: '/trusted/checkout',
    }));
    const staleMapping = {
      ...mapping,
      version: 'accessfirst-review-old',
      rules: mapping.rules.map((rule) => ({ ...rule, toolVersion: '10.14.0' })),
    };
    let result: Awaited<ReturnType<typeof runToolPackReport>> | undefined;
    const ingest = vi.fn(
      async (input: Parameters<Parameters<typeof runToolPackReport>[1]['ingest']>[0]) => {
        if (input.report?.kind !== 'tool-json') throw new Error('expected ESLint JSON');
        result = (await mapExecutedEslintAriaEvidence({
          report: input.report.bytes,
          repositoryRoot: input.report.options.repositoryRoot!,
          changedFiles: input.report.changedFiles,
          provenance: input.provenance,
          mappings: staleMapping,
        })) as never;
        return result as never;
      },
    );
    const run = await runToolPackReport(request(), { execute, ingest });

    expect(run.evidence).toMatchObject({
      status: 'incomplete',
      reason: 'unlocatable_results',
      mappingVersion: 'accessfirst-review-old',
      unlocatableResults: 1,
      diagnostics: [],
      evidenceLevel: 'static_tool',
      tier: 0,
    });

    const located = mapExecutedEslintAriaEvidence({
      provenance: { toolName: 'eslint', toolVersion: '10.15.0', tier: 0 },
      repositoryRoot: '/trusted/checkout',
      changedFiles,
      mappings: staleMapping,
      report: report(),
    });
    expect(located).toMatchObject({
      status: 'complete',
      mappingVersion: 'accessfirst-review-old',
      diagnostics: [{ mapping: 'unmapped', wcag: [], evidenceLevel: 'static_tool' }],
      tier: 0,
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it('rejects a selected ESLint version that differs from the declaration before execution', async () => {
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, report: report() }));
    const ingest = vi.fn();

    await expect(
      runToolPackReport({ ...request(), version: '10.14.0' }, { execute, ingest: ingest as never }),
    ).rejects.toBeInstanceOf(ToolPackRunnerError);
    expect(execute).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });
});

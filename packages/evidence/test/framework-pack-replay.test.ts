import { describe, expect, it, vi } from 'vitest';
import {
  projectFrameworkLintEvidence,
  type FrameworkLintEvidence,
} from '../src/framework-lint-evidence.js';
import {
  selectFrameworkLintRules,
  type FrameworkLintExecutionFixture,
  type FrameworkRuleSetInventoryEntry,
} from '../src/framework-rule-selection.js';
import {
  runToolPackReport,
  type ToolPackExecution,
  type ToolPackRequest,
} from '../src/tool-pack-runner.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const configurationRef = 'shared-framework-v1';
const snapshot = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '33333333-3333-4333-8333-333333333333',
  contentHash: 'b'.repeat(64),
};
const request: ToolPackRequest = {
  pack: { schemaVersion: 1, tools: { eslint: { version: '10.0.0', normalizer: 'eslint-json' } } },
  toolId: 'eslint',
  version: '10.0.0',
  configurationRef,
  snapshot,
  binding: {
    tenantId: snapshot.tenantId,
    reviewRunId: snapshot.reviewRunId,
    headSha: snapshot.headSha,
    artifactId: '44444444-4444-4444-8444-444444444444',
  },
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [{ path: 'src/view.tsx', lines: [{ start: 8, end: 8 }] }],
};

const reportBytes = Buffer.from(
  JSON.stringify([
    {
      filePath: 'src/view.tsx',
      messages: [
        { ruleId: 'react/hooks', severity: 2, message: 'platform finding', line: 8 },
        { ruleId: 'vue/component', severity: 2, message: 'repository finding', line: 8 },
        { ruleId: null, severity: 2, fatal: true, message: 'synthetic parse failure', line: 8 },
      ],
      errorCount: 3,
      warningCount: 0,
      fatalErrorCount: 1,
    },
  ]),
);

const inventories: readonly FrameworkRuleSetInventoryEntry[] = [
  { source: 'platform', configurationRef, ruleIds: ['react/hooks'] },
  { source: 'repository', configurationRef, ruleIds: ['vue/component'] },
];

function replay(
  execution: FrameworkLintExecutionFixture,
  repositoryIds = ['42', '43'],
  inventory: readonly FrameworkRuleSetInventoryEntry[] = inventories,
) {
  const execute = vi.fn(async (_input: ToolPackExecution) => ({
    status: 'succeeded' as const,
    report: reportBytes,
  }));
  const selection = selectFrameworkLintRules({
    selection: {
      snapshot: {
        baseRepositoryId: repositoryIds[0] ?? '',
        headRepositoryId: repositoryIds[1] ?? '',
      },
      repositoryConfigRef: configurationRef,
      platformConfigRef: configurationRef,
    },
    inventory,
    execution,
  });
  if (selection.status !== 'selected') return { selection, execute, ingest: vi.fn() };

  const selectedRuleIds = selection.ruleIds;
  const ingest = vi.fn(async (input: Parameters<EvidenceRuntime['ingest']>[0]) => {
    if (
      !input.report ||
      input.report.kind !== 'tool-json' ||
      input.report.options.format !== 'eslint-json'
    )
      throw new Error('expected runner ESLint JSON ingestion');
    return projectFrameworkLintEvidence(
      input.report.bytes,
      input.provenance,
      input.report.changedFiles,
      { origin: input.report.options.origin, ruleIds: selectedRuleIds },
    ) as never;
  });
  const result = runToolPackReport(request, { execute, ingest });
  return { selection, execute, ingest, result };
}

describe('framework pack replay', () => {
  it('projects only the fork platform rules from the runner report and retains receipt and fatal attribution', async () => {
    const run = replay({ source: 'platform', configurationRef });
    expect(run.selection).toMatchObject({
      source: 'platform',
      configurationRef,
      ruleIds: ['react/hooks'],
    });
    if (!('result' in run)) throw new Error('expected selected framework rules');
    const result = await run.result;
    const evidence = result.evidence as unknown as FrameworkLintEvidence;
    expect(run.execute).toHaveBeenCalledOnce();
    expect(run.execute.mock.calls[0]?.[0]).toMatchObject({
      configurationRef,
      version: '10.0.0',
      snapshot,
    });
    expect(result.receipt).toMatchObject({
      toolId: 'eslint',
      version: '10.0.0',
      configurationRef,
      snapshot,
    });
    expect(evidence.diagnostics).toMatchObject([{ name: 'react/hooks', change: 'changed_line' }]);
    expect(evidence.parseErrors).toMatchObject([{ status: 'error', change: 'changed_line' }]);
    expect(run.ingest).toHaveBeenCalledOnce();
  });

  it('projects only the same-repository rules from identical ESLint bytes', async () => {
    const run = replay({ source: 'repository', configurationRef }, ['42', '42']);
    expect(run.selection).toMatchObject({
      source: 'repository',
      configurationRef,
      ruleIds: ['vue/component'],
    });
    if (!('result' in run)) throw new Error('expected selected framework rules');
    const result = await run.result;
    const evidence = result.evidence as unknown as FrameworkLintEvidence;
    expect(evidence.diagnostics).toMatchObject([{ name: 'vue/component', change: 'changed_line' }]);
    expect(evidence.parseErrors).toMatchObject([{ status: 'error', change: 'changed_line' }]);
    expect(result.receipt).toMatchObject({ version: '10.0.0', configurationRef, snapshot });
    expect(run.execute).toHaveBeenCalledOnce();
    expect(run.ingest).toHaveBeenCalledOnce();
  });

  it.each([
    ['unavailable inventory', { source: 'platform', configurationRef }, []],
    ['mismatched execution', { source: 'repository', configurationRef }, inventories],
  ] as const)('%s stops before execution or ingestion', (_, execution, inventory) => {
    const run = replay(execution, ['42', '43'], inventory);
    expect(run.selection.status).toBe('unavailable');
    expect(run.execute).not.toHaveBeenCalled();
    expect(run.ingest).not.toHaveBeenCalled();
  });
});

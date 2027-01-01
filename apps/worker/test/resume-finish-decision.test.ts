import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import type { PinnedWorkflowSelection, TenantDatabase, TenantQueries } from '@ctr/db';
import {
  resumePinnedWorkflowNode,
  type PinnedNodeCompletionSnapshot,
} from '../src/resume-pinned-node.js';
import { dispatchWorkflowNode, type WorkflowFinishInput } from '../src/workflow-node-dispatch.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-finish-1';
const digest = 'c'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const copyOutput = (value: unknown) => structuredClone(value);

const document = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'resume-finish-decision',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'alpha-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'alpha', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'beta-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'beta', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'optional-node',
      type: 'specialist_agent',
      dependsOn: ['start'],
      config: { agent: 'gamma', manifestVersion: '1.0.0', timeoutMs: 10, maxCostMicrousd: 1 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['alpha-node', 'beta-node', 'optional-node'],
      config: {},
    },
  ],
});

const selection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: document.key,
  expectedDigest: digest,
};

const baseRecords: WorkflowCompletionLedger['records'] = [
  { nodeId: 'start', status: 'succeeded' },
  { nodeId: 'alpha-node', status: 'succeeded' },
  { nodeId: 'beta-node', status: 'succeeded' },
  { nodeId: 'optional-node', status: 'succeeded' },
];

const baseOutputs = {
  'alpha-node': { agentId: 'alpha', status: 'completed' },
  'beta-node': { agentId: 'beta', status: 'completed' },
  'optional-node': { agentId: 'gamma', status: 'completed' },
};

const baseFinish = (): WorkflowFinishInput => ({
  decision: computeAgentDecision({ findings: [] }),
  requiredSpecialists: ['alpha', 'beta'],
  specialistOutputs: [
    { nodeId: 'alpha-node', agentId: 'alpha' },
    { nodeId: 'beta-node', agentId: 'beta' },
    { nodeId: 'optional-node', agentId: 'gamma', required: false },
  ],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeSnapshot(
  records: WorkflowCompletionLedger['records'] = baseRecords,
  values: Readonly<Record<string, unknown>> = baseOutputs,
): PinnedNodeCompletionSnapshot {
  return {
    ledger: {
      tenantId,
      runId,
      versionId,
      ledger: {
        key: document.key,
        version: document.version,
        contentDigest: digest,
        records,
      },
    },
    outputs: {
      tenantId,
      runId,
      versionId,
      values,
    },
  };
}

function createFakeDatabase(options?: { defer?: boolean }) {
  const entered = deferred<void>();
  const release = deferred<void>();
  const database: TenantDatabase = {
    async transaction<T>(_tenantId: string, operation: (queries: TenantQueries) => Promise<T>) {
      entered.resolve();
      if (options?.defer) {
        await release.promise;
      }
      const queries: TenantQueries = {
        async query(sql: string, values: unknown[] = []) {
          if (sql.includes('FROM workflow_versions v')) {
            return {
              rows: [
                {
                  document_text: JSON.stringify(document),
                  version: document.version,
                  content_hash: digest,
                  stages: document.nodes.map((node, index) => ({
                    stage_key: node.id,
                    node_type: node.type,
                    ordinal: index + 1,
                    config: node.config,
                    config_matches: true,
                  })),
                } as never,
              ],
              command: 'SELECT',
              rowCount: 1,
              oid: 0,
              fields: [],
            };
          }
          if (sql.includes('::jsonb =')) {
            const [raw, roundTripped] = values;
            return {
              rows: [{ matches: raw === roundTripped } as never],
              command: 'SELECT',
              rowCount: 1,
              oid: 0,
              fields: [],
            };
          }
          throw new Error(`Unexpected query: ${sql}`);
        },
      };
      return operation(queries);
    },
    async close() {},
  };
  return { database, entered: entered.promise, release: () => release.resolve() };
}

function directDispatch(
  outputs: Readonly<Record<string, unknown>>,
  finish?: WorkflowFinishInput,
  records: WorkflowCompletionLedger['records'] = baseRecords,
) {
  return dispatchWorkflowNode({
    document,
    contentDigest: digest,
    ledger: {
      key: document.key,
      version: document.version,
      contentDigest: digest,
      records,
    },
    nodeId: 'finish',
    event,
    outputs,
    copyOutput,
    ...(finish !== undefined ? { finish } : {}),
  });
}

describe('resumePinnedWorkflowNode finish decision', () => {
  it('matches direct dispatch for completed, failed, skipped, and missing required specialists', async () => {
    const db = createFakeDatabase();
    const cases: {
      name: string;
      outputs: Record<string, unknown>;
      finish: WorkflowFinishInput;
      expectedState: string;
    }[] = [
      {
        name: 'all required completed (optional failed)',
        outputs: {
          ...baseOutputs,
          'optional-node': { agentId: 'gamma', status: 'failed' },
        },
        finish: baseFinish(),
        expectedState: 'approved',
      },
      {
        name: 'all required completed with humanReviewRequested',
        outputs: baseOutputs,
        finish: { ...baseFinish(), humanReviewRequested: true },
        expectedState: 'human_review',
      },
      {
        name: 'all required completed with hasNotes',
        outputs: baseOutputs,
        finish: { ...baseFinish(), hasNotes: true },
        expectedState: 'approved_with_notes',
      },
      {
        name: 'required specialist failed',
        outputs: {
          ...baseOutputs,
          'beta-node': { agentId: 'beta', status: 'failed' },
        },
        finish: baseFinish(),
        expectedState: 'failed',
      },
      {
        name: 'required specialist skipped',
        outputs: {
          ...baseOutputs,
          'beta-node': { agentId: 'beta', status: 'skipped' },
        },
        finish: baseFinish(),
        expectedState: 'incomplete',
      },
      {
        name: 'required specialist missing from mapping',
        outputs: baseOutputs,
        finish: {
          ...baseFinish(),
          specialistOutputs: [
            { nodeId: 'alpha-node', agentId: 'alpha' },
            { nodeId: 'optional-node', agentId: 'gamma', required: false },
          ],
        },
        expectedState: 'incomplete',
      },
    ];

    for (const testCase of cases) {
      const direct = await directDispatch(testCase.outputs, testCase.finish);
      const resumed = await resumePinnedWorkflowNode({
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(baseRecords, testCase.outputs),
        nodeId: 'finish',
        event,
        copyOutput,
        finish: testCase.finish,
      });

      expect(resumed, testCase.name).toEqual(direct);
      expect(resumed, testCase.name).toMatchObject({
        kind: 'executed',
        outcome: 'succeeded',
        output: { state: testCase.expectedState },
      });
    }
  });

  it('uses the built-in finish path instead of a supplied generic finish handler', async () => {
    const db = createFakeDatabase();
    const finishHandler = vi.fn(() => ({ state: 'custom' }));
    const finish = baseFinish();

    const direct = await directDispatch(baseOutputs, finish);
    const resumed = await resumePinnedWorkflowNode({
      database: db.database,
      selection,
      runId,
      snapshot: makeSnapshot(),
      nodeId: 'finish',
      event,
      copyOutput,
      finish,
      handlers: { finish: finishHandler },
    });

    expect(resumed).toEqual(direct);
    expect(finishHandler).not.toHaveBeenCalled();
  });

  it('preserves generic finish handlers when finish input is absent', async () => {
    const db = createFakeDatabase();
    const finishHandler = vi.fn(({ dependencies }) => ({
      custom: true,
      keys: Object.keys(dependencies).sort(),
    }));

    const resumed = await resumePinnedWorkflowNode({
      database: db.database,
      selection,
      runId,
      snapshot: makeSnapshot(),
      nodeId: 'finish',
      event,
      copyOutput,
      handlers: { finish: finishHandler },
    });

    expect(finishHandler).toHaveBeenCalledTimes(1);
    expect(resumed).toEqual({
      kind: 'executed',
      record: { nodeId: 'finish', status: 'succeeded' },
      outcome: 'succeeded',
      output: { custom: true, keys: ['alpha-node', 'beta-node', 'optional-node'] },
    });
  });

  it('rejects duplicate mappings just like direct dispatch', async () => {
    const db = createFakeDatabase();
    const duplicateNode: WorkflowFinishInput = {
      ...baseFinish(),
      specialistOutputs: [
        { nodeId: 'alpha-node', agentId: 'alpha' },
        { nodeId: 'alpha-node', agentId: 'beta' },
      ],
    };

    await expect(directDispatch(baseOutputs, duplicateNode)).rejects.toThrow(
      'Invalid specialist output mapping',
    );
    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(),
        nodeId: 'finish',
        event,
        copyOutput,
        finish: duplicateNode,
      }),
    ).rejects.toThrow('Invalid specialist output mapping');
  });

  it('rejects identity disagreement between output, mapping, and predecessor config', async () => {
    const db = createFakeDatabase();
    const finish = baseFinish();
    const mismatchedOutputs = {
      ...baseOutputs,
      'alpha-node': { agentId: 'beta', status: 'completed' },
    };

    await expect(directDispatch(mismatchedOutputs, finish)).rejects.toThrow(
      'Specialist result identity or status mismatch',
    );
    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(baseRecords, mismatchedOutputs),
        nodeId: 'finish',
        event,
        copyOutput,
        finish,
      }),
    ).rejects.toThrow('Specialist result identity or status mismatch');

    const swappedFinish: WorkflowFinishInput = {
      ...finish,
      specialistOutputs: [
        { nodeId: 'alpha-node', agentId: 'beta' },
        { nodeId: 'beta-node', agentId: 'alpha' },
        { nodeId: 'optional-node', agentId: 'gamma', required: false },
      ],
    };

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(),
        nodeId: 'finish',
        event,
        copyOutput,
        finish: swappedFinish,
      }),
    ).rejects.toThrow('Specialist mapping conflicts with predecessor configuration');

    const conflictingRequiredFinish: WorkflowFinishInput = {
      ...finish,
      specialistOutputs: [
        { nodeId: 'alpha-node', agentId: 'alpha', required: false },
        { nodeId: 'beta-node', agentId: 'beta' },
        { nodeId: 'optional-node', agentId: 'gamma', required: false },
      ],
    };

    await expect(
      resumePinnedWorkflowNode({
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(),
        nodeId: 'finish',
        event,
        copyOutput,
        finish: conflictingRequiredFinish,
      }),
    ).rejects.toThrow('Specialist mapping conflicts with required roster');
  });

  it('returns already_completed without copying outputs or running finish handlers', async () => {
    const db = createFakeDatabase();
    const copy = vi.fn(copyOutput);
    const finishHandler = vi.fn();
    const completedRecords: WorkflowCompletionLedger['records'] = [
      ...baseRecords,
      { nodeId: 'finish', status: 'succeeded' },
    ];

    const resumed = await resumePinnedWorkflowNode({
      database: db.database,
      selection,
      runId,
      snapshot: makeSnapshot(completedRecords, baseOutputs),
      nodeId: 'finish',
      event,
      copyOutput: copy,
      finish: baseFinish(),
      handlers: { finish: finishHandler },
    });

    expect(resumed).toEqual({ kind: 'already_completed', nodeId: 'finish' });
    expect(copy).not.toHaveBeenCalled();
    expect(finishHandler).not.toHaveBeenCalled();
  });

  it('rejects mutation of finish input during pinned workflow lookup', async () => {
    const mutations: {
      name: string;
      mutate: (input: { finish?: WorkflowFinishInput }) => void;
    }[] = [
      {
        name: 'replacing finish object',
        mutate: (input) => {
          input.finish = baseFinish();
        },
      },
      {
        name: 'mutating decision blocking flag',
        mutate: (input) => {
          (input.finish!.decision as { blocking: boolean }).blocking = true;
        },
      },
      {
        name: 'mutating decision reasons array',
        mutate: (input) => {
          (input.finish!.decision.reasons as string[]).push('injected');
        },
      },
      {
        name: 'mutating requiredSpecialists roster',
        mutate: (input) => {
          (input.finish!.requiredSpecialists as string[]).push('gamma');
        },
      },
      {
        name: 'mutating specialistOutputs mapping',
        mutate: (input) => {
          (input.finish!.specialistOutputs[0] as { agentId: string }).agentId = 'beta';
        },
      },
      {
        name: 'mutating specialistOutputs required flag',
        mutate: (input) => {
          (input.finish!.specialistOutputs[2] as { required?: boolean }).required = true;
        },
      },
      {
        name: 'mutating humanReviewRequested flag',
        mutate: (input) => {
          input.finish!.humanReviewRequested = true;
        },
      },
      {
        name: 'mutating hasNotes flag',
        mutate: (input) => {
          input.finish!.hasNotes = true;
        },
      },
      {
        name: 'clearing finish input',
        mutate: (input) => {
          delete input.finish;
        },
      },
    ];

    for (const testCase of mutations) {
      const db = createFakeDatabase({ defer: true });
      const copy = vi.fn(copyOutput);
      const finishHandler = vi.fn();
      const input = {
        database: db.database,
        selection,
        runId,
        snapshot: makeSnapshot(),
        nodeId: 'finish',
        event,
        copyOutput: copy,
        finish: baseFinish(),
        handlers: { finish: finishHandler },
      };

      const pending = resumePinnedWorkflowNode(input);
      await db.entered;
      testCase.mutate(input);
      db.release();

      await expect(pending, testCase.name).rejects.toThrow(
        'Resume inputs changed during pinned workflow lookup',
      );
      expect(copy, testCase.name).not.toHaveBeenCalled();
      expect(finishHandler, testCase.name).not.toHaveBeenCalled();
    }

    // Adding finish input when it was originally absent must also reject.
    const db = createFakeDatabase({ defer: true });
    const finishHandler = vi.fn();
    const input: Parameters<typeof resumePinnedWorkflowNode>[0] = {
      database: db.database,
      selection,
      runId,
      snapshot: makeSnapshot(),
      nodeId: 'finish',
      event,
      copyOutput,
      handlers: { finish: finishHandler },
    };
    const pending = resumePinnedWorkflowNode(input);
    await db.entered;
    input.finish = baseFinish();
    db.release();

    await expect(pending).rejects.toThrow('Resume inputs changed during pinned workflow lookup');
    expect(finishHandler).not.toHaveBeenCalled();
  });
});

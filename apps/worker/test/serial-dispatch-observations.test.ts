import { readFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from '../src/resume-pinned-node.js';
import type { WorkflowCompletionCommitRequest } from '../src/workflow-completion-commit.js';
import {
  runWorkflowSerialReplay,
  type WorkflowSerialReplayStore,
} from '../src/workflow-serial-replay.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const versionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'run-serial-obs-1';
const digestV1 = '1'.repeat(64);
const event = { type: 'pull_request' as const, admitted: true as const };
const copy = (value: unknown): unknown => deserialize(serialize(value));

const fastV1 = WorkflowDocumentSchema.parse(
  JSON.parse(
    readFileSync(new URL('../../../docs/examples/workflow-fast-v1.json', import.meta.url), 'utf8'),
  ),
);

const fastSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: fastV1.key,
  expectedDigest: digestV1,
};

const siblingDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'fixture-sibling-obs',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'route', type: 'routing', dependsOn: ['start'], config: { preset: 'sibling-obs' } },
    {
      id: 'a-unavailable',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-a',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'b-ready-transform',
      type: 'context_transform',
      dependsOn: ['route'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['a-unavailable', 'b-ready-transform'],
      config: {},
    },
  ],
});

const siblingSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: siblingDocument.key,
  expectedDigest: digestV1,
};

const failingBranchDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'fixture-failing-obs',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'route', type: 'routing', dependsOn: ['start'], config: { preset: 'failing-obs' } },
    {
      id: 'branch-a-fail',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-a',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'branch-b-ok',
      type: 'specialist_agent',
      dependsOn: ['route'],
      config: {
        agent: 'agent-b',
        manifestVersion: '1.0.0',
        timeoutMs: 30000,
        maxCostMicrousd: 100000,
      },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['branch-a-fail', 'branch-b-ok'],
      config: {},
    },
  ],
});

const failingBranchSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: failingBranchDocument.key,
  expectedDigest: digestV1,
};

function makeClock(start = 100, step = 5): () => number {
  let now = start;
  return () => {
    const current = now;
    now += step;
    return current;
  };
}

function makeStore(
  document: WorkflowDocument,
  contentDigest: string,
  options: {
    initialLedger?: WorkflowCompletionLedger;
    initialOutputs?: Record<string, unknown>;
    beforeCommit?: (
      request: WorkflowCompletionCommitRequest,
      current: PinnedNodeCompletionSnapshot,
    ) => 'committed' | 'conflict' | 'acknowledgement_unknown' | 'apply_then_throw' | undefined;
  } = {},
) {
  const initialLedger: WorkflowCompletionLedger = options.initialLedger ?? {
    key: document.key,
    version: document.version,
    contentDigest,
    records: [],
  };
  let stored: PinnedNodeCompletionSnapshot = {
    ledger: { tenantId, runId, versionId, ledger: copy(initialLedger) as WorkflowCompletionLedger },
    outputs: {
      tenantId,
      runId,
      versionId,
      values: copy(options.initialOutputs ?? {}) as Record<string, unknown>,
    },
  };
  let reads = 0;
  let commits = 0;

  const store: WorkflowSerialReplayStore = {
    async readSnapshot() {
      reads += 1;
      return copy(stored) as PinnedNodeCompletionSnapshot;
    },
    async compareAndCommit(request) {
      commits += 1;
      const override = options.beforeCommit?.(request, stored);
      if (override === 'apply_then_throw') {
        stored = {
          ledger: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            ledger: copy(request.ledger) as WorkflowCompletionLedger,
          },
          outputs: {
            tenantId: request.tenantId,
            runId: request.runId,
            versionId: request.versionId,
            values: copy(request.outputs) as Record<string, unknown>,
          },
        };
        throw new Error('lost acknowledgement after write');
      }
      if (override === 'conflict' || override === 'acknowledgement_unknown') return override;
      if (JSON.stringify(request.expectedLedger) !== JSON.stringify(stored.ledger.ledger)) {
        return 'conflict';
      }
      stored = {
        ledger: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          ledger: copy(request.ledger) as WorkflowCompletionLedger,
        },
        outputs: {
          tenantId: request.tenantId,
          runId: request.runId,
          versionId: request.versionId,
          values: copy(request.outputs) as Record<string, unknown>,
        },
      };
      return 'committed';
    },
  };

  return {
    store,
    getReads: () => reads,
    getCommits: () => commits,
    setStored: (next: PinnedNodeCompletionSnapshot) => {
      stored = copy(next) as PinnedNodeCompletionSnapshot;
    },
  };
}

describe('serial dispatch observations', () => {
  it('preserves the default result shape when observe is omitted', async () => {
    const { store } = makeStore(fastV1, digestV1);
    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router: () => ({ route: 'fast' }),
      handlers: {
        specialist_agent: () => ({ ok: true }),
        finish: () => ({ done: true }),
      },
    });

    expect(result.reason).toBe('complete');
    expect(Object.hasOwn(result, 'observations')).toBe(false);
    expect(result.observations).toBeUndefined();
  });

  it('rejects invalid observe options and overlong run identity before reading storage', async () => {
    const { store, getReads } = makeStore(fastV1, digestV1);
    await expect(
      runWorkflowSerialReplay({
        selection: fastSelection,
        runId,
        document: fastV1,
        contentDigest: digestV1,
        event,
        copyOutput: copy,
        store,
        observe: { clock: 'not-a-clock' as never },
      }),
    ).rejects.toThrow('Observation clock must be a function');
    await expect(
      runWorkflowSerialReplay({
        selection: fastSelection,
        runId: 'r'.repeat(129),
        document: fastV1,
        contentDigest: digestV1,
        event,
        copyOutput: copy,
        store,
        observe: { clock: makeClock() },
      }),
    ).rejects.toThrow('Workflow stage run identity is required');
    expect(getReads()).toBe(0);
  });

  it('records observations only for nodes dispatched in each leg of a step-limited restart', async () => {
    const { store } = makeStore(fastV1, digestV1);
    const clock = makeClock(10, 5);

    const firstLeg = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      maxSteps: 2,
      observe: { clock },
      router: () => ({ route: 'fast' }),
      handlers: {
        specialist_agent: () => {
          throw new Error('must not run during first leg');
        },
      },
    });

    expect(firstLeg.reason).toBe('paused_step_limit');
    expect(firstLeg.observations).toEqual([
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'start', type: 'trigger' },
          startedAt: 10,
          finishedAt: 15,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'route', type: 'routing' },
          startedAt: 20,
          finishedAt: 25,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
    ]);

    const secondLeg = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      observe: { clock },
      router: () => {
        throw new Error('must not replay completed router');
      },
      handlers: {
        specialist_agent: () => ({ ok: true }),
        finish: () => ({ done: true }),
      },
    });

    expect(secondLeg.reason).toBe('complete');
    // Completed nodes (`start`, `route`) produce no extra observations on resume.
    expect(secondLeg.observations).toEqual([
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'targeted-review', type: 'specialist_agent' },
          startedAt: 30,
          finishedAt: 35,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'finish', type: 'finish' },
          startedAt: 40,
          finishedAt: 45,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
    ]);
  });

  it('produces no extra observations when resuming an already completed workflow', async () => {
    const { store } = makeStore(fastV1, digestV1, {
      initialLedger: {
        key: fastV1.key,
        version: fastV1.version,
        contentDigest: digestV1,
        records: [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'route', status: 'succeeded' },
          { nodeId: 'targeted-review', status: 'succeeded' },
          { nodeId: 'finish', status: 'succeeded' },
        ],
      },
      initialOutputs: {
        start: event,
        route: { route: 'fast' },
        'targeted-review': { ok: true },
        finish: { done: true },
      },
    });
    const clock = vi.fn(makeClock());

    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      observe: { clock },
    });

    expect(result.reason).toBe('complete');
    expect(result.observations).toEqual([]);
    expect(clock).not.toHaveBeenCalled();
  });

  it('skips observing an unavailable handler while observing a ready sibling', async () => {
    const { store } = makeStore(siblingDocument, digestV1);
    const result = await runWorkflowSerialReplay({
      selection: siblingSelection,
      runId,
      document: siblingDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      observe: { clock: makeClock(100, 10) },
      router: () => ({ route: 'sibling' }),
      handlers: {
        context_transform: () => ({ transformed: true }),
      },
    });

    expect(result.reason).toBe('paused_unavailable');
    expect(result.unavailableNodeIds).toEqual(['a-unavailable']);
    expect(result.dispatchedNodeIds).toEqual(['start', 'route', 'b-ready-transform']);
    expect(result.observations?.map((obs) => obs.dispatch.node)).toEqual([
      { id: 'start', type: 'trigger' },
      { id: 'route', type: 'routing' },
      { id: 'b-ready-transform', type: 'context_transform' },
    ]);
    expect(result.observations?.every((obs) => obs.persistence === 'committed')).toBe(true);
  });

  it('records failed dispatch status distinctly from committed persistence and redacts handler errors', async () => {
    const { store } = makeStore(failingBranchDocument, digestV1);
    const secretDetail = 'secret-provider-error-token';

    const result = await runWorkflowSerialReplay({
      selection: failingBranchSelection,
      runId,
      document: failingBranchDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      observe: { clock: makeClock(200, 3) },
      router: () => ({ route: 'branch' }),
      handlers: {
        specialist_agent: ({ node }) => {
          node.id = 'mutated-by-handler';
          if (node.config.agent === 'agent-a') throw new Error(secretDetail);
          return { agentId: node.config.agent };
        },
      },
    });

    expect(result.reason).toBe('complete');
    expect(result.observations).toHaveLength(4);
    expect(result.observations?.[2]).toEqual({
      dispatch: {
        run: { tenantId, runId },
        workflow: {
          key: failingBranchDocument.key,
          version: failingBranchDocument.version,
          contentDigest: digestV1,
        },
        node: { id: 'branch-a-fail', type: 'specialist_agent' },
        startedAt: 212,
        finishedAt: 215,
        status: 'failed',
      },
      persistence: 'committed',
    });
    expect(result.observations?.[3]).toMatchObject({
      dispatch: {
        node: { id: 'branch-b-ok', type: 'specialist_agent' },
        status: 'succeeded',
      },
      persistence: 'committed',
    });
    expect(JSON.stringify(result.observations)).not.toContain(secretDetail);
    expect(JSON.stringify(result.observations)).not.toContain('mutated-by-handler');
  });

  it('includes prior and conflicting dispatch observations without conflating conflict with dispatch status', async () => {
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const holder = makeStore(fastV1, digestV1, {
      beforeCommit: (request) => {
        if (request.ledger.records.at(-1)?.nodeId === 'route') {
          holder.setStored({
            ledger: {
              tenantId,
              runId,
              versionId,
              ledger: {
                key: fastV1.key,
                version: fastV1.version,
                contentDigest: digestV1,
                records: [
                  { nodeId: 'start', status: 'succeeded' },
                  { nodeId: 'route', status: 'succeeded' },
                ],
              },
            },
            outputs: {
              tenantId,
              runId,
              versionId,
              values: { start: event, route: { winner: 'other-worker' } },
            },
          });
          return 'conflict';
        }
        return undefined;
      },
    });

    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: holder.store,
      observe: { clock: makeClock(1, 1) },
      router,
      handlers: {
        specialist_agent: () => {
          throw new Error('must not run after conflict');
        },
      },
    });

    expect(result.reason).toBe('commit_conflict');
    expect(result.observations).toEqual([
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'start', type: 'trigger' },
          startedAt: 1,
          finishedAt: 2,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'route', type: 'routing' },
          startedAt: 3,
          finishedAt: 4,
          status: 'succeeded',
        },
        persistence: 'conflict',
      },
    ]);
  });

  it('includes dispatch observations before and at a lost acknowledgement followed by authoritative readback', async () => {
    const specialist = vi.fn(() => ({ shouldNotRun: true }));
    const holder = makeStore(fastV1, digestV1, {
      beforeCommit: (request) => {
        if (request.ledger.records.at(-1)?.nodeId === 'route') return 'apply_then_throw';
        return undefined;
      },
    });

    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: holder.store,
      observe: { clock: makeClock(50, 5) },
      router: () => ({ route: 'fast' }),
      handlers: { specialist_agent: specialist },
    });

    expect(result.reason).toBe('commit_acknowledgement_unknown');
    expect(holder.getCommits()).toBe(2);
    expect(holder.getReads()).toBe(2);
    expect(specialist).not.toHaveBeenCalled();
    expect(result.reconciled?.nodeId).toBe('route');
    expect(result.reconciled?.replay.completed).toEqual(['route', 'start']);
    expect(result.reconciled?.replay.ready).toEqual(['targeted-review']);
    expect(result.observations).toEqual([
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'start', type: 'trigger' },
          startedAt: 50,
          finishedAt: 55,
          status: 'succeeded',
        },
        persistence: 'committed',
      },
      {
        dispatch: {
          run: { tenantId, runId },
          workflow: { key: fastV1.key, version: fastV1.version, contentDigest: digestV1 },
          node: { id: 'route', type: 'routing' },
          startedAt: 60,
          finishedAt: 65,
          status: 'succeeded',
        },
        persistence: 'acknowledgement_unknown',
      },
    ]);
  });

  it('rejects a non-finite clock before dispatching or committing', async () => {
    const { store, getCommits } = makeStore(fastV1, digestV1);
    const router = vi.fn(() => ({ route: 'fast' }));

    await expect(
      runWorkflowSerialReplay({
        selection: fastSelection,
        runId,
        document: fastV1,
        contentDigest: digestV1,
        event,
        copyOutput: copy,
        store,
        observe: { clock: () => Number.NaN },
        router,
      }),
    ).rejects.toThrow('finite number');

    expect(router).not.toHaveBeenCalled();
    expect(getCommits()).toBe(0);
  });
});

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
const runId = 'run-serial-1';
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

const branchingDocument = WorkflowDocumentSchema.parse({
  schemaVersion: 1,
  key: 'fixture-branch',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'route', type: 'routing', dependsOn: ['start'], config: { preset: 'fixture-branch' } },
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
      id: 'blocked-descendant',
      type: 'context_transform',
      dependsOn: ['branch-a-fail'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'independent-after-b',
      type: 'context_transform',
      dependsOn: ['branch-b-ok'],
      config: { transform: 'truncate', maxCharacters: 4000 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: ['blocked-descendant', 'independent-after-b'],
      config: {},
    },
  ],
});

const branchSelection: PinnedWorkflowSelection = {
  tenantId,
  versionId,
  templateKey: branchingDocument.key,
  expectedDigest: digestV1,
};

function makeStore(
  document: WorkflowDocument,
  contentDigest: string,
  options: {
    initialLedger?: WorkflowCompletionLedger;
    initialOutputs?: Record<string, unknown>;
    beforeCommit?: (
      request: WorkflowCompletionCommitRequest,
      current: PinnedNodeCompletionSnapshot,
    ) => 'committed' | 'conflict' | 'acknowledgement_unknown' | 'throw' | 'apply_then_throw';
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
  const committedRequests: WorkflowCompletionCommitRequest[] = [];

  const store: WorkflowSerialReplayStore = {
    async readSnapshot() {
      reads += 1;
      return copy(stored) as PinnedNodeCompletionSnapshot;
    },
    async compareAndCommit(request) {
      commits += 1;
      committedRequests.push(request);
      const override = options.beforeCommit?.(request, stored);
      if (override === 'throw') throw new Error('lost acknowledgement');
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
    getStored: () => copy(stored) as PinnedNodeCompletionSnapshot,
    setStored: (next: PinnedNodeCompletionSnapshot) => {
      stored = copy(next) as PinnedNodeCompletionSnapshot;
    },
    getReads: () => reads,
    getCommits: () => commits,
    committedRequests,
  };
}

describe('runWorkflowSerialReplay', () => {
  it('runs a pinned DAG serially, checkpoints every node, and matches uninterrupted execution', async () => {
    const { store, committedRequests, getStored } = makeStore(fastV1, digestV1);
    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router: ({ preset }) => ({ route: preset }),
      handlers: {
        specialist_agent: ({ node, dependencies }) => ({
          agentId: node.config.agent,
          routed: dependencies.route,
        }),
        finish: ({ dependencies }) => ({ done: true, review: dependencies['targeted-review'] }),
      },
    });

    expect(result.reason).toBe('complete');
    expect(result.steps).toBe(4);
    expect(result.dispatchedNodeIds).toEqual(['start', 'route', 'targeted-review', 'finish']);
    expect(committedRequests.map((req) => req.ledger.records.at(-1)?.nodeId)).toEqual([
      'start',
      'route',
      'targeted-review',
      'finish',
    ]);
    expect(result.snapshot).toEqual(getStored());
    expect(result.replay).toEqual({
      ready: [],
      completed: ['finish', 'route', 'start', 'targeted-review'],
      waiting: [],
      prevented: [],
    });
  });

  it('interrupts after routing and restarts against the pinned template even when a newer template exists', async () => {
    const baseline = makeStore(fastV1, digestV1);
    const full = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: baseline.store,
      router: ({ preset }) => ({ route: preset }),
      handlers: {
        specialist_agent: ({ node }) => ({ agentId: node.config.agent, v: 1 }),
        finish: ({ dependencies }) => ({ done: true, review: dependencies['targeted-review'] }),
      },
    });

    const interrupted = makeStore(fastV1, digestV1);
    const firstLeg = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: interrupted.store,
      maxSteps: 2,
      router: ({ preset }) => ({ route: preset }),
      handlers: {
        specialist_agent: () => {
          throw new Error('should not run before restart');
        },
      },
    });

    expect(firstLeg.reason).toBe('paused_step_limit');
    expect(firstLeg.dispatchedNodeIds).toEqual(['start', 'route']);
    expect(firstLeg.replay.ready).toEqual(['targeted-review']);

    // A newer template v2 exists in the environment, but the restarted run stays pinned to v1.
    const templates = new Map<string, { document: WorkflowDocument; digest: string }>([
      [fastSelection.versionId, { document: fastV1, digest: digestV1 }],
      [
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        {
          document: WorkflowDocumentSchema.parse({
            ...fastV1,
            version: 2,
            nodes: [
              ...fastV1.nodes.slice(0, 3),
              {
                id: 'extra-v2-node',
                type: 'context_transform',
                dependsOn: ['targeted-review'],
                config: { transform: 'truncate', maxCharacters: 4000 },
              },
              { id: 'finish', type: 'finish', dependsOn: ['extra-v2-node'], config: {} },
            ],
          }),
          digest: '2'.repeat(64),
        },
      ],
    ]);
    const pinnedTemplate = templates.get(fastSelection.versionId)!;

    const secondLeg = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: pinnedTemplate.document,
      contentDigest: pinnedTemplate.digest,
      event,
      copyOutput: copy,
      store: interrupted.store,
      router: () => {
        throw new Error('router must not run again on restart');
      },
      handlers: {
        specialist_agent: ({ node }) => ({ agentId: node.config.agent, v: 1 }),
        finish: ({ dependencies }) => ({ done: true, review: dependencies['targeted-review'] }),
      },
    });

    expect(secondLeg.reason).toBe('complete');
    expect(secondLeg.dispatchedNodeIds).toEqual(['targeted-review', 'finish']);
    expect(secondLeg.snapshot.ledger).toEqual(full.snapshot.ledger);
    expect(secondLeg.snapshot.outputs).toEqual(full.snapshot.outputs);
    expect(secondLeg.replay).toEqual(full.replay);
  });

  it('pauses without spinning when remaining handlers are unavailable', async () => {
    const { store, getCommits } = makeStore(fastV1, digestV1);
    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      router: () => ({ route: 'fast' }),
    });

    expect(result.reason).toBe('paused_unavailable');
    expect(result.steps).toBe(2);
    expect(result.dispatchedNodeIds).toEqual(['start', 'route']);
    expect(result.unavailableNodeIds).toEqual(['targeted-review']);
    expect(result.replay.ready).toEqual(['targeted-review']);
    expect(getCommits()).toBe(2);
  });

  it('chooses ready nodes in deterministic order, completes independent work after a failure, and blocks descendants', async () => {
    const handlers = {
      specialist_agent: ({ node }: { node: { config: { agent: string } } }) => {
        if (node.config.agent === 'agent-a') throw new Error('branch a failed');
        return { agentId: node.config.agent, status: 'completed' };
      },
      context_transform: ({
        dependencies,
      }: {
        dependencies: Readonly<Record<string, unknown>>;
      }) => ({
        transformed: dependencies,
      }),
      finish: ({ dependencies }: { dependencies: Readonly<Record<string, unknown>> }) => ({
        finished: true,
        input: dependencies['independent-after-b'],
      }),
    };

    const uninterrupted = makeStore(branchingDocument, digestV1);
    const full = await runWorkflowSerialReplay({
      selection: branchSelection,
      runId,
      document: branchingDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: uninterrupted.store,
      router: () => ({ route: 'branch' }),
      handlers,
    });

    expect(full.reason).toBe('complete');
    expect(full.dispatchedNodeIds).toEqual([
      'start',
      'route',
      'branch-a-fail',
      'branch-b-ok',
      'independent-after-b',
    ]);
    expect(full.replay.prevented).toEqual(['blocked-descendant', 'finish']);
    expect(Object.hasOwn(full.snapshot.outputs.values, 'branch-a-fail')).toBe(false);
    expect(Object.hasOwn(full.snapshot.outputs.values, 'blocked-descendant')).toBe(false);
    expect(Object.hasOwn(full.snapshot.outputs.values, 'finish')).toBe(false);
    expect(full.snapshot.outputs.values['independent-after-b']).toEqual({
      transformed: { 'branch-b-ok': { agentId: 'agent-b', status: 'completed' } },
    });

    // Compare against an interrupted run paused right after routing.
    const interrupted = makeStore(branchingDocument, digestV1);
    await runWorkflowSerialReplay({
      selection: branchSelection,
      runId,
      document: branchingDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: interrupted.store,
      maxSteps: 2,
      router: () => ({ route: 'branch' }),
    });
    const resumed = await runWorkflowSerialReplay({
      selection: branchSelection,
      runId,
      document: branchingDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: interrupted.store,
      handlers,
    });

    expect(resumed.snapshot.ledger).toEqual(full.snapshot.ledger);
    expect(resumed.snapshot.outputs).toEqual(full.snapshot.outputs);
    expect(resumed.replay).toEqual(full.replay);
  });

  it('skips an unavailable sibling to run an available ready node before pausing', async () => {
    const { store } = makeStore(branchingDocument, digestV1, {
      initialLedger: {
        key: branchingDocument.key,
        version: branchingDocument.version,
        contentDigest: digestV1,
        records: [
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: 'route', status: 'succeeded' },
        ],
      },
      initialOutputs: {
        start: { type: 'pull_request', admitted: true },
        route: { route: 'branch' },
      },
    });
    const result = await runWorkflowSerialReplay({
      selection: branchSelection,
      runId,
      document: branchingDocument,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store,
      handlers: {
        context_transform: () => ({ ok: true }),
      },
    });

    // Both specialists are unavailable, so it pauses immediately with zero commits.
    expect(result.reason).toBe('paused_unavailable');
    expect(result.steps).toBe(0);
    expect(result.unavailableNodeIds).toEqual(['branch-a-fail', 'branch-b-ok']);
  });

  it('re-reads authoritative state after a commit conflict and stops without another invocation', async () => {
    const competingLedger: WorkflowCompletionLedger = {
      key: fastV1.key,
      version: fastV1.version,
      contentDigest: digestV1,
      records: [{ nodeId: 'start', status: 'succeeded' }],
    };
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const holder: ReturnType<typeof makeStore> = makeStore(fastV1, digestV1, {
      beforeCommit: () => {
        holder.setStored({
          ledger: { tenantId, runId, versionId, ledger: competingLedger },
          outputs: {
            tenantId,
            runId,
            versionId,
            values: { start: { type: 'pull_request', admitted: true, winner: 'other-worker' } },
          },
        });
        return 'conflict';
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
      router,
    });

    expect(result.reason).toBe('commit_conflict');
    expect(result.steps).toBe(1);
    expect(result.dispatchedNodeIds).toEqual(['start']);
    expect(router).not.toHaveBeenCalled();
    expect(holder.getReads()).toBe(2);
    expect(result.reconciled?.nodeId).toBe('start');
    expect(result.reconciled?.authoritativeSnapshot.outputs.values.start).toEqual({
      type: 'pull_request',
      admitted: true,
      winner: 'other-worker',
    });
    expect(result.reconciled?.replay.ready).toEqual(['route']);
  });

  it('re-reads authoritative state after an uncertain commit outcome and never retries', async () => {
    const router = vi.fn(() => ({ route: 'should-not-run' }));
    const holder = makeStore(fastV1, digestV1, {
      beforeCommit: () => 'apply_then_throw',
    });

    const result = await runWorkflowSerialReplay({
      selection: fastSelection,
      runId,
      document: fastV1,
      contentDigest: digestV1,
      event,
      copyOutput: copy,
      store: holder.store,
      router,
    });

    expect(result.reason).toBe('commit_acknowledgement_unknown');
    expect(result.steps).toBe(1);
    expect(holder.getCommits()).toBe(1);
    expect(holder.getReads()).toBe(2);
    expect(router).not.toHaveBeenCalled();
    expect(result.reconciled?.nodeId).toBe('start');
    expect(result.reconciled?.replay.completed).toEqual(['start']);
    expect(result.reconciled?.replay.ready).toEqual(['route']);
  });

  it('rejects invalid maxSteps, mismatched pins, and un-admitted events before reading storage', async () => {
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
        maxSteps: fastV1.nodes.length + 1,
      }),
    ).rejects.toThrow();
    await expect(
      runWorkflowSerialReplay({
        selection: { ...fastSelection, expectedDigest: '2'.repeat(64) },
        runId,
        document: fastV1,
        contentDigest: digestV1,
        event,
        copyOutput: copy,
        store,
      }),
    ).rejects.toThrow();
    await expect(
      runWorkflowSerialReplay({
        selection: fastSelection,
        runId,
        document: fastV1,
        contentDigest: digestV1,
        event: { type: 'pull_request', admitted: false } as never,
        copyOutput: copy,
        store,
      }),
    ).rejects.toThrow();
    expect(getReads()).toBe(0);
  });
});

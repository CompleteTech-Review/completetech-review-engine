import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runCustomWorkflowSmoke } from '../src/custom-workflow-smoke.js';

const documentBytes = readFileSync(
  new URL('../../../docs/examples/workflow-custom-v1.json', import.meta.url),
);
const contentDigest = createHash('sha256').update(documentBytes).digest('hex');
const identity = { key: 'fixture-custom', version: 1, contentDigest };
const input = () => ({
  tenant: 'tenant-a',
  approval: { tenant: 'tenant-a', ...identity },
  identity,
  documentBytes,
});
const succeeded = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const failed = (nodeId: string) => ({ nodeId, status: 'failed' as const });

const fixtures = [
  {
    label: 'success',
    failNode: undefined,
    expectedOutcome: 'succeeded',
    completed: ['alpha', 'beta', 'finish', 'fork', 'join', 'start'],
    prevented: [],
  },
  {
    label: 'failure',
    failNode: 'beta',
    expectedOutcome: 'failed',
    completed: ['alpha', 'beta', 'fork', 'start'],
    prevented: ['finish', 'join'],
  },
] as const;

type Record = ReturnType<typeof succeeded> | ReturnType<typeof failed>;
const ledger = (records: Record[]) => ({ ...identity, records });
const successfulPrefix = [succeeded('start'), succeeded('fork')];

describe('custom workflow restart corpus', () => {
  it.each(fixtures)('$label resumes every reachable deterministic cut', async (fixture) => {
    const invoke = vi.fn(async (node: { id: string }) =>
      node.id === fixture.failNode ? ('failed' as const) : ('succeeded' as const),
    );
    const uninterrupted = await runCustomWorkflowSmoke({
      ...input(),
      fixture: fixture.label,
      handler: invoke,
    });
    const fullTrace = invoke.mock.calls.map(([node]) => node.id);
    expect(uninterrupted.outcome).toBe(fixture.expectedOutcome);
    expect(uninterrupted.replay.completed).toEqual(fixture.completed);
    expect(uninterrupted.replay.prevented).toEqual(fixture.prevented);

    const branchStates: Array<[string, Record]> = [
      ['alpha', succeeded('alpha')],
      ['beta', fixture.failNode === 'beta' ? failed('beta') : succeeded('beta')],
    ];
    const cuts: Record[][] = [
      [],
      [succeeded('start')],
      [...successfulPrefix],
      [...successfulPrefix, branchStates[0]![1]],
      [...successfulPrefix, branchStates[1]![1]],
      [...successfulPrefix, branchStates[1]![1], branchStates[0]![1]],
      [...successfulPrefix, branchStates[0]![1], branchStates[1]![1]],
    ];
    if (fixture.expectedOutcome === 'succeeded') {
      cuts.push(
        [...successfulPrefix, succeeded('alpha'), succeeded('beta'), succeeded('join')],
        [
          ...successfulPrefix,
          succeeded('alpha'),
          succeeded('beta'),
          succeeded('join'),
          succeeded('finish'),
        ],
      );
    }

    for (const records of cuts) {
      const calls = vi.fn(async (node: { id: string }) =>
        node.id === fixture.failNode ? ('failed' as const) : ('succeeded' as const),
      );
      const resumed = await runCustomWorkflowSmoke({
        ...input(),
        fixture: fixture.label,
        ledger: ledger(records),
        handler: calls,
      });
      const previouslyCompleted = new Set(records.map((record) => record.nodeId));
      expect(calls.mock.calls.map(([node]) => node.id)).toEqual(
        fullTrace.filter((id) => !previouslyCompleted.has(id)),
      );
      expect(resumed.outcome).toBe(uninterrupted.outcome);
      expect(resumed.replay).toEqual(uninterrupted.replay);
      expect(resumed.ledger.records).toEqual([
        ...records,
        ...calls.mock.calls.map(([node]) => ({
          nodeId: node.id,
          status: node.id === fixture.failNode ? 'failed' : 'succeeded',
        })),
      ]);
      expect(resumed.replay.prevented).toEqual(fixture.prevented);
    }
  });

  it('keeps the other sibling eligible after either sibling fails', async () => {
    for (const [failedNode, remainingNode] of [
      ['alpha', 'beta'],
      ['beta', 'alpha'],
    ] as const) {
      const calls = vi.fn(async (node: { id: string }) =>
        node.id === failedNode ? ('failed' as const) : ('succeeded' as const),
      );
      const resumed = await runCustomWorkflowSmoke({
        ...input(),
        fixture: `failure-${failedNode}`,
        ledger: ledger([...successfulPrefix, failed(failedNode)]),
        handler: calls,
      });
      expect(calls.mock.calls.map(([node]) => node.id)).toEqual([remainingNode]);
      expect(resumed.replay.prevented).toEqual(['finish', 'join']);
    }
  });

  it('rejects a join record without both successful sibling prerequisites before dispatch', async () => {
    const handler = vi.fn(async () => 'succeeded' as const);
    await expect(
      runCustomWorkflowSmoke({
        ...input(),
        fixture: 'success',
        ledger: ledger([...successfulPrefix, succeeded('alpha'), succeeded('join')]),
        handler,
      }),
    ).rejects.toThrow('Completion requires successful predecessors');
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects approval pinned to different document bytes before dispatch', async () => {
    const handler = vi.fn(async () => 'succeeded' as const);
    const alteredBytes = Buffer.from(`${documentBytes.toString()}\n`);
    await expect(
      runCustomWorkflowSmoke({
        ...input(),
        documentBytes: alteredBytes,
        fixture: 'success',
        handler,
      }),
    ).rejects.toThrow('Workflow content digest mismatch');
    expect(handler).not.toHaveBeenCalled();
  });
});

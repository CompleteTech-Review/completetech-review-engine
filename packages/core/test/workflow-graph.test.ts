import { describe, expect, it } from 'vitest';
import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '../src/index.js';

const digest = 'a'.repeat(64);
const document: WorkflowDocument = {
  schemaVersion: 1,
  key: 'review',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'fork', type: 'parallel_branch', dependsOn: ['start'], config: { maxConcurrency: 2 } },
    { id: 'zeta', type: 'routing', dependsOn: ['fork'], config: { preset: 'standard' } },
    { id: 'alpha', type: 'routing', dependsOn: ['fork'], config: { preset: 'standard' } },
    { id: 'join', type: 'consensus', dependsOn: ['zeta', 'alpha'], config: { strategy: 'all' } },
    { id: 'end', type: 'finish', dependsOn: ['join'], config: {} },
  ],
};
const ledger = (records: WorkflowCompletionLedger['records'] = []): WorkflowCompletionLedger => ({
  key: 'review',
  version: 1,
  contentDigest: digest,
  records,
});
const success = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });
const replay = (records: WorkflowCompletionLedger['records']) =>
  replayWorkflowGraph(document, digest, ledger(records));

describe('workflow graph replay', () => {
  it('restores partial work, schedules fan-out and joins only after both succeed', () => {
    expect(replay([])).toEqual({
      ready: ['start'],
      completed: [],
      waiting: ['alpha', 'end', 'fork', 'join', 'zeta'],
      prevented: [],
    });
    expect(replay([success('start'), success('fork')])).toEqual({
      ready: ['alpha', 'zeta'],
      completed: ['fork', 'start'],
      waiting: ['end', 'join'],
      prevented: [],
    });
    expect(replay([success('start'), success('fork'), success('alpha')]).ready).toEqual(['zeta']);
    expect(
      replay([success('start'), success('fork'), success('alpha'), success('zeta')]).ready,
    ).toEqual(['join']);
    expect(
      replay([
        success('start'),
        success('fork'),
        success('alpha'),
        success('zeta'),
        success('join'),
        success('end'),
      ]),
    ).toEqual({
      ready: [],
      completed: ['alpha', 'end', 'fork', 'join', 'start', 'zeta'],
      waiting: [],
      prevented: [],
    });
  });
  it('is independent of node, dependency and completion record order', () => {
    const records = [success('start'), success('fork'), success('zeta'), success('alpha')];
    const expected = replay(records);
    const reordered = structuredClone(document);
    reordered.nodes.reverse();
    for (const node of reordered.nodes) node.dependsOn.reverse();
    expect(replayWorkflowGraph(reordered, digest, ledger(records.reverse()))).toEqual(expected);
  });
  it('propagates failure without preventing independent work', () => {
    expect(
      replay([success('start'), success('fork'), { nodeId: 'alpha', status: 'failed' }]),
    ).toEqual({
      ready: ['zeta'],
      completed: ['alpha', 'fork', 'start'],
      waiting: [],
      prevented: ['end', 'join'],
    });
  });
  it.each([
    [success('unknown')],
    [success('start'), success('start')],
    [success('fork')],
    [success('start'), { nodeId: 'fork', status: 'failed' as const }, success('alpha')],
    [success('start'), success('fork'), success('join')],
  ])('rejects inconsistent completion history %#', (...records) => {
    expect(() => replay(records)).toThrow();
  });
  it('rejects mismatched or malformed pins and invalid records', () => {
    for (const changed of [
      { key: 'other' },
      { version: 2 },
      { contentDigest: 'b'.repeat(64) },
      { contentDigest: 'bad' },
    ]) {
      expect(() => replayWorkflowGraph(document, digest, { ...ledger(), ...changed })).toThrow();
    }
    expect(() => replayWorkflowGraph(document, 'bad', ledger())).toThrow();
    expect(() =>
      replayWorkflowGraph(
        document,
        digest,
        ledger([{ nodeId: 'start', status: 'unknown' } as never]),
      ),
    ).toThrow();
    expect(() => replay(Array.from({ length: 129 }, () => success('start')))).toThrow();
    const invalid = structuredClone(document);
    invalid.nodes[0]!.dependsOn = ['end'];
    expect(() => replayWorkflowGraph(invalid, digest, ledger())).toThrow();
  });
});

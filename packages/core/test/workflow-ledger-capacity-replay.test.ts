import { describe, expect, it } from 'vitest';
import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '../src/index.js';

const digest = 'c'.repeat(64);
const pin = { schemaVersion: 1 as const, key: 'capacity-replay', version: 7 };
type Status = 'succeeded' | 'failed';
type RecordEntry = WorkflowCompletionLedger['records'][number];

function node(id: string, type: 'routing' | 'finish', dependsOn: string[]) {
  return type === 'finish'
    ? { id, type, dependsOn, config: {} }
    : { id, type, dependsOn, config: { preset: 'standard' } };
}

function wideGraph(): WorkflowDocument {
  const start = {
    id: 'start',
    type: 'trigger' as const,
    dependsOn: [],
    config: { event: 'pull_request' as const },
  };
  const branches = Array.from({ length: 125 }, (_, index) =>
    node(`branch-${String(index).padStart(3, '0')}`, 'routing', ['start']),
  );
  return {
    ...pin,
    nodes: [
      start,
      ...branches,
      {
        id: 'join',
        type: 'consensus',
        dependsOn: branches.map(({ id }) => id),
        config: { strategy: 'all' },
      },
      node('finish', 'finish', ['join']),
    ],
  };
}

function chainGraph(): WorkflowDocument {
  const nodes: WorkflowDocument['nodes'] = [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
  ];
  let previous = 'start';
  for (let index = 1; index <= 126; index += 1) {
    const id = `step-${String(index).padStart(3, '0')}`;
    nodes.push(node(id, 'routing', [previous]));
    previous = id;
  }
  nodes.push(node('finish', 'finish', [previous]));
  return { ...pin, nodes };
}

function ledger(records: RecordEntry[] = []): WorkflowCompletionLedger {
  return { key: pin.key, version: pin.version, contentDigest: digest, records };
}

function oracle(document: WorkflowDocument, records: RecordEntry[]) {
  const status = new Map(records.map(({ nodeId, status }) => [nodeId, status]));
  const ancestors = new Map<string, Set<string>>();
  for (const current of document.nodes) {
    const found = new Set<string>();
    const pending = [...current.dependsOn];
    while (pending.length) {
      const id = pending.pop()!;
      if (found.has(id)) continue;
      found.add(id);
      pending.push(...document.nodes.find(({ id: candidate }) => candidate === id)!.dependsOn);
    }
    ancestors.set(current.id, found);
  }
  const result = {
    ready: [] as string[],
    completed: [] as string[],
    waiting: [] as string[],
    prevented: [] as string[],
  };
  for (const current of document.nodes) {
    if (status.has(current.id)) result.completed.push(current.id);
    else if ([...ancestors.get(current.id)!].some((id) => status.get(id) === 'failed'))
      result.prevented.push(current.id);
    else if (current.dependsOn.every((id) => status.get(id) === 'succeeded'))
      result.ready.push(current.id);
    else result.waiting.push(current.id);
  }
  for (const ids of Object.values(result)) ids.sort();
  return result;
}

function legalPrefix(document: WorkflowDocument, count: number, failedId?: string): RecordEntry[] {
  const records: RecordEntry[] = [];
  const done = new Set<string>();
  for (const current of document.nodes) {
    if (records.length === count) break;
    if (!current.dependsOn.every((id) => done.has(id))) continue;
    const status: Status = current.id === failedId ? 'failed' : 'succeeded';
    records.push({ nodeId: current.id, status });
    done.add(current.id);
  }
  return records;
}

function assertReplay(document: WorkflowDocument, records: RecordEntry[]) {
  const docBefore = structuredClone(document);
  const ledgerValue = ledger(records);
  const ledgerBefore = structuredClone(ledgerValue);
  const expected = oracle(document, records);
  expect(replayWorkflowGraph(document, digest, ledgerValue)).toEqual(expected);
  const serializedDocument = JSON.parse(JSON.stringify(document)) as WorkflowDocument;
  const serializedLedger = JSON.parse(JSON.stringify(ledgerValue)) as WorkflowCompletionLedger;
  expect(replayWorkflowGraph(serializedDocument, digest, serializedLedger)).toEqual(expected);
  expect(document).toEqual(docBefore);
  expect(ledgerValue).toEqual(ledgerBefore);
}

describe('workflow ledger replay at documented capacity', () => {
  it('classifies legal completion prefixes of a 128-node fan-out, join and shared descendant', () => {
    const document = wideGraph();
    expect(document.nodes).toHaveLength(128);
    for (const count of [0, 1, 2, 63, 126, 127, 128])
      assertReplay(document, legalPrefix(document, count));
    const lateFailure = legalPrefix(document, 126, 'branch-124');
    assertReplay(document, lateFailure);
    expect(replayWorkflowGraph(document, digest, ledger(lateFailure)).prevented).toEqual([
      'finish',
      'join',
    ]);
  });

  it('classifies prefixes of a 128-node dependency chain against transitive ancestors', () => {
    const document = chainGraph();
    expect(document.nodes).toHaveLength(128);
    for (const count of [0, 1, 2, 64, 126, 127, 128])
      assertReplay(document, legalPrefix(document, count));
    const failed = legalPrefix(document, 65, 'step-064');
    assertReplay(document, failed);
    expect(replayWorkflowGraph(document, digest, ledger(failed)).prevented).toHaveLength(63);
  });

  it('accepts a full 128-record ledger and rejects an extra record or missing predecessor', () => {
    const document = chainGraph();
    const full = legalPrefix(document, 128);
    expect(full).toHaveLength(128);
    assertReplay(document, full);
    expect(() =>
      replayWorkflowGraph(
        document,
        digest,
        ledger([...full, { nodeId: 'extra', status: 'succeeded' }]),
      ),
    ).toThrow();
    expect(() => replayWorkflowGraph(document, digest, ledger(full.slice(1)))).toThrow();
  });

  it('is independent of definition, dependency and completion record order', () => {
    const document = wideGraph();
    const records = legalPrefix(document, 126, 'branch-124');
    const expected = oracle(document, records);
    const reordered = structuredClone(document);
    reordered.nodes.reverse();
    for (const current of reordered.nodes) current.dependsOn.reverse();
    expect(replayWorkflowGraph(reordered, digest, ledger([...records].reverse()))).toEqual(
      expected,
    );
  });
});

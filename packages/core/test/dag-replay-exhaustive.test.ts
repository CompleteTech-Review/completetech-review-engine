import { describe, expect, it } from 'vitest';
import {
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
  type WorkflowNode,
} from '../src/index.js';

const digest = 'a'.repeat(64);
const key = 'dag-replay-exhaustive';

function documentFromParents(parents: number[][]): WorkflowDocument {
  const nodes: WorkflowNode[] = parents.map((dependencies, index) => {
    const id = index === 0 ? 'start' : index === parents.length - 1 ? 'finish' : `node-${index}`;
    const dependsOn = dependencies.map((parent) =>
      parent === 0 ? 'start' : parent === parents.length - 1 ? 'finish' : `node-${parent}`,
    );
    if (index === 0)
      return { id, type: 'trigger', dependsOn: [], config: { event: 'pull_request' } };
    if (index === parents.length - 1) return { id, type: 'finish', dependsOn, config: {} };
    return { id, type: 'routing', dependsOn, config: { preset: 'standard' } };
  });
  return { schemaVersion: 1, key, version: 1, nodes };
}

function generatedDocuments(): WorkflowDocument[] {
  const documents: WorkflowDocument[] = [];
  for (let size = 2; size <= 5; size += 1) {
    const parents: number[][] = [[]];
    function addNode(index: number): void {
      if (index === size) {
        const reachesFinish = new Set<number>();
        const visit = (node: number) => {
          if (reachesFinish.has(node)) return;
          reachesFinish.add(node);
          for (const parent of parents[node]!) visit(parent);
        };
        visit(size - 1);
        if (reachesFinish.size === size) documents.push(documentFromParents(parents));
        return;
      }
      const masks = 1 << index;
      for (let mask = 1; mask < masks; mask += 1) {
        parents[index] = Array.from({ length: index }, (_, parent) => parent).filter(
          (parent) => (mask & (1 << parent)) !== 0,
        );
        addNode(index + 1);
      }
    }
    addNode(1);
  }
  return documents;
}

function legalHistories(document: WorkflowDocument): WorkflowCompletionLedger['records'][] {
  const histories: WorkflowCompletionLedger['records'][] = [];
  const records: WorkflowCompletionLedger['records'] = [];
  function visit(index: number): void {
    if (index === document.nodes.length) {
      histories.push(records.map((record) => ({ ...record })));
      return;
    }
    const node = document.nodes[index]!;
    visit(index + 1); // An absent record is always a legal partial history.
    if (
      !node.dependsOn.every((dependency) =>
        records.some((r) => r.nodeId === dependency && r.status === 'succeeded'),
      )
    ) {
      return;
    }
    for (const status of ['succeeded', 'failed'] as const) {
      records.push({ nodeId: node.id, status });
      visit(index + 1);
      records.pop();
    }
  }
  visit(0);
  return histories;
}

function oracle(document: WorkflowDocument, records: WorkflowCompletionLedger['records']) {
  const status = new Map(records.map((record) => [record.nodeId, record.status]));
  const ancestors = new Map<string, Set<string>>();
  for (const node of document.nodes) {
    const found = new Set<string>();
    const pending = [...node.dependsOn];
    while (pending.length) {
      const id = pending.pop()!;
      if (found.has(id)) continue;
      found.add(id);
      pending.push(...document.nodes.find((candidate) => candidate.id === id)!.dependsOn);
    }
    ancestors.set(node.id, found);
  }
  const result = {
    ready: [] as string[],
    completed: [] as string[],
    waiting: [] as string[],
    prevented: [] as string[],
  };
  for (const node of document.nodes) {
    if (status.has(node.id)) result.completed.push(node.id);
    else if ([...ancestors.get(node.id)!].some((id) => status.get(id) === 'failed'))
      result.prevented.push(node.id);
    else if (node.dependsOn.every((id) => status.get(id) === 'succeeded'))
      result.ready.push(node.id);
    else result.waiting.push(node.id);
  }
  for (const values of Object.values(result)) values.sort();
  return result;
}

const ledger = (records: WorkflowCompletionLedger['records']): WorkflowCompletionLedger => ({
  key,
  version: 1,
  contentDigest: digest,
  records,
});

describe('workflow graph replay independent oracle', () => {
  it('matches ancestor reachability for every legal history of generated small DAGs and input permutations', () => {
    for (const document of generatedDocuments()) {
      for (const records of legalHistories(document)) {
        const expected = oracle(document, records);
        const beforeDocument = structuredClone(document);
        const beforeRecords = structuredClone(records);
        const variants = [
          { nodes: document.nodes, records },
          { nodes: [...document.nodes].reverse(), records: [...records].reverse() },
          {
            nodes: [...document.nodes.slice(1), document.nodes[0]!],
            records: [...records.slice(1), ...records.slice(0, 1)],
          },
        ];
        for (const [variantIndex, variant] of variants.entries()) {
          const result = replayWorkflowGraph(
            { ...document, nodes: variant.nodes },
            digest,
            ledger(variant.records),
          );
          const counterexample = JSON.stringify({
            document,
            records: variant.records,
            variantIndex,
          });
          expect(result, counterexample).toEqual(expected);
          const classified = Object.values(result).flat();
          expect(classified, counterexample).toHaveLength(document.nodes.length);
          expect(new Set(classified).size, counterexample).toBe(document.nodes.length);
          expect([...classified].sort(), counterexample).toEqual(
            document.nodes.map((node) => node.id).sort(),
          );
        }
        expect(document).toEqual(beforeDocument);
        expect(records).toEqual(beforeRecords);
      }
    }
  });

  it('handles a descending chain at the 128-node document limit', () => {
    const nodes: WorkflowNode[] = Array.from({ length: 128 }, (_, index) => {
      const id = index === 0 ? 'start' : index === 127 ? 'finish' : `node-${index}`;
      const parent = index - 1;
      const dependsOn =
        index === 0 ? [] : [parent === 0 ? 'start' : parent === 127 ? 'finish' : `node-${parent}`];
      if (index === 0) return { id, type: 'trigger', dependsOn, config: { event: 'pull_request' } };
      if (index === 127) return { id, type: 'finish', dependsOn, config: {} };
      return { id, type: 'routing', dependsOn, config: { preset: 'standard' } };
    });
    const document: WorkflowDocument = {
      schemaVersion: 1,
      key,
      version: 1,
      nodes: [...nodes].reverse(),
    };
    const records = nodes
      .slice(0, 127)
      .map((node) => ({ nodeId: node.id, status: 'succeeded' as const }));
    const result = replayWorkflowGraph(document, digest, ledger([...records].reverse()));
    expect(result.ready).toEqual(['finish']);
    expect(result.completed).toHaveLength(127);
    expect(result.waiting).toEqual([]);
    expect(result.prevented).toEqual([]);
  });

  it('covers mixed failures in a diamond and rejects completions behind failed or absent prerequisites', () => {
    const document = documentFromParents([[], [0], [1], [1], [2, 3], [4]]);
    const records = [
      { nodeId: 'start', status: 'succeeded' as const },
      { nodeId: 'node-1', status: 'succeeded' as const },
      { nodeId: 'node-2', status: 'failed' as const },
      { nodeId: 'node-3', status: 'succeeded' as const },
    ];
    expect(replayWorkflowGraph(document, digest, ledger(records))).toEqual(
      oracle(document, records),
    );
    for (const invalid of [
      [...records, { nodeId: 'node-4', status: 'succeeded' as const }],
      [
        { nodeId: 'start', status: 'failed' as const },
        { nodeId: 'node-1', status: 'succeeded' as const },
      ],
      [{ nodeId: 'node-1', status: 'succeeded' as const }],
    ]) {
      expect(() => replayWorkflowGraph(document, digest, ledger(invalid))).toThrow();
    }
  });
});

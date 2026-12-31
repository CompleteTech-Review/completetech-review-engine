import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLockConditionPredicateRecheck,
  LOCK_CONDITION_PREDICATE_RECHECK_VERSION,
  type LockConditionPredicateGraph,
  type LockConditionPredicateRecheckDiagnostic as Diagnostic,
  type LockConditionPredicateRecheckInput,
} from '../src/lock-condition-predicate-recheck.js';

type CorpusCase = {
  id: string;
  category: 'scored' | 'inconclusive';
  input: LockConditionPredicateRecheckInput;
  expected: Diagnostic[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/condition-recheck-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function match(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const unmatched = [...expected];
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const truePositives = expected.length - unmatched.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: unmatched.length,
  };
}

function score({ truePositives, extras, misses }: ReturnType<typeof match>) {
  const actual = truePositives + extras;
  const expected = truePositives + misses;
  return {
    truePositives,
    extras,
    misses,
    precision: actual ? truePositives / actual : null,
    recall: expected ? truePositives / expected : null,
  };
}

function checkWitness(
  graph: LockConditionPredicateGraph,
  finding: Extract<Diagnostic, { code: 'predicate-not-rechecked-after-wait' }>,
) {
  const { operation, conditionId, stateId, predicateId, path } = finding;
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  expect(path.length).toBeGreaterThanOrEqual(2);
  expect(new Set(path).size).toBe(path.length);
  expect(nodes.get(path[0]!)).toMatchObject({
    kind: 'wait-return',
    operation,
    conditionId,
    stateId,
  });
  expect(nodes.get(path.at(-1)!)).toMatchObject({ kind: 'guarded-use', stateId, predicateId });
  for (let i = 1; i < path.length; i++) {
    expect(graph.edges).toContainEqual({ from: path[i - 1], to: path[i] });
    const node = nodes.get(path[i]!);
    expect(node).toBeDefined();
    expect(node).not.toMatchObject({ kind: 'predicate-check', stateId, predicateId });
  }
}

function reverseGraph(graph: LockConditionPredicateGraph): LockConditionPredicateGraph {
  return { ...graph, nodes: graph.nodes.toReversed(), edges: graph.edges.toReversed() };
}

describe('RaceWatch condition recheck corpus v1', () => {
  it('requires the five unique case IDs', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([
      'all-paths-rechecked',
      'incomplete-branch-inventory',
      'loop-through-second-wait',
      'one-branch-bypass',
      'wrong-state-check',
    ]);
  });

  it('matches each attribution and witness once within its case and separates unavailable evidence', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let unavailableCases = 0;
    let cleanCases = 0;
    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const report = compareLockConditionPredicateRecheck(item.input);
      expect(item.input, item.id).toEqual(snapshot);
      expect(report.validatorVersion, item.id).toBe(LOCK_CONDITION_PREDICATE_RECHECK_VERSION);
      expect(report.evidenceLevel, item.id).toBe('model_inferred');

      const { before, after } = item.input;
      expect(
        compareLockConditionPredicateRecheck({
          before: reverseGraph(before),
          after: reverseGraph(after),
        }),
        item.id,
      ).toEqual(report);

      if (item.category === 'inconclusive') {
        expect(before.complete && after.complete, item.id).toBe(false);
        expect(report.status, item.id).toBe('inconclusive');
        expect(report.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(report.diagnostics, item.id).toEqual(item.expected);
        unavailableCases++;
        continue;
      }

      expect(item.category, item.id).toBe('scored');
      expect(before.complete && after.complete, item.id).toBe(true);
      expect(report.status, item.id).toBe('complete');
      for (const diagnostic of report.diagnostics) {
        expect(diagnostic.evidenceLevel, item.id).toBe('model_inferred');
        if (diagnostic.code === 'inconclusive')
          throw new Error(`Unexpected inconclusive result in ${item.id}`);
        checkWitness(after, diagnostic);
      }
      const counts = match(item.expected, report.diagnostics);
      expect(counts, item.id).toMatchObject({ extras: 0, misses: 0 });
      if (item.expected.length === 0) cleanCases++;
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }
    expect(unavailableCases).toBe(1);
    expect(cleanCases).toBe(1);
    expect(score(totals)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong attribution as a miss and an extra even with the original path', () => {
    const item = corpus.cases.find(({ id }) => id === 'one-branch-bypass')!;
    const { diagnostics } = compareLockConditionPredicateRecheck(item.input);
    const label = item.expected[0]!;
    if (label.code === 'inconclusive') throw new Error(`Missing defect label in ${item.id}`);
    for (const changed of [
      { ...label, operation: 'transfer' },
      { ...label, conditionId: 'space-ready' },
      { ...label, stateId: 'outbox' },
      { ...label, predicateId: 'has-space' },
    ]) {
      expect(score(match([changed], diagnostics))).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('cannot use a duplicate finding to cover both waits in the loop', () => {
    const item = corpus.cases.find(({ id }) => id === 'loop-through-second-wait')!;
    const [first] = compareLockConditionPredicateRecheck(item.input).diagnostics;
    expect(score(match(item.expected, [first!, first!]))).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

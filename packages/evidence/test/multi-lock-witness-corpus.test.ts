import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findLockCycleWitnesses, type LockCycleWitness } from '../src/lock-cycle-witnesses.js';
import type { LockOrderObservation } from '../src/lock-order-inversions.js';

interface CorpusCase {
  id: string;
  observations: LockOrderObservation[];
  expectedComponents: string[][];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/multi-lock-witness-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function isObservedCycle(
  { componentLocks, cycleLocks, edges }: LockCycleWitness,
  observations: readonly LockOrderObservation[],
): boolean {
  return (
    cycleLocks.length >= 3 &&
    new Set(cycleLocks).size === cycleLocks.length &&
    cycleLocks.every((lock) => componentLocks.includes(lock)) &&
    new Set(edges.map((edge) => edge.actor)).size >= 2 &&
    edges.length === cycleLocks.length &&
    edges.every(
      (edge, i) =>
        edge.heldLock === cycleLocks[i] &&
        edge.nextLock === cycleLocks[(i + 1) % cycleLocks.length] &&
        observations.some(
          (item) =>
            item.heldLock === edge.heldLock &&
            item.nextLock === edge.nextLock &&
            item.actor === edge.actor &&
            item.location.path === edge.location.path &&
            item.location.line === edge.location.line,
        ),
    )
  );
}

function componentKey(id: string, locks: readonly string[]) {
  return JSON.stringify([id, locks.toSorted()]);
}

function score(expected: string[], actual: string[]) {
  const remaining = new Set(expected);
  expect(remaining.size).toBe(expected.length);
  let truePositives = 0;
  for (const key of actual) {
    if (remaining.delete(key)) truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.size,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('RaceWatch multi-lock witness corpus v1', () => {
  it('scores each independently labeled component once and verifies its directed witness', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'disjoint-cycles',
      'alternative-routes',
      'repeated-edges',
      'single-actor',
      'acyclic-fork',
      'isolated-inversion',
      'repaired-order',
    ]);

    const expected = corpus.cases.flatMap(({ id, expectedComponents }) =>
      expectedComponents.map((locks) => componentKey(id, locks)),
    );
    const actual: string[] = [];
    for (const { id, observations } of corpus.cases) {
      const result = findLockCycleWitnesses({ complete: true, observations });
      expect(result, id).toMatchObject({
        complete: true,
        truncated: false,
        evidenceLevel: 'model_inferred',
      });
      expect(
        findLockCycleWitnesses({ complete: true, observations: observations.toReversed() }),
        id,
      ).toEqual(result);
      for (const finding of result.findings) {
        expect(finding.evidenceLevel, id).toBe('model_inferred');
        expect(isObservedCycle(finding, observations), id).toBe(true);
        actual.push(componentKey(id, finding.componentLocks));
      }
    }
    const metrics = score(expected, actual);
    console.info('RaceWatch multi-lock component scores', metrics);
    expect(actual.toSorted()).toEqual(expected.toSorted());
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a second report for one component as spurious even when another is missing', () => {
    const { id, expectedComponents } = corpus.cases.find((item) => item.id === 'disjoint-cycles')!;
    const labels = expectedComponents.map((locks) => componentKey(id, locks));
    expect(score(labels, [labels[0]!, labels[0]!])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('rejects a fabricated closing shortcut and substitutions at an observed acquisition', () => {
    const { observations } = corpus.cases.find((item) => item.id === 'alternative-routes')!;
    const witness = findLockCycleWitnesses({ complete: true, observations }).findings[0]!;
    expect(isObservedCycle(witness, observations)).toBe(true);
    expect(witness.componentLocks).toHaveLength(5);
    expect(witness.cycleLocks).toHaveLength(4);

    const outOfOrder = { ...witness, edges: witness.edges.toReversed() };
    expect(isObservedCycle(outOfOrder, observations)).toBe(false);

    // Bypass the last lock, keeping a structurally closed three-lock path.
    const cycleLocks = witness.cycleLocks.slice(0, -1);
    const shortcut = { ...witness.edges.at(-2)!, nextLock: cycleLocks[0]! };
    const edges = [...witness.edges.slice(0, -2), shortcut];
    expect(isObservedCycle({ ...witness, cycleLocks, edges }, observations)).toBe(false);

    const closing = witness.edges.at(-1)!;
    for (const changed of [
      { ...closing, actor: witness.edges[0]!.actor },
      { ...closing, location: { ...closing.location, line: closing.location.line + 1 } },
      { ...closing, location: { ...closing.location, path: 'src/other.ts' } },
    ]) {
      const altered = { ...witness, edges: [...witness.edges.slice(0, -1), changed] };
      expect(isObservedCycle(altered, observations)).toBe(false);
    }
  });
});

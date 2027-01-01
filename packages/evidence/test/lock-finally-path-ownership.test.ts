import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeLockFinallyPathOwnership } from '../src/lock-finally-path-ownership.js';

const loc = (line: number) => ({ path: 'src/worker.ts', line });
const node = (
  id: string,
  line: number,
  operation: 'none' | 'acquire' | 'release' = 'none',
  lock?: string,
) => ({
  id,
  operation,
  ...(lock === undefined ? {} : { lock }),
  location: loc(line),
});
const edge = (
  from: string,
  to: string,
  kind: 'normal' | 'success' | 'failure' | 'exception' | 'return' = 'normal',
) => ({ from, to, kind });

describe('lock finally path ownership', () => {
  it('reports a shortest deterministic failed-acquisition release witness', () => {
    const result = analyzeLockFinallyPathOwnership({
      lock: 'lock:cache',
      entry: 'acquire',
      complete: true,
      nodes: [node('acquire', 10, 'acquire'), node('cleanup', 20, 'release')],
      edges: [edge('acquire', 'cleanup', 'failure'), edge('acquire', 'cleanup', 'success')],
    });
    expect(result.findings).toEqual([
      {
        lock: 'lock:cache',
        release: { path: 'src/worker.ts', line: 20 },
        acquisition: { path: 'src/worker.ts', line: 10 },
        witness: ['acquire:failure'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report cleanup guarded by acquisition, and follows early return edges', () => {
    const guarded = analyzeLockFinallyPathOwnership({
      lock: 'x',
      entry: 'a',
      complete: true,
      nodes: [node('a', 1, 'acquire'), node('release', 3, 'release')],
      edges: [edge('a', 'release', 'success')],
    });
    expect(guarded.findings).toEqual([]);
    const returned = analyzeLockFinallyPathOwnership({
      lock: 'x',
      entry: 'a',
      complete: true,
      nodes: [node('a', 1, 'acquire'), node('early-return', 2), node('cleanup', 3, 'release')],
      edges: [edge('a', 'early-return', 'failure'), edge('early-return', 'cleanup', 'return')],
    });
    expect(returned.findings[0]?.witness).toEqual(['a:failure', 'early-return:return']);
  });

  it('handles retry success, unrelated locks, and joins with different ownership', () => {
    const result = analyzeLockFinallyPathOwnership({
      lock: 'x',
      entry: 'a1',
      complete: true,
      nodes: [
        node('a1', 1, 'acquire'),
        node('a2', 2, 'acquire'),
        node('other', 3, 'acquire', 'unrelated-lock'),
        node('join', 4),
        node('cleanup', 5, 'release'),
      ],
      edges: [
        edge('a1', 'a2', 'failure'),
        edge('a1', 'other', 'success'),
        edge('other', 'a2'),
        edge('a2', 'join', 'success'),
        edge('a2', 'join', 'failure'),
        edge('join', 'cleanup'),
      ],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.witness).toEqual(['a1:failure', 'a2:failure', 'join:normal']);
  });

  it('marks incomplete control flow and bounds traversal; rejects reentrancy assumptions', () => {
    const incomplete = analyzeLockFinallyPathOwnership({
      lock: 'x',
      entry: 'a',
      complete: false,
      nodes: [node('a', 1, 'acquire'), node('r', 2, 'release')],
      edges: [edge('a', 'r', 'failure')],
    });
    expect(incomplete.complete).toBe(false);
    expect(incomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(() =>
      analyzeLockFinallyPathOwnership({
        lock: 'x',
        entry: 'a',
        complete: true,
        reentrant: true,
        nodes: [node('a', 1)],
        edges: [],
      }),
    ).toThrow();
    expect(() =>
      analyzeLockFinallyPathOwnership({
        lock: 'x',
        entry: 'a',
        complete: true,
        nodes: [node('a', 1)],
        edges: [edge('a', 'missing')],
      }),
    ).toThrow();
  });

  it('replays the local clean and defect corpus with exact-witness scores', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/lock-finally-path-ownership-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as Array<{
      id: string;
      graph: Parameters<typeof analyzeLockFinallyPathOwnership>[0];
      labels: Array<{ release: { path: string; line: number }; witness: string[] }>;
    }>;
    const expectedIds = [
      'failed-acquisition-defect',
      'guarded-clean',
      'retry-clean',
      'join-defect',
      'incomplete-unknown',
    ];
    expect(corpus.map((item) => item.id)).toEqual(expectedIds);
    const expected = corpus
      .filter((item) => item.graph.complete)
      .flatMap((item) => item.labels.map((label) => JSON.stringify(label)));
    const actual: string[] = [];
    const unknown: string[] = [];
    for (const item of corpus) {
      const findings = analyzeLockFinallyPathOwnership(item.graph).findings;
      if (!item.graph.complete) unknown.push(item.id);
      else
        for (const finding of findings)
          actual.push(JSON.stringify({ release: finding.release, witness: finding.witness }));
    }
    const remaining = [...expected];
    let tp = 0;
    let fp = 0;
    for (const label of actual) {
      const index = remaining.indexOf(label);
      if (index < 0) fp++;
      else {
        tp++;
        remaining.splice(index, 1);
      }
    }
    const metrics = {
      truePositives: tp,
      falsePositives: fp,
      misses: remaining.length,
      precision: tp + fp ? tp / (tp + fp) : 1,
      recall: tp + remaining.length ? tp / (tp + remaining.length) : 1,
    };
    console.info(
      'Lock finally ownership corpus local scores:',
      JSON.stringify({ ...metrics, unknown }),
    );
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual(['incomplete-unknown']);
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryPayloadBatches,
  type LoopQueryPayloadBatchDiagnostic,
  type LoopQueryPayloadBatchSnapshot,
} from '../src/loop-query-payload-batches.js';

type CorpusCase = {
  pullRequest: string;
  description: string;
  before: LoopQueryPayloadBatchSnapshot;
  after: LoopQueryPayloadBatchSnapshot;
  itemSizesBytes: number[] | null;
  expected: LoopQueryPayloadBatchDiagnostic[];
};
type Corpus = { version: number; id: string; cases: CorpusCase[] };
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/payload-packing-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const labelKey = (pullRequest: string, diagnostic: LoopQueryPayloadBatchDiagnostic) =>
  JSON.stringify([pullRequest, diagnostic]);
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('payload packing synthetic corpus v1', () => {
  it('replays literal per-PR diagnostics and scores exact function/site attribution', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.id).toBe('payload-packing-v1');
    expect(corpus.cases.map((item) => item.pullRequest).sort()).toEqual([
      'pr-equal-bytes-order-a',
      'pr-equal-bytes-order-b',
      'pr-exact-fit',
      'pr-item-cap',
      'pr-known-zero-regression',
      'pr-one-byte-overflow',
      'pr-overhead-boundary',
      'pr-unknown-sizes',
    ]);

    const expected: string[] = [];
    const actual: string[] = [];
    const statusByPr = new Map<string, string>();
    for (const item of corpus.cases) {
      const result = compareLoopQueryPayloadBatches({
        before: item.before,
        after: item.after,
        itemSizesBytes: item.itemSizesBytes,
      });
      statusByPr.set(item.pullRequest, result.status);
      expect(result.diagnostics, item.pullRequest).toEqual(item.expected);
      expected.push(...item.expected.map((diagnostic) => labelKey(item.pullRequest, diagnostic)));
      actual.push(
        ...result.diagnostics.map((diagnostic) => labelKey(item.pullRequest, diagnostic)),
      );
    }

    const result = score(expected, actual);
    console.info('Payload packing exact attribution scores', result);
    expect(result).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(statusByPr.get('pr-known-zero-regression')).toBe('complete');
    expect(statusByPr.get('pr-unknown-sizes')).toBe('inconclusive');

    const movedResult = [...actual];
    const movedIndex = movedResult.findIndex((label) =>
      label.startsWith('["pr-overhead-boundary"'),
    );
    expect(movedIndex).toBeGreaterThanOrEqual(0);
    const original = JSON.parse(movedResult[movedIndex]!) as [
      string,
      LoopQueryPayloadBatchDiagnostic,
    ];
    movedResult[movedIndex] = labelKey('pr-item-cap', original[1]);
    expect(score(expected, movedResult)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});

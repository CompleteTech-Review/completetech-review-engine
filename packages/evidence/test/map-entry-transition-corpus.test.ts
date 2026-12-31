import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufMapEntryConversion,
  type ProtobufMapEntryConversionDiagnostic,
  type ProtobufMapEntryConversionInventory,
  type ProtobufMapEntryConversionNotice,
} from '../src/protobuf-map-entry-conversion.js';

type Pair = { id: string; before: string; after: string };
type Label = ProtobufMapEntryConversionDiagnostic;
type Corpus = {
  version: number;
  revisions: Record<string, ProtobufMapEntryConversionInventory>;
  cases: (Pair & { expected: Label[] })[];
  unsupported: (Pair & {
    reason: string;
    status: 'compared' | 'inconclusive';
    notices: ProtobufMapEntryConversionNotice[];
  })[];
};

const path = new URL(
  '../../../fixtures/evaluation/map-entry-transition-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function replay({ before, after }: Pair) {
  return diffProtobufMapEntryConversion({
    before: corpus.revisions[before]!,
    after: corpus.revisions[after]!,
  });
}

function scoredCase(item: Corpus['cases'][number]) {
  const result = replay(item);
  expect(result.status, item.id).toBe('compared');
  return { expected: item.expected, actual: result.diagnostics };
}

// Consume each label once, within its own revision pair.
function score(cases: ReturnType<typeof scoredCase>[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const { expected, actual } of cases) {
    const remaining = [...expected];
    for (const diagnostic of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
      if (index === -1) {
        falsePositives++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    falseNegatives += remaining.length;
  }
  const observed = truePositives + falsePositives;
  const labeled = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: observed ? truePositives / observed : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('protobuf map entry transition corpus v1', () => {
  it('tracks both enclosing fields through the change and its reversal', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length])).toEqual([
      ['opposite-transitions', 2],
      ['reverse-transitions', 2],
      ['ordinary-entry-preserved', 0],
    ]);
    const cases = corpus.cases.map(scoredCase);
    expect(cases[2]!.actual).toEqual([]);
    expect(score(cases)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('checks unsupported entries and incomplete imports outside the score', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual([
      'ambiguous-value',
      'repeated-key',
      'missing-import',
    ]);
    for (const item of corpus.unsupported) {
      const result = replay(item);
      expect(item.reason, item.id).toBeTruthy();
      expect(result.status, item.id).toBe(item.status);
      expect(result.diagnostics, item.id).toEqual(item.notices);
    }
  });

  it.each(['fullName', 'direction'] as const)('penalizes one wrong expected %s', (field) => {
    const { expected, actual } = scoredCase(corpus.cases[0]!);
    const [first, second] = expected;
    const changed = [{ ...first!, [field]: second![field] }, second!];
    expect(score([{ expected: changed, actual }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot reuse a match for a duplicate observation', () => {
    const { expected, actual } = scoredCase(corpus.cases[0]!);
    expect(score([{ expected, actual: [actual[0]!, actual[0]!] }])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});

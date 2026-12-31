import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareOpenApiParameterDeepObjectFields } from '../src/openapi-parameter-deep-object-fields.js';

type Result = ReturnType<typeof compareOpenApiParameterDeepObjectFields>;
type Diagnostic = Result['diagnostics'][number];
type Pair = {
  id: string;
  before: unknown;
  after: unknown;
  status: Result['status'];
  expected: Diagnostic[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/deep-object-member-contract-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Pair[] };

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function replaySeed(id: string) {
  const pair = corpus.cases.find((item) => item.id === id)!;
  const actual = compareOpenApiParameterDeepObjectFields(pair.before, pair.after);
  const labels = pair.expected.map((label) => {
    if (label.code === 'inconclusive') throw new Error('Expected a member label');
    return label;
  });
  return { diagnostics: actual.diagnostics, labels };
}

describe('APIShield deepObject member contract corpus v1', () => {
  it('scores complete pairs one to one and checks inconclusive pairs separately', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'ambiguous-before',
      'clean-masked-change',
      'clean-optional-addition',
      'inherited-swap-with-override',
      'opposite-method-swaps',
      'opposite-parameter-swaps',
      'referenced-after',
    ]);

    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let clean = 0;
    let regressions = 0;
    let inconclusive = 0;
    for (const pair of corpus.cases) {
      const result = compareOpenApiParameterDeepObjectFields(pair.before, pair.after);
      expect(result.validatorVersion, pair.id).toBe('1.0.0');
      expect(result.status, pair.id).toBe(pair.status);
      expect.soft(result.diagnostics, pair.id).toStrictEqual(pair.expected);
      if (pair.status === 'inconclusive') {
        expect(result.diagnostics, pair.id).toStrictEqual([{ code: 'inconclusive' }]);
        inconclusive++;
        continue;
      }

      if (pair.expected.length === 0) clean++;
      else regressions++;
      const measured = score(result.diagnostics, pair.expected);
      truePositives += measured.truePositives;
      extras += measured.extras;
      misses += measured.misses;
    }

    const metrics = {
      regressions,
      clean,
      inconclusive,
      truePositives,
      extras,
      misses,
      precision: truePositives / (truePositives + extras),
      recall: truePositives / (truePositives + misses),
    };
    console.info('Local deepObject member scores', metrics);
    expect(metrics).toEqual({
      regressions: 3,
      clean: 2,
      inconclusive: 2,
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts the formerly required sibling as one miss and one extra', () => {
    const { diagnostics, labels } = replaySeed('inherited-swap-with-override');
    const wrong = labels.map((label) =>
      label.method === 'get' ? { ...label, field: 'priority' } : label,
    );
    expect(score(diagnostics, wrong)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });

  it.each(['opposite-method-swaps', 'opposite-parameter-swaps'])(
    'rejects swapped fields with identical totals in %s',
    (id) => {
      const { diagnostics, labels } = replaySeed(id);
      const swapped = [
        { ...labels[0]!, field: labels[1]!.field },
        { ...labels[1]!, field: labels[0]!.field },
      ];
      expect(swapped).toHaveLength(diagnostics.length);
      expect(score(diagnostics, swapped)).toEqual({ truePositives: 0, extras: 2, misses: 2 });
      expect(score([diagnostics[0]!, diagnostics[0]!], labels)).toEqual({
        truePositives: 1,
        extras: 1,
        misses: 1,
      });
    },
  );
});

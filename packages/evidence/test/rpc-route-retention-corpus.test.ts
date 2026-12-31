import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufRpcHttpBindingLoss,
  type ProtobufRpcHttpBindingLossResult,
  type ProtobufRpcHttpInventory,
} from '../src/protobuf-rpc-http-binding-loss.js';

interface CorpusCase {
  id: string;
  before: ProtobufRpcHttpInventory;
  after: ProtobufRpcHttpInventory;
  expected: Pick<ProtobufRpcHttpBindingLossResult, 'status' | 'diagnostics'>;
}

const fixture = new URL(
  '../../../fixtures/evaluation/rpc-route-retention-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  validatorVersion: string;
  cases: CorpusCase[];
};

const regressions = ['shared-routes-across-services', 'swap-with-two-losses'];
const controls = ['swap-and-reorder', 'additional-route', 'changed-signatures'];
const uncertain = ['partial-with-visible-change', 'incomplete-service', 'unknown-annotations'];

function replay({ before, after }: CorpusCase) {
  return diffProtobufRpcHttpBindingLoss({ before, after });
}

function score(cases: readonly CorpusCase[]) {
  let truePositives = 0;
  let reported = 0;
  let labeled = 0;
  for (const example of cases) {
    if (example.expected.status === 'inconclusive') continue;
    const remaining = [...example.expected.diagnostics];
    const { diagnostics } = replay(example);
    labeled += remaining.length;
    reported += diagnostics.length;
    for (const observation of diagnostics) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
      if (index === -1) continue;
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  return {
    truePositives,
    extras: reported - truePositives,
    misses: labeled - truePositives,
    precision: reported ? truePositives / reported : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('ReleaseGuard RPC route retention corpus v1', () => {
  it('keeps the regression, clean and inconclusive cases distinct', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [...regressions, ...controls, ...uncertain].sort(),
    );
    for (const { id, expected } of corpus.cases) {
      expect(expected.status, id).toBe(uncertain.includes(id) ? 'inconclusive' : 'compared');
      if (controls.includes(id)) expect(expected.diagnostics, id).toEqual([]);
      if (regressions.includes(id)) {
        expect(expected.diagnostics.map(({ code }) => code).sort(), id).toEqual([
          'changed-body-selector',
          'removed-binding',
        ]);
      }
    }
  });

  it.each(corpus.cases)('matches all evidence for $id', (example) => {
    expect(replay(example)).toStrictEqual({
      validatorVersion: corpus.validatorVersion,
      ...example.expected,
    });
  });

  it('keeps the observed selector change when only annotation completeness changes', () => {
    const complete = corpus.cases.find(({ id }) => id === 'swap-with-two-losses')!;
    const partial = corpus.cases.find(({ id }) => id === 'partial-with-visible-change')!;
    expect(partial.before).toStrictEqual(complete.before);
    expect(partial.after).toStrictEqual({ ...complete.after, status: 'incomplete' });
    const change = complete.expected.diagnostics.find(
      ({ code }) => code === 'changed-body-selector',
    );
    expect(partial.expected.diagnostics).toStrictEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
      change,
    ]);
  });

  it('scores complete cases one to one, including any extras on clean controls', () => {
    expect(score(corpus.cases)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a removal assigned to the other Books service as a miss and an extra', () => {
    const example = corpus.cases.find(({ id }) => id === 'shared-routes-across-services')!;
    const diagnostics = example.expected.diagnostics.map((label) =>
      label.code === 'removed-binding' ? { ...label, fullName: 'west.v1.Books' } : label,
    );
    expect(score([{ ...example, expected: { ...example.expected, diagnostics } }])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

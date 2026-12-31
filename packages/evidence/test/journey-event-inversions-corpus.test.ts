import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyEventOrderDrift,
  type JourneyEventOrderDriftDiagnostic,
  type JourneyEventOrderDriftInput,
  type JourneyEventOrderInventory,
  type JourneyOrderedEmission,
} from '../src/journey-event-order-drift.js';

type Witness = Extract<JourneyEventOrderDriftDiagnostic, { code: 'order-changed' }>;
type Unsupported = Extract<JourneyEventOrderDriftDiagnostic, { code: 'inconclusive' }>;
type Case = JourneyEventOrderDriftInput & {
  id: string;
  label: 'positive' | 'clean';
  expected: Witness[];
};
type Observation = { caseId: string; witness: Witness };

const corpusPath = new URL(
  '../../../fixtures/evaluation/journey-event-inversions-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: Case[];
  unsupported: (JourneyEventOrderDriftInput & { id: string; expected: Unsupported[] })[];
};

function branch(
  inventory: JourneyEventOrderInventory,
  key: Pick<Witness, 'flowId' | 'stateId' | 'actionId'>,
) {
  const matches = inventory.transitions.filter(
    ({ flowId, stateId, actionId }) =>
      flowId === key.flowId && stateId === key.stateId && actionId === key.actionId,
  );
  expect(matches).toHaveLength(1);
  return matches[0]!.emissions;
}

function checkWitness(input: JourneyEventOrderDriftInput, witness: Witness) {
  expect(witness.after).toEqual({ first: witness.before.second, second: witness.before.first });
  for (const side of ['before', 'after'] as const) {
    const emissions = branch(input[side], witness);
    function position(identity: Witness['before']['first']) {
      const matches = emissions.filter(
        ({ event, path, line }) =>
          event === identity.event && path === identity.path && line === identity.line,
      );
      expect(matches).toHaveLength(1);
      return matches[0]!.sequence;
    }
    expect(position(witness[side].first)).toBeLessThan(position(witness[side].second));
  }
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay() {
  const actual: Observation[] = [];
  const expected: Observation[] = [];
  for (const item of corpus.cases) {
    const result = compareJourneyEventOrderDrift({ before: item.before, after: item.after });
    expect(result.status, item.id).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    if (item.label === 'clean') expect(result.diagnostics, item.id).toEqual([]);
    for (const witness of result.diagnostics) {
      if (witness.code !== 'order-changed')
        throw new Error(`Unexpected inconclusive case: ${item.id}`);
      checkWitness(item, witness);
      actual.push({ caseId: item.id, witness });
    }
    for (const witness of item.expected) expected.push({ caseId: item.id, witness });
  }
  return { actual, expected };
}

describe('JourneyWise event inversions corpus v1', () => {
  it('swaps only the last two booking card events and retains every call site on each branch', () => {
    const { before, after } = corpus.cases.find(({ id }) => id === 'card-only-swap')!;
    const orderedSites = (emissions: readonly JourneyOrderedEmission[]) =>
      emissions
        .toSorted((a, b) => a.sequence - b.sequence)
        .map(({ event, path, line }) => ({ event, path, line }));
    const card = { flowId: 'booking', stateId: 'confirm', actionId: 'card' };
    const controls = [
      { ...card, actionId: 'voucher' },
      { ...card, flowId: 'renewal' },
    ];
    expect(before.transitions).toHaveLength(3);
    expect(after.transitions).toHaveLength(3);
    const original = orderedSites(branch(before, card));
    expect(original).toHaveLength(3);
    expect(orderedSites(branch(after, card))).toEqual([original[0], original[2], original[1]]);
    for (const control of controls) {
      expect(orderedSites(branch(before, control))).toEqual(original);
      expect(orderedSites(branch(after, control))).toEqual(original);
    }
  });

  it('matches the exact branch and both ordered pairs for each positive and keeps controls clean', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, label, expected }) => [id, label, expected.length])).toEqual([
      ['card-only-swap', 'positive', 1],
      ['repeat-swap', 'positive', 1],
      ['pure-insertion', 'clean', 0],
      ['relocated-lines', 'clean', 0],
    ]);
    const { actual, expected } = replay();
    expect(score(actual, expected)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a witness assigned to the wrong branch as one extra and one miss', () => {
    const { actual, expected } = replay();
    const changed = expected.map(({ caseId, witness }) => ({
      caseId,
      witness: caseId === 'card-only-swap' ? { ...witness, actionId: 'voucher' } : witness,
    }));
    expect(score(actual, changed)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('consumes each match only once even when a witness repeats', () => {
    const { actual, expected } = replay();
    expect(score([...actual, actual[0]!], expected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    expect(score(actual, [...expected, expected[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });

  it.each(corpus.unsupported)(
    'keeps $id inconclusive and outside the score',
    ({ before, after, expected }) => {
      const result = compareJourneyEventOrderDrift({ before, after });
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual(expected);
    },
  );
});

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLogFieldTypeVariantLoss,
  type LogFieldTypeVariantInventory,
  type LogFieldTypeVariantLossDiagnostic,
  type LogFieldTypeVariantLossInput,
  type LogFieldTypeVariantLossResult,
} from '../src/log-field-type-variant-loss.js';

interface CorpusCase {
  id: string;
  input: LogFieldTypeVariantLossInput;
  expected: LogFieldTypeVariantLossResult;
}

const path = new URL(
  '../../../fixtures/evaluation/log-variant-type-retention-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };

function acceptedTypes({ contract }: LogFieldTypeVariantInventory) {
  const unions = new Map<string, Set<string>>();
  for (const event of contract.events) {
    for (const variant of event.variants) {
      for (const field of variant.fields) {
        const key = JSON.stringify([event.name, field.name]);
        const types = unions.get(key) ?? new Set<string>();
        for (const type of field.types) types.add(type);
        if (!field.required) types.add('missing');
        unions.set(key, types);
      }
    }
  }
  return unions;
}

function match(
  expected: readonly LogFieldTypeVariantLossDiagnostic[],
  actual: readonly LogFieldTypeVariantLossDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function rates({ truePositives, extras, misses }: ReturnType<typeof match>) {
  return {
    precision: truePositives / (truePositives + extras),
    recall: truePositives / (truePositives + misses),
  };
}

describe('SignalWatch log variant type retention corpus v1', () => {
  it('checks revision attribution and scores individual witnesses within each complete case', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'coordinated-swap',
      'incomplete-producer',
      'multiple-field-losses',
      'retained-producer-swap',
      'unsupported-before',
    ]);

    const totals = { truePositives: 0, extras: 0, misses: 0 };
    const byCode = { 'lost-accepted-type': 0, 'producer-stopped-type': 0 };
    let clean = 0;
    let inconclusive = 0;
    for (const { id, input, expected } of corpus.cases) {
      expect(acceptedTypes(input.after.consumer), id).toEqual(acceptedTypes(input.before.consumer));
      const { diagnostics, ...metadata } = compareLogFieldTypeVariantLoss(input);
      const { diagnostics: labels, ...expectedMetadata } = expected;
      expect(metadata, id).toEqual(expectedMetadata);

      if (metadata.status === 'inconclusive') {
        expect(id).toBe('incomplete-producer');
        expect(labels).toEqual([{ code: 'inconclusive' }]);
        expect(diagnostics).toEqual(labels);
        inconclusive++;
        continue;
      }

      const counts = match(labels, diagnostics);
      expect(counts.extras, id).toBe(0);
      expect(counts.misses, id).toBe(0);
      for (const { code } of diagnostics) {
        if (code === 'inconclusive') throw new Error(`${id} returned inconclusive evidence`);
        byCode[code]++;
      }
      if (!labels.length) {
        expect(id).toBe('unsupported-before');
        clean++;
      }
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    expect({ clean, inconclusive }).toEqual({ clean: 1, inconclusive: 1 });
    expect(byCode).toEqual({ 'lost-accepted-type': 5, 'producer-stopped-type': 2 });
    expect(totals).toEqual({ truePositives: 7, extras: 0, misses: 0 });
    expect(rates(totals)).toEqual({ precision: 1, recall: 1 });
  });

  it('counts a mislabelled witness type as both an extra and a miss', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'retained-producer-swap')!;
    const actual = compareLogFieldTypeVariantLoss(input).diagnostics;
    const changed = expected.diagnostics.map((label) =>
      label.code === 'lost-accepted-type' && label.discriminatorValue === 'card'
        ? { ...label, witnessType: 'boolean' as const }
        : label,
    );
    const counts = match(changed, actual);
    expect(counts).toEqual({ truePositives: 1, extras: 1, misses: 1 });
    expect(rates(counts)).toEqual({ precision: 0.5, recall: 0.5 });
  });

  it('does not reuse a label or an observation for duplicates', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'coordinated-swap')!;
    const actual = compareLogFieldTypeVariantLoss(input).diagnostics;
    const extra = match(expected.diagnostics, [...actual, actual[0]!]);
    const missing = match([...expected.diagnostics, expected.diagnostics[0]!], actual);
    expect(extra).toEqual({ truePositives: 2, extras: 1, misses: 0 });
    expect(missing).toEqual({ truePositives: 2, extras: 0, misses: 1 });
    expect(rates(extra)).toEqual({ precision: 2 / 3, recall: 1 });
    expect(rates(missing)).toEqual({ precision: 1, recall: 2 / 3 });
  });
});

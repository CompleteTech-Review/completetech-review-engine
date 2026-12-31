import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { diffProtobufEnums, type ProtobufEnumInventory } from '../src/protobuf-enum-delta.js';

type Observation =
  | {
      kind: 'changed-number';
      fullName: string;
      symbol: string;
      beforeNumber: number;
      afterNumber: number;
    }
  | {
      kind: 'reused-number';
      fullName: string;
      beforeSymbol: string;
      afterSymbol: string;
      number: number;
    }
  | { kind: 'removed'; fullName: string; symbol: string; number: number }
  | { kind: 'addition'; fullName: string; symbol: string; number: number };
type CorpusCase = {
  id: string;
  description: string;
  before: ProtobufEnumInventory;
  after: ProtobufEnumInventory;
  labels: { observations: Observation[]; unavailable: boolean };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/enum-alias-number-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function observe(example: CorpusCase): { observations: Observation[]; incomplete: boolean } {
  const result = diffProtobufEnums({ before: example.before, after: example.after });
  const observations: Observation[] = result.diagnostics.flatMap((diagnostic): Observation[] => {
    if (diagnostic.code === 'changed-enum-value-number') {
      return [
        {
          kind: 'changed-number',
          fullName: diagnostic.fullName,
          symbol: diagnostic.valueName,
          beforeNumber: diagnostic.beforeNumber,
          afterNumber: diagnostic.afterNumber,
        },
      ];
    }
    if (diagnostic.code === 'removed-enum-value') {
      return [
        {
          kind: 'removed',
          fullName: diagnostic.fullName,
          symbol: diagnostic.valueName,
          number: diagnostic.number,
        },
      ];
    }
    if (diagnostic.code === 'reused-enum-number') {
      return [
        {
          kind: 'reused-number',
          fullName: diagnostic.fullName,
          beforeSymbol: diagnostic.beforeValueName,
          afterSymbol: diagnostic.afterValueName,
          number: diagnostic.number,
        },
      ];
    }
    return [];
  });
  observations.push(
    ...result.additions.map((addition) => ({
      kind: 'addition' as const,
      fullName: addition.fullName,
      symbol: addition.valueName,
      number: addition.number,
    })),
  );
  return {
    observations,
    incomplete: result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'inventory-incomplete' || diagnostic.code === 'incomplete-enum',
    ),
  };
}

function oneToOneMatch(expected: readonly Observation[], actual: readonly Observation[]): boolean {
  if (expected.length !== actual.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = JSON.stringify(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of actual) {
    const key = JSON.stringify(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'symbol-swap-preserves-number-set',
  'alias-changes-with-peer-retained',
  'qualified-nested-enums-negative-change',
  'reordered-values-control',
  'alias-addition-control',
  'restored-values-control',
  'incomplete-visible-renumbering-removal-unknown',
];

describe('protobuf enum alias and number fictional corpus', () => {
  it('covers exactly the authored cases with exact symbolic and numeric labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    for (const example of corpus.cases) {
      const actual = observe(example);
      expect(
        oneToOneMatch(example.labels.observations, actual.observations),
        `${example.id}: qualified enum, symbol and numeric identity must match one to one`,
      ).toBe(true);
      expect(actual.incomplete, `${example.id}: inventory uncertainty`).toBe(
        example.labels.unavailable,
      );
    }
  });

  it('rejects an incorrect symbol label and reports measured precision, recall and unavailable cases separately', () => {
    const measured = corpus.cases.filter(({ labels }) => !labels.unavailable);
    const unavailable = corpus.cases.filter(({ labels }) => labels.unavailable);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const example of measured) {
      const remaining = new Map<string, number>();
      for (const label of example.labels.observations) {
        const key = JSON.stringify(label);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const item of observe(example).observations) {
        const key = JSON.stringify(item);
        const count = remaining.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) remaining.delete(key);
          else remaining.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }
    const incorrect = { ...corpus.cases[0]!.labels.observations[0]!, symbol: 'STATE_WRONG' };
    const incorrectLabels = [incorrect, ...corpus.cases[0]!.labels.observations.slice(1)];
    expect(oneToOneMatch(incorrectLabels, observe(corpus.cases[0]!).observations)).toBe(false);
    const reuseCase = corpus.cases.find(({ id }) => id === 'symbol-swap-preserves-number-set')!;
    const reuseLabel = reuseCase.labels.observations.find(({ kind }) => kind === 'reused-number')!;
    const wrongReuseLabel = { ...reuseLabel, afterSymbol: 'STATE_WRONG' };
    expect(
      oneToOneMatch(
        reuseCase.labels.observations.map((label) =>
          label === reuseLabel ? wrongReuseLabel : label,
        ),
        observe(reuseCase).observations,
      ),
    ).toBe(false);
    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      unavailableCases: unavailable.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 9,
      unavailableCases: ['incomplete-visible-renumbering-removal-unknown'],
    });
    expect(observe(unavailable[0]!).observations).toEqual(unavailable[0]!.labels.observations);
  });
});

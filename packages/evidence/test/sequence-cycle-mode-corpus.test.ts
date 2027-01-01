import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationSequenceCycleDrift,
  type MigrationSequenceCycleDriftInput,
  type MigrationSequenceCycleDriftResult,
  type SequenceCycleDriftDiagnostic,
  type SequenceCycleDriftInconclusive,
} from '../src/migration-sequence-cycle-drift.js';

type CorpusCase = {
  id: string;
  input: MigrationSequenceCycleDriftInput;
} & (
  | {
      category: 'scored' | 'inconclusive';
      expected: Pick<MigrationSequenceCycleDriftResult, 'diagnostics' | 'inconclusive'>;
    }
  | { category: 'rejected'; expectedError: string }
);

const corpusPath = new URL(
  '../../../fixtures/evaluation/sequence-cycle-mode-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

const expectedIds = [
  'opposite-changes-across-schemas',
  'descending-cross-schema-rename',
  'pure-rename',
  'bounds-and-unmapped-replacement',
  'unknown-alongside-confirmed-change',
  'unknown-before',
  'incomplete-inventory',
];

type Attribution = SequenceCycleDriftDiagnostic | SequenceCycleDriftInconclusive;
type Comparison = { expected: readonly Attribution[]; actual: readonly Attribution[] };

function score(comparisons: Comparison[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const { expected, actual } of comparisons) {
    // Consume a full literal label once, within its own inventory pair.
    const remaining = [...expected];
    for (const item of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
      if (index < 0) {
        extras++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
      }
    }
    misses += remaining.length;
  }
  const reported = truePositives + extras;
  const labeled = truePositives + misses;
  return {
    truePositives,
    extras,
    misses,
    precision: reported ? truePositives / reported : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('DataGuard sequence cycle mode corpus v1', () => {
  it('requires the exact set of unique case IDs', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual([...expectedIds].sort());
  });

  it('scores confirmed changes separately from unavailable evidence', () => {
    const scored: Comparison[] = [];
    const inconclusive: Comparison[] = [];
    const rejected: string[] = [];

    for (const item of corpus.cases) {
      const { id, input } = item;
      const snapshot = structuredClone(input);
      if (item.category === 'rejected') {
        expect(() => analyzeMigrationSequenceCycleDrift(input), id).toThrow(item.expectedError);
        expect(input, id).toEqual(snapshot);
        rejected.push(id);
        continue;
      }

      const result = analyzeMigrationSequenceCycleDrift(input);
      expect(input, id).toEqual(snapshot);
      expect(result.provenance, id).toEqual({
        validatorVersion: '1.0.0',
        maxEvidenceLevel: 'static_tool',
      });
      expect(result.diagnostics, id).toStrictEqual(item.expected.diagnostics);
      expect(result.inconclusive, id).toStrictEqual(item.expected.inconclusive);

      if (item.category === 'inconclusive') {
        expect(result.diagnostics, id).toHaveLength(0);
        expect(result.inconclusive.length, id).toBeGreaterThan(0);
      } else {
        scored.push({ expected: item.expected.diagnostics, actual: result.diagnostics });
      }
      inconclusive.push({ expected: item.expected.inconclusive, actual: result.inconclusive });
    }

    expect(scored).toHaveLength(5);
    expect(score(scored)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(inconclusive)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(rejected).toEqual(['incomplete-inventory']);
  });

  it('preserves the results when inventories, renames and sources are reordered', () => {
    for (const { id, input, category } of corpus.cases) {
      if (category === 'rejected') continue;
      const { before, after, renames, sources } = input;
      const reordered = analyzeMigrationSequenceCycleDrift({
        before: { ...before, sequences: [...before.sequences].reverse() },
        after: { ...after, sequences: [...after.sequences].reverse() },
        renames: [...renames].reverse(),
        sources: [...sources].reverse(),
      });
      expect(reordered, id).toStrictEqual(analyzeMigrationSequenceCycleDrift(input));
    }
  });

  it('counts each wrong attribution as a miss and an extra and never reuses a match', () => {
    const item = corpus.cases.find(({ id }) => id === 'descending-cross-schema-rename');
    if (item?.category !== 'scored') throw new Error('Missing scored rename');
    const { diagnostics: actual } = analyzeMigrationSequenceCycleDrift(item.input);
    const label = item.expected.diagnostics[0]!;
    const wrongLabels: SequenceCycleDriftDiagnostic[] = [
      { ...label, sequence: { ...label.sequence, schema: 'archive' } },
      { ...label, renamedTo: { ...label.renamedTo!, sequence: 'other_seq' } },
      { ...label, code: 'sequence-cycle-enabled' },
      {
        ...label,
        sources: label.sources.map((source, index) =>
          index === 0 ? { ...source, line: source.line + 1 } : source,
        ),
      },
    ];
    for (const wrong of wrongLabels) {
      expect(score([{ expected: [wrong], actual }])).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(score([{ expected: [label], actual: [...actual, ...actual] }])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});

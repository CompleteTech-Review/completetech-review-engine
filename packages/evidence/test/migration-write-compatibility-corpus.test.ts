import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyzeMigrationDefaultLoss } from '../src/migration-default-loss.js';
import { analyzeMigrationGeneratedColumns } from '../src/migration-generated-columns.js';

type Label = {
  column: { schema: string; table: string; column: string };
  code: string;
  before: string;
  after: string;
};
type Case = {
  id: string;
  input: {
    before: {
      complete: boolean;
      columns: { schema: string; table: string; column: string; nullable: boolean }[];
    };
    after: {
      complete: boolean;
      columns: { schema: string; table: string; column: string; nullable: boolean }[];
    };
    beforeDefaultObservations: {
      column: Label['column'];
      defaultState: string;
      generation: string;
    }[];
    afterDefaultObservations: {
      column: Label['column'];
      defaultState: string;
      generation: string;
    }[];
    beforeGenerationObservations: { column: Label['column']; generation: string }[];
    afterGenerationObservations: { column: Label['column']; generation: string }[];
    renames: { from: Label['column']; to: Label['column'] }[];
    sources: { path: string; line: number }[];
  };
  expected: { defaultLoss: Label[]; generatedColumns: Label[] };
  unavailableEvidence: boolean;
};
type Corpus = { version: number; target: string; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    './fixtures/evaluation/migration-write-compatibility-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'combined-write-impact',
  'virtual-to-stored',
  'reversal-to-ordinary',
  'unresolved-default-evidence',
];

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.code === observation.code &&
        label.before === observation.before &&
        label.after === observation.after &&
        label.column.schema === observation.column.schema &&
        label.column.table === observation.column.table &&
        label.column.column === observation.column.column,
    );
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : expected.length === 0 ? 1 : null,
    recall: expected.length ? truePositives / expected.length : actual.length === 0 ? 1 : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.target).toBe('migrationWriteCompatibility');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replay(item: Case) {
  const input = item.input;
  const defaults = analyzeMigrationDefaultLoss({
    before: input.before,
    after: input.after,
    beforeObservations: input.beforeDefaultObservations as never,
    afterObservations: input.afterDefaultObservations as never,
    renames: input.renames,
    sources: input.sources,
  });
  const generated = analyzeMigrationGeneratedColumns({
    before: input.before,
    after: input.after,
    beforeObservations: input.beforeGenerationObservations as never,
    afterObservations: input.afterGenerationObservations as never,
    renames: input.renames,
    sources: input.sources,
  });
  return {
    defaults: defaults.diagnostics.map((diagnostic) => ({
      column: diagnostic.column,
      code: diagnostic.code,
      before: diagnostic.beforeDefault,
      after: diagnostic.afterDefault,
    })),
    generated: generated.diagnostics.map((diagnostic) => ({
      column: diagnostic.column,
      code: diagnostic.code,
      before: diagnostic.beforeGeneration,
      after: diagnostic.afterGeneration,
    })),
    provenance: [defaults.provenance, generated.provenance],
  };
}

describe('DataGuard migration write compatibility corpus v1', () => {
  it('replays independent exact qualified-column and transition labels one to one', () => {
    const scoredActual: Label[] = [];
    const scoredExpected: Label[] = [];
    const unavailable: string[] = [];
    for (const item of loadCorpus().cases) {
      const result = replay(item);
      expect(result.provenance).toEqual([
        { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
        { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      ]);
      const actualDefault = result.defaults.filter(
        (label) => label.code !== 'default-loss-inconclusive',
      );
      if (item.unavailableEvidence) {
        expect(item.id).toBe('unresolved-default-evidence');
        expect(result.defaults).toEqual(item.expected.defaultLoss);
        expect(result.generated).toEqual(item.expected.generatedColumns);
        unavailable.push(item.id);
        continue;
      }
      expect(result.defaults).toEqual(item.expected.defaultLoss);
      expect(result.generated).toEqual(item.expected.generatedColumns);
      const actual = [...actualDefault, ...result.generated];
      const expected = [...item.expected.defaultLoss, ...item.expected.generatedColumns];
      expect(score(actual, expected), item.id).toMatchObject({ extras: 0, misses: 0 });
      scoredActual.push(...actual);
      scoredExpected.push(...expected);
    }
    expect(score(scoredActual, scoredExpected)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toEqual(['unresolved-default-evidence']);
  });

  it('counts a perturbed independent label as both an extra and a miss', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'combined-write-impact')!;
    const result = replay(item);
    const actual = result.generated;
    const perturbed = [{ ...item.expected.generatedColumns[0]!, code: 'wrong-transition' }];
    expect(score(actual, perturbed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});

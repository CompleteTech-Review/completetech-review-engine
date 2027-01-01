import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationColumnDefaultExpression,
  type MigrationColumnDefaultExpressionDiagnostic,
  type MigrationColumnDefaultObservation,
} from '../src/migration-column-default-expression.js';
import type {
  ColumnDefinition,
  ColumnIdentity,
  MigrationColumnInput,
} from '../src/migration-column-delta.js';
import {
  analyzeMigrationGeneratedExpressionDrift,
  type MigrationGeneratedExpressionDriftDiagnostic,
  type MigrationGeneratedExpressionObservation,
} from '../src/migration-generated-expression-drift.js';

type Column = ColumnDefinition & {
  typeId: string;
  default: Omit<MigrationColumnDefaultObservation, 'column'>;
  generated: Omit<MigrationGeneratedExpressionObservation, 'column'>;
};
type Inventory = { complete: boolean; columns: Column[] };
type DefaultLabel = Omit<MigrationColumnDefaultExpressionDiagnostic, 'sources'>;
type GeneratedLabel = Omit<MigrationGeneratedExpressionDriftDiagnostic, 'sources'> & {
  beforeExpressionDigest: string;
  afterExpressionDigest: string;
  beforeNormalizationVersion: string;
  afterNormalizationVersion: string;
};
type CorpusCase = Pick<MigrationColumnInput, 'renames' | 'sources'> & {
  id: string;
  category: 'seeded' | 'clean';
  before: Inventory;
  after: Inventory;
  labels: {
    defaults: DefaultLabel[];
    generated: GeneratedLabel[];
    sourceAttribution: MigrationColumnInput['sources'];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/migration-expression-rebinding-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function identity({ schema, table, column }: ColumnIdentity): ColumnIdentity {
  return { schema, table, column };
}

function columnAt(inventory: Inventory, id: ColumnIdentity): Column {
  const entry = inventory.columns.find((column) => isDeepStrictEqual(identity(column), id));
  if (!entry) throw new Error(`Missing inventory column ${JSON.stringify(id)}`);
  return entry;
}

function retainedColumn(item: CorpusCase, column: Column) {
  const from = identity(column);
  const rename = item.renames.find((pair) => isDeepStrictEqual(pair.from, from));
  return columnAt(item.after, rename?.to ?? from);
}

function replay({ before, after, renames, sources, labels, id }: CorpusCase) {
  const inventory = { before, after, renames, sources };
  const defaultObservations = ({ columns }: Inventory) =>
    columns.map((entry) => ({ column: identity(entry), ...entry.default }));
  const generatedObservations = ({ columns }: Inventory) =>
    columns.map((entry) => ({ column: identity(entry), ...entry.generated }));
  const defaults = analyzeMigrationColumnDefaultExpression({
    ...inventory,
    beforeObservations: defaultObservations(before),
    afterObservations: defaultObservations(after),
  });
  const generated = analyzeMigrationGeneratedExpressionDrift({
    ...inventory,
    beforeObservations: generatedObservations(before),
    afterObservations: generatedObservations(after),
  });
  expect(JSON.stringify(generated.diagnostics), id).not.toMatch(/gen-[0-9]+/);

  for (const result of [defaults, generated]) {
    expect(result.provenance, id).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.sources, id).toStrictEqual(labels.sourceAttribution);
    }
  }

  return {
    defaults: defaults.diagnostics.map(({ sources: _sources, ...finding }) => finding),
    generated: generated.diagnostics.map(({ sources: _sources, ...finding }) => {
      expect(finding.code, id).toBe('generated-expression-changed');
      // The evaluator deliberately omits expression identities. Join each side by its own name.
      const prior = columnAt(before, finding.column).generated;
      const next = columnAt(after, finding.renamedTo ?? finding.column).generated;
      return {
        ...finding,
        beforeExpressionDigest: prior.expressionDigest,
        afterExpressionDigest: next.expressionDigest,
        beforeNormalizationVersion: prior.normalizationVersion,
        afterNormalizationVersion: next.normalizationVersion,
      };
    }),
  };
}

function score(actual: readonly unknown[], expected: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(finding, label));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
  };
}

function metrics(counts: ReturnType<typeof score>) {
  const predicted = counts.truePositives + counts.falsePositives;
  const labeled = counts.truePositives + counts.falseNegatives;
  return {
    ...counts,
    precision: predicted ? counts.truePositives / predicted : null,
    recall: labeled ? counts.truePositives / labeled : null,
  };
}

function example(id: string) {
  const item = corpus.cases.find((entry) => entry.id === id);
  if (!item) throw new Error(`Missing case ${id}`);
  return item;
}

describe('DataGuard migration expression rebinding corpus v1', () => {
  it('pins the seven hand-labeled cases and both diagnostic counts', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map(({ id, category, labels }) => [
        id,
        category,
        labels.defaults.length,
        labels.generated.length,
      ]),
    ).toEqual([
      ['coordinated-change', 'seeded', 1, 1],
      ['changed-after-renames', 'seeded', 1, 1],
      ['swapped-defaults', 'seeded', 2, 0],
      ['swapped-generators', 'seeded', 0, 2],
      ['stable-renames', 'clean', 0, 0],
      ['storage-transition', 'clean', 0, 0],
      ['corrected-revision', 'clean', 0, 0],
    ]);
  });

  it.each(corpus.cases)('$id retains typed columns with opaque expression identities', (item) => {
    expect(item.after.columns).toHaveLength(item.before.columns.length);
    expect(item.before.columns.length).toBeGreaterThan(0);
    for (const column of item.before.columns) {
      const next = retainedColumn(item, column);
      expect(next.typeId).toBe(column.typeId);
      expect(next.nullable).toBe(column.nullable);
    }
    for (const column of [...item.before.columns, ...item.after.columns]) {
      expect(column).toStrictEqual({
        schema: 'billing',
        table: 'rates',
        column: expect.stringMatching(/^[a-z_]+$/),
        typeId: 'int32',
        nullable: false,
        default: expect.any(Object),
        generated: expect.any(Object),
      });
      if (column.default.defaultState === 'present') {
        expect(column.default).toStrictEqual({
          defaultState: 'present',
          kind: expect.stringMatching(/^(constant|function)$/),
          canonicalId: expect.stringMatching(/^def-[0-9]+$/),
        });
        expect(column.generated).toStrictEqual({ generation: 'none' });
      } else {
        expect(column.default).toStrictEqual({ defaultState: 'absent' });
        expect(column.generated).toStrictEqual({
          generation: expect.stringMatching(/^(stored|virtual)$/),
          expressionDigest: expect.stringMatching(/^gen-[0-9]+$/),
          normalizationVersion: 'norm-v1',
        });
      }
    }
    expect(item.labels.sourceAttribution).toEqual(
      [...item.sources].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    );
  });

  it('exercises actual swaps, stable renames, a mode change and a corrected head', () => {
    for (const field of ['default', 'generated'] as const) {
      const item = example(field === 'default' ? 'swapped-defaults' : 'swapped-generators');
      expect(item.renames).toEqual([]);
      const pair = item.before.columns.filter((column) =>
        field === 'default'
          ? column.default.defaultState === 'present'
          : column.generated.generation !== 'none',
      );
      expect(pair).toHaveLength(2);
      expect(pair[0]![field]).not.toEqual(pair[1]![field]);
      expect(pair.map((column) => retainedColumn(item, column)[field])).toEqual([
        pair[1]![field],
        pair[0]![field],
      ]);
    }
    const stable = example('stable-renames');
    expect(stable.renames).toHaveLength(2);
    expect(stable.before).toEqual(example('changed-after-renames').before);
    expect(stable.renames).toEqual(example('changed-after-renames').renames);
    for (const column of stable.before.columns) {
      const next = retainedColumn(stable, column);
      expect(next.column).not.toBe(column.column);
      expect(next.default).toEqual(column.default);
      expect(next.generated).toEqual(column.generated);
    }
    const transition = example('storage-transition');
    const stored = transition.before.columns.find(
      (column) => column.generated.generation === 'stored',
    )!;
    const virtual = retainedColumn(transition, stored);
    expect(virtual.generated.generation).toBe('virtual');
    expect(virtual.generated.expressionDigest).not.toBe(stored.generated.expressionDigest);
    const corrected = example('corrected-revision');
    expect(corrected.before).toEqual(example('coordinated-change').before);
    expect(corrected.after).toEqual(corrected.before);
  });

  it('matches each label once within its case and measures each evaluator separately', () => {
    const totals = {
      defaults: { truePositives: 0, falsePositives: 0, falseNegatives: 0 },
      generated: { truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    };
    for (const item of corpus.cases) {
      const actual = replay(item);
      for (const evaluator of ['defaults', 'generated'] as const) {
        const counts = score(actual[evaluator], item.labels[evaluator]);
        expect(counts, `${item.id} / ${evaluator}`).toMatchObject({
          falsePositives: 0,
          falseNegatives: 0,
        });
        totals[evaluator].truePositives += counts.truePositives;
        totals[evaluator].falsePositives += counts.falsePositives;
        totals[evaluator].falseNegatives += counts.falseNegatives;
      }
    }
    for (const [evaluator, counts] of Object.entries(totals)) {
      const result = metrics(counts);
      console.info(evaluator, result);
      expect(result, evaluator).toEqual({
        truePositives: 4,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('counts a wrong column, expression or duplicate label as one extra and one miss', () => {
    const item = example('changed-after-renames');
    const actual = replay(item);
    const defaultLabel = item.labels.defaults[0]!;
    const generatedLabel = item.labels.generated[0]!;
    const mismatch = {
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    };
    const wrongDefault = { ...defaultLabel, afterCanonicalId: 'def-999' };
    const wrongSchema = { ...defaultLabel, column: { ...defaultLabel.column, schema: 'archive' } };
    const wrongDigest = { ...generatedLabel, afterExpressionDigest: 'gen-999' };
    const wrongTarget = { ...generatedLabel, renamedTo: defaultLabel.renamedTo };
    expect(metrics(score(actual.defaults, [wrongDefault]))).toEqual(mismatch);
    expect(metrics(score(actual.defaults, [wrongSchema]))).toEqual(mismatch);
    expect(metrics(score(actual.generated, [wrongDigest]))).toEqual(mismatch);
    expect(metrics(score(actual.generated, [wrongTarget]))).toEqual(mismatch);

    const swaps = example('swapped-generators');
    const first = swaps.labels.generated[0]!;
    expect(metrics(score(replay(swaps).generated, [first, first]))).toEqual({
      ...mismatch,
      truePositives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

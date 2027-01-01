import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareDbtSourceRelationDrift } from '../src/dbt-source-relation-drift.js';

type Label = {
  source_id?: string;
  package?: string;
  component?: string;
  side?: string;
  reason?: string;
};
type CorpusCase = {
  id: string;
  kind: 'seeded' | 'clean' | 'unknown';
  base: Parameters<typeof compareDbtSourceRelationDrift>[0]['base'];
  head: Parameters<typeof compareDbtSourceRelationDrift>[0]['head'];
  expectedFindings: Label[];
  expectedDiagnostics: Label[];
};
type Corpus = { version: number; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/physical-source-switches-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-cross-package-destination-exchange',
  'clean-stable-relations',
  'partial-catalog-unknown-kept-separate',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function findingLabels(
  findings: ReturnType<typeof compareDbtSourceRelationDrift>['findings'],
): Label[] {
  return findings.map(({ source_id, component }) => ({
    source_id,
    package: source_id.split('.')[1]!,
    component,
  }));
}

function diagnosticLabels(
  diagnostics: ReturnType<typeof compareDbtSourceRelationDrift>['diagnostics'],
): Label[] {
  return diagnostics.map(({ side, source_id, component, reason }) => ({
    ...(side ? { side } : {}),
    ...(source_id ? { source_id } : {}),
    ...(component ? { component } : {}),
    reason,
  }));
}

describe('physical source switches corpus v1', () => {
  it('replays hand-labeled relation components one to one by case', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    const kinds = new Set(corpus.cases.map(({ kind }) => kind));

    for (const item of corpus.cases) {
      const result = compareDbtSourceRelationDrift({ base: item.base, head: item.head });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const measured = score(findingLabels(result.findings), item.expectedFindings);
      expect(measured.extras, `${item.id}: extra findings`).toBe(0);
      expect(measured.misses, `${item.id}: missing findings`).toBe(0);
      expect(diagnosticLabels(result.diagnostics), `${item.id}: unknown diagnostics`).toEqual(
        item.expectedDiagnostics,
      );
      if (item.kind !== 'unknown') {
        totals.truePositives += measured.truePositives;
        totals.extras += measured.extras;
        totals.misses += measured.misses;
      }
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    expect(kinds).toEqual(new Set(['seeded', 'clean', 'unknown']));
    expect(totals).toEqual({ truePositives: 6, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('scores a perturbed expected component as one extra and one miss', () => {
    const seeded = loadCorpus().cases.find(({ kind }) => kind === 'seeded')!;
    const result = compareDbtSourceRelationDrift({ base: seeded.base, head: seeded.head });
    const perturbed = seeded.expectedFindings.map((label, index) =>
      index === 0 ? { ...label, component: 'identifier' } : label,
    );
    expect(score(findingLabels(result.findings), perturbed)).toEqual({
      truePositives: 5,
      extras: 1,
      misses: 1,
    });
  });

  it('keeps unknown catalog evidence out of confirmed changes and omits ignored metadata', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(({ kind }) => kind === 'seeded')!;
    const result = compareDbtSourceRelationDrift({ base: seeded.base, head: seeded.head });
    const serialized = JSON.stringify(result);
    expect(result.findings).toHaveLength(6);
    expect(result.diagnostics).toHaveLength(1);
    expect(serialized).not.toContain('SYNTHETIC_CONN_DO_NOT_REPORT');
    expect(serialized).not.toContain('SYNTHETIC_SQL_DO_NOT_REPORT');
  });
});

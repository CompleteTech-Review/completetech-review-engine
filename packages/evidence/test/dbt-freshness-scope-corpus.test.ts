import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareDbtSourceFreshnessFilters,
  DBT_SOURCE_FRESHNESS_FILTER_VERSION,
  type DbtSourceFilterFinding,
  type DbtSourceFilterDiagnostic,
} from '../src/dbt-source-freshness-filter.js';

type ExpectedFinding = Pick<DbtSourceFilterFinding, 'code' | 'source_id'>;
type ExpectedDiagnostic = Pick<DbtSourceFilterDiagnostic, 'code' | 'source_id' | 'side' | 'reason'>;
interface CorpusCase {
  readonly id: string;
  readonly revision?: string;
  readonly base: readonly Record<string, unknown>[];
  readonly head: readonly Record<string, unknown>[];
  readonly expected: readonly ExpectedFinding[];
  readonly unresolved: readonly ExpectedDiagnostic[];
}
interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly validatorVersion: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dbt-freshness-scope-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const findingKey = (item: ExpectedFinding) => JSON.stringify([item.code, item.source_id]);
const diagnosticKey = (item: ExpectedDiagnostic) =>
  JSON.stringify([item.code, item.source_id, item.side, item.reason]);

function score(actual: readonly string[], expected: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const match = remaining.indexOf(item);
    if (match === -1) continue;
    truePositives++;
    remaining.splice(match, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('dbt-freshness-scope-corpus-v1');
  expect(corpus.validatorVersion).toBe(DBT_SOURCE_FRESHNESS_FILTER_VERSION);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
    [
      'corrected-revision',
      'disabled-check',
      'filter-introduction-removal-replacement',
      'unchanged-resolved-inheritance',
      'unavailable-effective-metadata',
    ].sort(),
  );
  return corpus;
}

describe('dbt freshness filter scope corpus v1', () => {
  it('replays exact source and direction labels, and scores unresolved diagnostics separately', () => {
    const corpus = loadCorpus();
    const allFindings: string[] = [];
    const expectedFindings: string[] = [];
    const unresolved: string[] = [];
    const expectedUnresolved: string[] = [];

    for (const item of corpus.cases) {
      if (item.id === 'corrected-revision')
        expect(item.revision, 'corrected revision marker').toBe('synthetic-corrected-head-r2');
      const result = compareDbtSourceFreshnessFilters({
        base: { sources: item.base } as never,
        head: { sources: item.head } as never,
      });
      expect(result.validatorVersion, item.id).toBe(DBT_SOURCE_FRESHNESS_FILTER_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');

      const observedFindings = result.findings.map(findingKey);
      const labeledFindings = item.expected.map(findingKey);
      const caseScore = score(observedFindings, labeledFindings);
      expect(caseScore.falsePositives, `${item.id}: unexpected finding labels`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing finding labels`).toBe(0);

      const observedUnresolved = result.diagnostics.map(diagnosticKey);
      const labeledUnresolved = item.unresolved.map(diagnosticKey);
      expect(score(observedUnresolved, labeledUnresolved).falsePositives, item.id).toBe(0);
      expect(score(observedUnresolved, labeledUnresolved).misses, item.id).toBe(0);
      allFindings.push(...observedFindings);
      expectedFindings.push(...labeledFindings);
      unresolved.push(...observedUnresolved);
      expectedUnresolved.push(...labeledUnresolved);

      const permuted = compareDbtSourceFreshnessFilters({
        base: { sources: [...item.base].reverse() } as never,
        head: { sources: [...item.head].reverse() } as never,
      });
      expect(permuted.findings.map(findingKey), `${item.id}: permuted findings`).toEqual(
        observedFindings,
      );
      expect(permuted.diagnostics.map(diagnosticKey), `${item.id}: permuted diagnostics`).toEqual(
        observedUnresolved,
      );
    }

    expect(score(allFindings, expectedFindings)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
    expect(score(unresolved, expectedUnresolved)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
  });

  it('scores complete source identity and direction one to one', () => {
    const result = compareDbtSourceFreshnessFilters({
      base: {
        sources: [
          {
            unique_id: 'source.alpha.raw.orders',
            freshness: { warn_after: { count: 2, period: 'hour' }, error_after: null },
            filter: { state: 'absent' },
          },
          {
            unique_id: 'source.beta.raw.orders',
            freshness: { warn_after: { count: 2, period: 'hour' }, error_after: null },
            filter: { state: 'absent' },
          },
        ],
      },
      head: {
        sources: [
          {
            unique_id: 'source.alpha.raw.orders',
            freshness: { warn_after: { count: 2, period: 'hour' }, error_after: null },
            filter: { state: 'resolved', identity: 'synthetic:alpha' },
          },
          {
            unique_id: 'source.beta.raw.orders',
            freshness: { warn_after: { count: 2, period: 'hour' }, error_after: null },
            filter: { state: 'resolved', identity: 'synthetic:beta' },
          },
        ],
      },
    });
    const observed = result.findings.map(findingKey);
    const labels: ExpectedFinding[] = [
      { code: 'filter-introduced', source_id: 'source.alpha.raw.orders' },
      { code: 'filter-removed', source_id: 'source.beta.raw.orders' },
    ];
    expect(score(observed, labels.map(findingKey))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });
});

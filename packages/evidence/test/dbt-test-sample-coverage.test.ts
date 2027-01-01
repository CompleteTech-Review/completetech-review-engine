import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareDbtTestSampleCoverage,
  type DbtTestSampleInventory,
} from '../src/dbt-test-sample-coverage.js';

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/dbt-test-sample-coverage-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  cases: {
    id: string;
    base: DbtTestSampleInventory;
    head: DbtTestSampleInventory;
    expected: { test_id: string; case_id: string; missing: string[] }[];
    unavailable?: { case_id: string; reason: string }[];
  }[];
};

describe('dbt test sample coverage', () => {
  it('replays the local clean and defect corpus and scores exact witnesses', () => {
    let tp = 0,
      fp = 0,
      fn = 0,
      unknown = 0;
    for (const c of corpus.cases) {
      const result = compareDbtTestSampleCoverage({ base: c.base, head: c.head });
      expect(
        result.findings.map(({ test_id, case_id, missing }) => ({ test_id, case_id, missing })),
      ).toEqual(c.expected);
      expect(result.diagnostics.map((d) => ({ case_id: d.case_id, reason: d.reason }))).toEqual(
        c.unavailable ?? [],
      );
      const expected = new Set(
        c.expected.flatMap((x) => x.missing.map((m) => `${x.test_id}|${x.case_id}|${m}`)),
      );
      const actual = new Set(
        result.findings.flatMap((x) => x.missing.map((m) => `${x.test_id}|${x.case_id}|${m}`)),
      );
      tp += [...actual].filter((x) => expected.has(x)).length;
      fp += [...actual].filter((x) => !expected.has(x)).length;
      fn += [...expected].filter((x) => !actual.has(x)).length;
      unknown += result.diagnostics.length;
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(JSON.stringify(result)).not.toMatch(/"(?:fixtureId|rows|value|boundary)"/);
    }
    expect({ tp, fp, fn, unknown }).toEqual({ tp: 3, fp: 0, fn: 0, unknown: 4 });
  });

  it('matches normalized manifest identifiers and ignores row order and duplicate witnesses', () => {
    const base = corpus.cases[0]!.base;
    const head = JSON.parse(JSON.stringify(base)) as {
      tests: { testId: string; inputId: string; rows: unknown[] }[];
      cases: unknown[];
      complete: boolean;
    };
    head.tests[0]!.testId = ' test.pkg.orders.unit_test '.trim();
    head.tests[0]!.inputId = ' input.orders ';
    head.tests[0]!.rows = [...head.tests[0]!.rows].reverse();
    const result = compareDbtTestSampleCoverage({ base, head: head as never });
    expect(result.findings).toEqual([]);
  });

  it('does not conflate numbers with text or claim a finding when output assignment changed', () => {
    const c = corpus.cases[0]!;
    const head = JSON.parse(JSON.stringify(c.head)) as {
      tests: { outputIdentity: string }[];
      cases: unknown[];
      complete: boolean;
    };
    head.tests[0]!.outputIdentity = 'different-output';
    const result = compareDbtTestSampleCoverage({ base: c.base, head: head as never });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics[0]?.reason).toBe('changed-output');
  });

  it('keeps a reassigned fixture input unknown', () => {
    const c = corpus.cases[0]!;
    const head = JSON.parse(JSON.stringify(c.head)) as {
      tests: { fixtureId: string }[];
      cases: unknown[];
      complete: boolean;
    };
    head.tests[0]!.fixtureId = 'fixture.reassigned';
    const result = compareDbtTestSampleCoverage({ base: c.base, head: head as never });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics[0]?.reason).toBe('changed-fixture');
  });
});

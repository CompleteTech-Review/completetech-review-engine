import { describe, expect, it } from 'vitest';
import { admitStylelintJson } from '../src/stylelint-json-admission.js';
import {
  assembleStylelintSplitReport,
  type StylelintSplitReportInput,
  type StylelintSplitReportPart,
} from '../src/stylelint-split-report-coverage.js';

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
};
const root = '/checkout/project';
const runId = 'stylelint-run-42';
const revision = 'a'.repeat(40);
const roster = [
  { id: 'styles-a', files: ['src/a.css', 'src/clean.css'] },
  { id: 'styles-b', files: ['src/absent.css'] },
];
const changedFiles = [{ path: 'src/a.css', lines: [{ start: 4, end: 6 }] }];
const result = (source: string, warnings: unknown[] = []) => ({
  source,
  warnings,
  parseErrors: [],
});
const warning = {
  rule: 'color-no-hex',
  line: 5,
  column: 2,
  endLine: 5,
  endColumn: 8,
  severity: 'error',
  text: 'discarded warning text',
};
const part = (id: string, results: unknown[], extra: object = {}): StylelintSplitReportPart =>
  ({
    id,
    runId,
    revision,
    checkoutRoot: root,
    execution,
    status: 'complete' as const,
    results,
    ...extra,
  }) as StylelintSplitReportPart;
const input = (parts: StylelintSplitReportPart[], extra: object = {}): StylelintSplitReportInput =>
  ({
    runId,
    revision,
    checkoutRoot: root,
    execution,
    roster,
    inventory: { complete: true, files: roster.flatMap((entry) => entry.files) },
    changedFiles,
    parts,
    ...extra,
  }) as StylelintSplitReportInput;

describe('Stylelint split report coverage', () => {
  it('matches a single report across changed warnings, clean files, and an absent result', () => {
    const split = assembleStylelintSplitReport(
      input([
        part('styles-a', [result(`${root}/src/a.css`, [warning]), result('src/clean.css')]),
        part('styles-b', []),
      ]),
    );
    const single = admitStylelintJson({
      execution,
      inventory: { complete: false, files: ['src/a.css', 'src/clean.css', 'src/absent.css'] },
      changedFiles,
      checkoutRoot: root,
      results: [result(`${root}/src/a.css`, [warning]), result('src/clean.css')],
    });
    expect(split).toEqual(single);
    expect(split.status).toBe('incomplete');
    expect(split.diagnostics).toEqual([]);
  });

  it('is independent of part ordering', () => {
    const a = part('styles-a', [result('src/a.css', [warning]), result('src/clean.css')]);
    const b = part('styles-b', [result('src/absent.css')]);
    expect(assembleStylelintSplitReport(input([a, b]))).toEqual(
      assembleStylelintSplitReport(input([b, a])),
    );
  });

  it('keeps missing or failed partitions incomplete', () => {
    const complete = part('styles-a', [result('src/a.css', [warning]), result('src/clean.css')]);
    expect(assembleStylelintSplitReport(input([complete])).status).toBe('incomplete');
    expect(
      assembleStylelintSplitReport(
        input([complete, part('styles-b', [], { status: 'failed', results: undefined })]),
      ).status,
    ).toBe('incomplete');
  });

  it('rejects duplicate and foreign file reports, provenance mismatches, and mismatched roots', () => {
    const a = part('styles-a', [result('src/a.css'), result('src/clean.css')]);
    const b = part('styles-b', [result('src/absent.css')]);
    expect(() => assembleStylelintSplitReport(input([a, a, b]))).toThrow();
    expect(() =>
      assembleStylelintSplitReport(input([part('styles-a', [result('src/absent.css')]), b])),
    ).toThrow();
    expect(() =>
      assembleStylelintSplitReport(input([a, part('styles-b', [result('/other/src/absent.css')])])),
    ).toThrow();
    expect(() =>
      assembleStylelintSplitReport(
        input([a, part('styles-b', [result('src/absent.css')], { revision: 'b'.repeat(40) })]),
      ),
    ).toThrow();
    expect(() =>
      assembleStylelintSplitReport(
        input([a, part('styles-b', [result('src/absent.css')], { runId: 'another-run' })]),
      ),
    ).toThrow();
    expect(() =>
      assembleStylelintSplitReport(
        input([
          a,
          part('styles-b', [result('src/absent.css')], {
            execution: { ...execution, toolVersion: '16.14.2' },
          }),
        ]),
      ),
    ).toThrow();
    expect(() =>
      assembleStylelintSplitReport(
        input([a, part('styles-b', [result('src/absent.css')], { checkoutRoot: '/other' })]),
      ),
    ).toThrow();
  });
});

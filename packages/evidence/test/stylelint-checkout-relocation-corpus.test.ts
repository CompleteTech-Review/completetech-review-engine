import { describe, expect, it } from 'vitest';
import { admitStylelintJson as admit } from '../src/stylelint-json-admission.js';

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
};
const canary = 'CORPUS_PRIVATE_REPORT_PROSE_7f4d';
const warning = (rule: string, line: number, endLine = line) => ({
  rule,
  line,
  column: 2,
  endLine,
  endColumn: 9,
  severity: 'error',
  text: canary,
  source: `${canary} CSS fragment`,
  fix: { text: `${canary} fix` },
});
const result = (source: string, warnings: unknown[] = [], extra: object = {}) => ({
  source,
  warnings,
  parseErrors: [],
  ...extra,
});

type Finding = {
  path: string;
  rule: string;
  line: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  change: string;
};

function replay(
  root: string,
  files: string[],
  changed: { path: string; start: number; end: number }[],
  results: unknown[],
) {
  return admit({
    execution,
    inventory: { complete: true, files },
    changedFiles: changed.map(({ path, start, end }) => ({ path, lines: [{ start, end }] })),
    results,
    checkoutRoot: root,
  });
}

function findings(output: ReturnType<typeof replay>): Finding[] {
  return output.diagnostics.map(({ location, rule, change }) => ({ ...location, rule, change }));
}

function score(expected: Finding[], actual: Finding[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const finding of expected) {
    const key = (candidate: Finding) =>
      JSON.stringify([
        candidate.path,
        candidate.rule,
        candidate.line,
        candidate.column,
        candidate.endLine,
        candidate.endColumn,
        candidate.change,
      ]);
    const index = remaining.findIndex((candidate) => key(candidate) === key(finding));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const falseNegatives = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length === 0 ? 1 : truePositives / actual.length,
    recall: expected.length === 0 ? 1 : truePositives / expected.length,
  };
}

describe('Stylelint checkout relocation replay corpus', () => {
  it('preserves exact findings across checkout roots and absolute versus relative formatter paths', () => {
    const files = ['styles/legacy/button.css', 'styles/current/button.css'];
    const changed = [
      { path: files[0]!, start: 14, end: 14 },
      { path: files[1]!, start: 30, end: 30 },
    ];
    // Repeated rules at disjoint spans and a range that overlaps only at its end.
    const expected: Finding[] = [
      {
        path: files[0]!,
        rule: 'color-no-hex',
        line: 10,
        column: 2,
        endLine: 14,
        endColumn: 9,
        change: 'changed_line',
      },
      {
        path: files[0]!,
        rule: 'color-no-hex',
        line: 25,
        column: 2,
        endLine: 26,
        endColumn: 9,
        change: 'changed_file',
      },
      {
        path: files[1]!,
        rule: 'color-no-hex',
        line: 30,
        column: 2,
        endLine: 30,
        endColumn: 9,
        change: 'changed_line',
      },
    ];
    const cases = [
      {
        label: 'root-a absolute formatter paths',
        output: replay('/checkout/alpha', files, changed, [
          result(`/checkout/alpha/${files[0]}`, [
            warning('color-no-hex', 10, 14),
            warning('color-no-hex', 25, 26),
          ]),
          result(`/checkout/alpha/${files[1]}`, [warning('color-no-hex', 30)]),
        ]),
      },
      {
        label: 'root-b relative formatter paths',
        output: replay('/workspace/beta', files, changed, [
          result(files[0]!, [warning('color-no-hex', 10, 14), warning('color-no-hex', 25, 26)]),
          result(files[1]!, [warning('color-no-hex', 30)]),
        ]),
      },
    ];

    for (const item of cases) {
      expect(item.output.status, item.label).toBe('complete');
      expect(score(expected, findings(item.output)), item.label).toEqual({
        truePositives: 3,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
      expect(JSON.stringify(item.output), item.label).not.toContain(canary);
    }
    expect(findings(cases[0]!.output)).toEqual(findings(cases[1]!.output));
  });

  it('detects a same-count warning that moves to another same-basename file', () => {
    const files = ['components/old/card.css', 'components/new/card.css'];
    const changed = [{ path: files[0]!, start: 8, end: 8 }];
    const expected: Finding[] = [
      {
        path: files[0]!,
        rule: 'declaration-no-important',
        line: 8,
        column: 2,
        endLine: 8,
        endColumn: 9,
        change: 'changed_line',
      },
    ];
    const correct = replay('/checkout/one', files, changed, [
      result(files[0]!, [warning('declaration-no-important', 8)]),
      result(files[1]!),
    ]);
    const moved = replay('/checkout/two', files, changed, [
      result(files[0]!),
      result(`/checkout/two/${files[1]}`, [warning('declaration-no-important', 8)]),
    ]);
    expect(score(expected, findings(correct))).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expected, findings(moved))).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(findings(moved)[0]).toMatchObject({ path: files[1], change: 'unchanged_file' });
    expect(JSON.stringify([correct, moved])).not.toContain(canary);
  });

  it('scores a wrong-location control as one miss and one extra', () => {
    const files = ['src/panel.css'];
    const expected: Finding[] = [
      {
        path: files[0]!,
        rule: 'selector-class-pattern',
        line: 11,
        column: 2,
        endLine: 11,
        endColumn: 9,
        change: 'changed_line',
      },
    ];
    const control = replay(
      '/checkout/control',
      files,
      [{ path: files[0]!, start: 11, end: 11 }],
      [result('/checkout/control/src/panel.css', [warning('selector-class-pattern', 12)])],
    );
    expect(score(expected, findings(control))).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(findings(control)[0]).toMatchObject({ line: 12, change: 'changed_file' });
    expect(JSON.stringify(control)).not.toContain(canary);
  });

  it('keeps ignored and parse-error outcomes outside finding precision and recall', () => {
    const files = ['src/a.css', 'src/b.css'];
    const ignored = replay(
      '/checkout/incomplete',
      files,
      [],
      [result('src/a.css', [warning('color-no-hex', 4)], { ignored: true }), result('src/b.css')],
    );
    const parseFailure = replay(
      '/checkout/parse',
      files,
      [],
      [result('src/a.css', [], { parseErrors: [{ text: canary }] }), result('src/b.css')],
    );
    expect(ignored).toMatchObject({ status: 'incomplete', diagnostics: [] });
    expect(parseFailure).toMatchObject({ status: 'parse_failure', diagnostics: [] });
    expect(JSON.stringify([ignored, parseFailure])).not.toContain(canary);
    // These have no admitted findings, so they are classification evidence only.
    expect({ ignoredStatus: ignored.status, parseStatus: parseFailure.status }).toEqual({
      ignoredStatus: 'incomplete',
      parseStatus: 'parse_failure',
    });
  });

  it('rejects duplicate normalized paths even when one formatter source is absolute', () => {
    expect(() =>
      replay(
        '/checkout/dupe',
        ['src/a.css'],
        [],
        [result('src/a.css'), result('/checkout/dupe/src/a.css')],
      ),
    ).toThrow('invalid Stylelint JSON');
  });
});

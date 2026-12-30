import { describe, expect, it } from 'vitest';
import { mapStylelintChangeEvidence as map } from '../src/stylelint-change-evidence.js';

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
};
const inventory = { complete: true, files: ['src/a.css', 'src/nested/b.css'] };
const changed = [
  { path: 'src/a.css', lines: [{ start: 8, end: 10 }] },
  { path: 'src/nested/b.css', lines: [{ start: 20, end: 20 }] },
];
const warning = (rule: string, path: string, line: number, endLine?: number) => ({
  rule,
  location: { path, line, ...(endLine === undefined ? {} : { endLine }) },
  message: 'raw CSS message must not leak',
});
const run = (
  e = execution,
  i = inventory,
  c = changed,
  status: 'complete' | 'incomplete' | 'parse_failure' = 'complete',
  warnings = [warning('color-no-hex', 'src/a.css', 9)],
) => map(e, i, c, { status, warnings });

describe('Stylelint change evidence', () => {
  it('attributes nested and overlapping warning ranges against changed lines', () => {
    const result = run(execution, inventory, changed, 'complete', [
      warning('color-no-hex', 'src/a.css', 6, 8),
      warning('declaration-no-important', 'src/nested/b.css', 20),
      warning('selector-class-pattern', 'src/nested/b.css', 18, 19),
    ]);
    expect(result.diagnostics.map((d) => d.change)).toEqual([
      'changed_line',
      'changed_file',
      'changed_line',
    ]);
  });
  it('deduplicates exact repeats, preserves different rules, and sorts shuffled inputs', () => {
    const a = warning('color-no-hex', 'src/a.css', 9);
    const b = warning('declaration-no-important', 'src/a.css', 9);
    const left = run(execution, inventory, changed, 'complete', [b, a, a]);
    const right = run(execution, inventory, changed, 'complete', [a, b]);
    expect(left).toEqual(right);
    expect(left.diagnostics).toHaveLength(2);
    expect(JSON.stringify(left)).not.toContain('raw CSS message');
  });
  it('distinguishes parse failures and incomplete reports from a clean executed report', () => {
    expect(run(execution, inventory, changed, 'complete', []).status).toBe('complete');
    expect(run(execution, inventory, changed, 'incomplete', []).status).toBe('incomplete');
    expect(run(execution, inventory, changed, 'parse_failure', []).status).toBe('parse_failure');
    expect(run(execution, inventory, changed, 'incomplete').diagnostics).toEqual([]);
    expect(run(execution, { ...inventory, complete: false }, changed).status).toBe('incomplete');
  });
  it('marks foreign warning paths unreviewed and binds inventory separately', () => {
    const result = run(execution, inventory, changed, 'complete', [
      warning('color-no-hex', 'other.css', 3),
    ]);
    expect(result.diagnostics[0]?.change).toBe('unreviewed_file');
    expect(() =>
      run(execution, inventory, [{ path: 'other.css', lines: [{ start: 1, end: 1 }] }]),
    ).toThrow('invalid normalized input');
  });
  it('rejects conflicting provenance and malformed coordinates', () => {
    for (const bad of [
      { ...execution, status: 'not-run' },
      { ...execution, tier: 1 },
      { ...execution, tool: 'eslint' },
      { ...execution, toolVersion: ' ' },
    ])
      expect(() => run(bad as never)).toThrow('invalid normalized input');
    for (const location of [
      { path: '../outside.css', line: 1 },
      { path: '/tmp/a.css', line: 1 },
      { path: 'src/a.css', line: 0 },
      { path: 'src/a.css', line: 3, endLine: 2 },
      { path: 'src/a.css', line: 3, endColumn: 5 },
      { path: 'src/a.css', line: 3, column: 5, endLine: 3, endColumn: 4 },
    ])
      expect(() =>
        run(execution, inventory, changed, 'complete', [{ rule: 'bad-rule', location } as never]),
      ).toThrow('invalid normalized input');
  });
  it('bounds inputs and limits all claims to static_tool', () => {
    expect(() =>
      run(
        execution,
        inventory,
        changed,
        'complete',
        Array(1001).fill(warning('color-no-hex', 'src/a.css', 9)),
      ),
    ).toThrow('invalid normalized input');
    expect(run().diagnostics[0]).toMatchObject({
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });
});

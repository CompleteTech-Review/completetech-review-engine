import { describe, expect, it } from 'vitest';
import { admitStylelintJson as admit } from '../src/stylelint-json-admission.js';

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
};
const inventory = { complete: true, files: ['src/a.css', 'src/b.css'] };
const changed = [{ path: 'src/a.css', lines: [{ start: 4, end: 6 }] }];
const root = '/checkout/project';
const result = (source: string, warnings: unknown[] = [], extra: object = {}) => ({
  source,
  warnings,
  parseErrors: [],
  ...extra,
});
const warning = (rule = 'color-no-hex', extra: object = {}) => ({
  rule,
  line: 5,
  column: 2,
  endLine: 5,
  endColumn: 8,
  severity: 'error',
  text: 'private warning text',
  source: 'private CSS source',
  fix: { text: 'private fix' },
  ...extra,
});
const run = (results: unknown, i = inventory) =>
  admit({ execution, inventory: i, changedFiles: changed, results, checkoutRoot: root });

describe('Stylelint JSON admission', () => {
  it('maps multiple reviewed files and absolute paths under the trusted checkout root', () => {
    const out = run([
      result(`${root}/src/a.css`, [warning()]),
      result('src/b.css', [warning('declaration-no-important', { line: 12, endLine: 12 })]),
    ]);
    expect(out.status).toBe('complete');
    expect(out.diagnostics.map((d) => [d.location.path, d.rule, d.change])).toEqual([
      ['src/a.css', 'color-no-hex', 'changed_line'],
      ['src/b.css', 'declaration-no-important', 'unchanged_file'],
    ]);
  });

  it('treats empty warnings as a complete clean result and checks warning range overlap', () => {
    expect(run([result('src/a.css'), result('src/b.css')])).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    const out = run([
      result('src/a.css', [warning('range', { line: 3, endLine: 4 })]),
      result('src/b.css'),
    ]);
    expect(out.diagnostics[0]?.change).toBe('changed_line');
  });

  it('marks missing and ignored inventory entries incomplete and parse errors as parse_failure', () => {
    expect(run([result('src/a.css')]).status).toBe('incomplete');
    expect(run([result('src/a.css', [], { ignored: true }), result('src/b.css')]).status).toBe(
      'incomplete',
    );
    expect(
      run([
        result('src/a.css', [], { parseErrors: [{ text: 'private parse detail' }] }),
        result('src/b.css'),
      ]),
    ).toMatchObject({ status: 'parse_failure', diagnostics: [] });
  });

  it('rejects duplicate records, paths outside the trusted root, and invalid coordinates', () => {
    expect(() => run([result('src/a.css'), result('src/a.css'), result('src/b.css')])).toThrow();
    for (const path of ['/elsewhere/src/a.css', `${root}/../outside.css`, '../outside.css'])
      expect(() => run([result(path), result('src/b.css')])).toThrow();
    expect(() =>
      run([result('src/a.css', [warning('bad', { line: 0 })]), result('src/b.css')]),
    ).toThrow('invalid normalized input');
  });

  it('never retains warning text, source snippets, or fix data', () => {
    const out = run([result('src/a.css', [warning()]), result('src/b.css')]);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('private warning text');
    expect(serialized).not.toContain('private CSS source');
    expect(serialized).not.toContain('private fix');
    expect(serialized).toContain('static_tool');
  });
});

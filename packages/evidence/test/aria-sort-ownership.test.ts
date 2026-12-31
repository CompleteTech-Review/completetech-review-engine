import { describe, expect, it } from 'vitest';
import {
  evaluateAriaSortOwnership,
  type AriaSortHeaderObservation,
} from '../src/aria-sort-ownership.js';

const provenance = { status: 'executed' as const, tool: 'aria-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'aria-lint',
      toolVersion: '1.0.0',
      rule: 'multiple-sorted-headers',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const header = (
  ownerId: string | null,
  line: number,
  sortValue: 'ascending' | 'descending' | 'other' | 'none',
  extra: Partial<{
    role: 'columnheader' | 'rowheader';
    dynamic: boolean;
    rule: string;
    path: string;
  }> = {},
): AriaSortHeaderObservation => ({
  ownerId,
  role: 'columnheader',
  sortValue,
  dynamic: false,
  rule: 'multiple-sorted-headers',
  location: { path: extra.path ?? 'src/table.tsx', line },
  ...extra,
});
const changed = [{ path: 'src/table.tsx', lines: [{ start: 1, end: 20 }] }];
const run = (
  observations: readonly ReturnType<typeof header>[],
  files = changed,
  rules = mappings,
) => evaluateAriaSortOwnership(provenance, rules, observations, files);

describe('ARIA sort ownership', () => {
  it.each(['ascending', 'descending', 'other'] as const)(
    'reports competing active %s declarations for changed headers',
    (sortValue) => {
      const result = run([header('table-a', 3, sortValue), header('table-a', 8, 'descending')]);
      expect(result.diagnostics).toHaveLength(2);
      expect(result.diagnostics.every((item) => item.mapping === 'mapped')).toBe(true);
      expect(result.uncertain).toBe(0);
    },
  );

  it('treats none as inactive and keeps multiple active headers under one owner', () => {
    expect(run([header('t', 3, 'ascending'), header('t', 4, 'none')]).diagnostics).toEqual([]);
    expect(
      run([header('t', 3, 'ascending'), header('t', 4, 'descending')]).diagnostics,
    ).toHaveLength(2);
  });

  it('uses an unchanged active peer to explain one changed header', () => {
    const result = run(
      [header('t', 3, 'ascending'), header('t', 30, 'descending')],
      [{ path: 'src/table.tsx', lines: [{ start: 1, end: 10 }] }],
    );
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([3]);
    expect(result.unchanged).toBe(1);
  });

  it('keeps separate tables and nested grids independent and sorts reversed input deterministically', () => {
    const observations = [
      header('outer', 9, 'ascending'),
      header('nested', 7, 'descending'),
      header('outer', 2, 'descending'),
      header('other', 4, 'ascending'),
    ];
    const forward = run(observations);
    const reversed = run([...observations].reverse());
    expect(forward.diagnostics.map((item) => item.location.line)).toEqual([2, 9]);
    expect(reversed.diagnostics).toEqual(forward.diagnostics);
  });

  it('counts unresolved ownership and dynamic sort attributes as uncertain', () => {
    const result = run([
      header(null, 1, 'ascending'),
      header('u', 2, 'ascending', { dynamic: true }),
      header('t', 3, 'ascending'),
      header('t', 4, 'descending'),
    ]);
    expect(result.uncertain).toBe(2);
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([3, 4]);
  });

  it('collapses repeated observations and keeps unmapped rules explicitly unmapped', () => {
    const observation = header('t', 3, 'ascending');
    const repeated = run([observation, observation, header('t', 4, 'descending')]);
    expect(repeated.diagnostics).toHaveLength(2);
    const unmapped = run([
      header('t', 3, 'ascending', { rule: 'not-in-mapping' }),
      header('t', 4, 'descending'),
    ]);
    expect(unmapped.diagnostics).toMatchObject([
      { rule: 'not-in-mapping', mapping: 'unmapped', wcag: [] },
      { mapping: 'mapped', wcag: ['4.1.2'] },
    ]);
  });

  it('rejects malformed identities, roles, values and duplicate locations with conflicting data', () => {
    expect(() => run([header('t', 1, 'none', { role: 'button' as never })])).toThrow(
      'invalid normalized input',
    );
    expect(() => run([header('t', 1, 'invalid' as never)])).toThrow('invalid normalized input');
    expect(() => run([header('t', 1, 'ascending'), header('t', 1, 'descending')])).toThrow(
      'invalid normalized input',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { detectAriaSetPositionCollisions } from '../src/aria-set-position-collisions.js';

const provenance = { status: 'executed' as const, tool: 'access-lint', toolVersion: '2.1.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'access-lint',
      toolVersion: '2.1.0',
      rule: 'aria/posinset-unique',
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};
const member = (memberId: string, position: number, overrides: Record<string, unknown> = {}) => ({
  ownerId: 'list-a',
  memberId,
  levelId: 'root',
  position,
  complete: true,
  location: { path: 'src/list.tsx', line: memberId === 'member-a' ? 4 : 8 },
  ...overrides,
});
const run = (members: unknown) =>
  detectAriaSetPositionCollisions(provenance, mappings, 'aria/posinset-unique', members as never);

describe('ARIA set position collisions', () => {
  it('groups distinct visible members at one explicit position with stable mapped witnesses', () => {
    const result = run([member('member-b', 2), member('member-a', 2)]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['1.3.1'],
      evidenceLevel: 'static_tool',
      ownerId: 'list-a',
      levelId: 'root',
      position: 2,
      location: { path: 'src/list.tsx', line: 4 },
      witnesses: [
        { memberId: 'member-a', location: { path: 'src/list.tsx', line: 4 } },
        { memberId: 'member-b', location: { path: 'src/list.tsx', line: 8 } },
      ],
    });
  });

  it('allows gaps in virtualized positions and equal positions in sibling lists', () => {
    const result = run([
      member('one', 1),
      member('three', 3),
      member('other-one', 1, { ownerId: 'list-b' }),
      member('other-two', 1, { ownerId: 'list-b' }),
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ ownerId: 'list-b', position: 1 });
  });

  it('scopes positions by hierarchy level and ignores repeated observations of one member', () => {
    const result = run([
      member('same', 1),
      member('same', 1, { location: { path: 'src/duplicate.tsx', line: 9 } }),
      member('nested-a', 1, { levelId: 'child' }),
      member('nested-b', 1, { levelId: 'child' }),
      member('root-other', 1),
    ]);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map(({ levelId }) => levelId)).toEqual(['child', 'root']);
    expect(result.diagnostics[1]).toMatchObject({ levelId: 'root', position: 1 });
    expect(result.diagnostics[1]!.witnesses.map(({ memberId }) => memberId)).toEqual([
      'root-other',
      'same',
    ]);
  });

  it('reports unresolved ownership as inconclusive and retains incomplete set counts', () => {
    const result = run([
      member('unowned', 1, { ownerId: null }),
      member('a', 2, { complete: false }),
      member('b', 2, { complete: false }),
    ]);
    expect(result.inconclusive).toBe(1);
    expect(result.incompleteSets).toBe(1);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('keeps unmapped collisions explicitly unmapped', () => {
    const result = detectAriaSetPositionCollisions(
      provenance,
      { version: '2026.1', rules: [] },
      'aria/posinset-unique',
      [member('a', 1), member('b', 1)] as never,
    );
    expect(result.diagnostics[0]).toMatchObject({ mapping: 'unmapped', wcag: [] });
  });

  it('rejects malformed, sparse, oversized and invalidly located inputs', () => {
    expect(() => run([{ ...member('a', 0) }])).toThrow('invalid normalized input');
    expect(() => run([{ ...member('a', 1), complete: 'yes' }])).toThrow('invalid normalized input');
    expect(() => run([{ ...member('a', 1), levelId: '../level' }])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run([{ ...member('a', 1), location: { path: '../private.ts', line: 2 } }]),
    ).toThrow('invalid normalized input');
    const sparse = new Array(1);
    expect(() => run(sparse)).toThrow('invalid normalized input');
    expect(() => run(new Array(1001).fill(member('a', 1)))).toThrow('invalid normalized input');
  });
});

import { describe, expect, it } from 'vitest';
import {
  ARIA_RADIO_GROUP_SELECTION_VERSION,
  evaluateAriaRadioGroupSelection,
  type AriaControlNodeInput,
  type AriaRadioGroupInput,
  type AriaRadioGroupSelectionInput,
} from '../src/aria-radio-group-selection.js';

const loc = (path: string, line: number, column?: number) =>
  column === undefined ? { path, line } : { path, line, column };

const group = (
  id: string,
  memberIds: readonly string[],
  overrides: Partial<Omit<AriaRadioGroupInput, 'id' | 'memberIds'>> = {},
): AriaRadioGroupInput => ({
  id,
  location: loc('src/form.tsx', 10, 2),
  memberIds,
  membershipComplete: true,
  ...overrides,
});

const control = (
  id: string,
  groupId: string | null,
  checked: AriaControlNodeInput['checked'],
  overrides: Partial<Omit<AriaControlNodeInput, 'id' | 'groupId' | 'checked'>> = {},
): AriaControlNodeInput => ({
  id,
  role: 'radio',
  location: loc('src/form.tsx', 12, 4),
  checked,
  groupId,
  ...overrides,
});

const run = (input: AriaRadioGroupSelectionInput) => evaluateAriaRadioGroupSelection(input);

describe('ARIA radio group selection', () => {
  it('allows no selected member without requiring a default choice', () => {
    const result = run({
      groups: [group('billing-cycle', ['monthly', 'annual'])],
      controls: [
        control('monthly', 'billing-cycle', 'false', { location: loc('src/form.tsx', 12, 4) }),
        control('annual', 'billing-cycle', 'unset', { location: loc('src/form.tsx', 15, 4) }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ARIA_RADIO_GROUP_SELECTION_VERSION,
      status: 'complete',
      diagnostics: [],
      incompleteGroups: 0,
      ambiguousGroups: 0,
      unresolvedControls: 0,
      dynamicControls: 0,
      truncated: false,
      evidenceCeiling: 'static_tool',
    });
  });

  it('allows one selected member and changing the selected member across snapshots', () => {
    const first = run({
      groups: [group('tier', ['free', 'pro'])],
      controls: [
        control('free', 'tier', 'true', { location: loc('src/tier.tsx', 10, 4) }),
        control('pro', 'tier', 'false', { location: loc('src/tier.tsx', 11, 4) }),
      ],
    });
    const second = run({
      groups: [group('tier', ['free', 'pro'])],
      controls: [
        control('free', 'tier', 'false', { location: loc('src/tier.tsx', 10, 4) }),
        control('pro', 'tier', 'true', { location: loc('src/tier.tsx', 11, 4) }),
      ],
    });

    expect(first.status).toBe('complete');
    expect(first.diagnostics).toEqual([]);
    expect(second.status).toBe('complete');
    expect(second.diagnostics).toEqual([]);
  });

  it('reports all explicitly checked members when more than one radio is checked', () => {
    const result = run({
      groups: [
        group('tier', ['free', 'pro', 'enterprise'], { location: loc('src/tier.tsx', 5, 2) }),
      ],
      controls: [
        control('free', 'tier', 'true', { location: loc('src/tier.tsx', 12, 4) }),
        control('pro', 'tier', 'false', { location: loc('src/tier.tsx', 13, 4) }),
        control('enterprise', 'tier', 'true', { location: loc('src/tier.tsx', 14, 4) }),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ARIA_RADIO_GROUP_SELECTION_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'multiple_checked_radios',
          groupId: 'tier',
          location: { path: 'src/tier.tsx', line: 5, column: 2 },
          conflictingMembers: [
            { id: 'free', location: { path: 'src/tier.tsx', line: 12, column: 4 } },
            { id: 'enterprise', location: { path: 'src/tier.tsx', line: 14, column: 4 } },
          ],
          wcag: [],
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      incompleteGroups: 0,
      ambiguousGroups: 0,
      unresolvedControls: 0,
      dynamicControls: 0,
      truncated: false,
      evidenceCeiling: 'static_tool',
    });
  });

  it('keeps nested and adjacent groups separate', () => {
    const result = run({
      groups: [
        group('outer', ['outer-a', 'outer-b'], { location: loc('src/settings.tsx', 4, 2) }),
        group('nested', ['nested-a', 'nested-b'], {
          location: loc('src/settings.tsx', 10, 4),
          parentGroupId: 'outer',
        }),
        group('adjacent', ['adj-a', 'adj-b'], { location: loc('src/settings.tsx', 20, 2) }),
      ],
      controls: [
        control('outer-a', 'outer', 'true', { location: loc('src/settings.tsx', 5, 4) }),
        control('outer-b', 'outer', 'false', { location: loc('src/settings.tsx', 6, 4) }),
        control('nested-a', 'nested', 'true', { location: loc('src/settings.tsx', 11, 6) }),
        control('nested-b', 'nested', 'true', { location: loc('src/settings.tsx', 12, 6) }),
        control('adj-a', 'adjacent', 'true', { location: loc('src/settings.tsx', 21, 4) }),
        control('adj-b', 'adjacent', 'false', { location: loc('src/settings.tsx', 22, 4) }),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics.map((d) => d.groupId)).toEqual(['nested']);
    expect(result.diagnostics[0]?.conflictingMembers.map((m) => m.id)).toEqual([
      'nested-a',
      'nested-b',
    ]);
  });

  it('does not infer ownership from DOM proximity', () => {
    const result = run({
      groups: [group('g1', ['r1'], { location: loc('src/form.tsx', 10, 2) })],
      controls: [
        control('r1', 'g1', 'true', { location: loc('src/form.tsx', 11, 4) }),
        control('r2-nearby', null, 'true', { location: loc('src/form.tsx', 12, 4) }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.unresolvedControls).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks duplicate membership within a group as ambiguous and avoids double-counting', () => {
    const result = run({
      groups: [group('dup-group', ['r1', 'r1'])],
      controls: [control('r1', 'dup-group', 'true')],
    });

    expect(result.status).toBe('incomplete');
    expect(result.ambiguousGroups).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks cross-group duplicate membership as ambiguous for both groups', () => {
    const result = run({
      groups: [group('group-a', ['shared', 'a2']), group('group-b', ['shared', 'b2'])],
      controls: [
        control('shared', 'group-a', 'true', { location: loc('src/form.tsx', 1, 1) }),
        control('a2', 'group-a', 'true', { location: loc('src/form.tsx', 2, 1) }),
        control('b2', 'group-b', 'true', { location: loc('src/form.tsx', 3, 1) }),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.ambiguousGroups).toBe(2);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles incomplete ownership and incomplete group membership without claiming conflicts', () => {
    const result = run({
      groups: [
        group('incomplete-flag', ['a', 'b'], { membershipComplete: false }),
        group('missing-member', ['c', 'ghost']),
        group('null-owner', ['d', 'e']),
      ],
      controls: [
        control('a', 'incomplete-flag', 'true'),
        control('b', 'incomplete-flag', 'true'),
        control('c', 'missing-member', 'true'),
        control('d', 'null-owner', 'true'),
        control('e', null, 'true'),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.incompleteGroups).toBe(3);
    expect(result.unresolvedControls).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks a group incomplete when a radio is assigned to it but absent from memberIds', () => {
    const result = run({
      groups: [group('g1', ['a', 'b'])],
      controls: [
        control('a', 'g1', 'true'),
        control('b', 'g1', 'true'),
        control('unlisted', 'g1', 'false'),
      ],
    });

    expect(result.status).toBe('incomplete');
    expect(result.ambiguousGroups).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles dynamic checked values without guessing unselected state', () => {
    const singlePlusDynamic = run({
      groups: [group('g1', ['a', 'b'])],
      controls: [control('a', 'g1', 'true'), control('b', 'g1', 'dynamic')],
    });
    expect(singlePlusDynamic.status).toBe('incomplete');
    expect(singlePlusDynamic.dynamicControls).toBe(1);
    expect(singlePlusDynamic.diagnostics).toEqual([]);

    const twoCheckedPlusDynamic = run({
      groups: [group('g1', ['a', 'b', 'c'])],
      controls: [
        control('a', 'g1', 'true', { location: loc('src/form.tsx', 2, 1) }),
        control('b', 'g1', 'true', { location: loc('src/form.tsx', 3, 1) }),
        control('c', 'g1', 'dynamic', { location: loc('src/form.tsx', 4, 1) }),
      ],
    });
    expect(twoCheckedPlusDynamic.status).toBe('incomplete');
    expect(twoCheckedPlusDynamic.dynamicControls).toBe(1);
    expect(twoCheckedPlusDynamic.diagnostics).toHaveLength(1);
    expect(twoCheckedPlusDynamic.diagnostics[0]?.conflictingMembers.map((m) => m.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('ignores checkbox controls mixed with radio controls', () => {
    const noConflict = run({
      groups: [group('mixed', ['r1', 'cb1', 'cb2'])],
      controls: [
        control('r1', 'mixed', 'true', { location: loc('src/mix.tsx', 1, 1) }),
        control('cb1', 'mixed', 'true', { role: 'checkbox', location: loc('src/mix.tsx', 2, 1) }),
        control('cb2', 'mixed', 'dynamic', {
          role: 'checkbox',
          location: loc('src/mix.tsx', 3, 1),
        }),
      ],
    });

    expect(noConflict.status).toBe('complete');
    expect(noConflict.dynamicControls).toBe(0);
    expect(noConflict.diagnostics).toEqual([]);

    const withConflict = run({
      groups: [group('mixed', ['r1', 'cb1', 'r2'])],
      controls: [
        control('r1', 'mixed', 'true', { location: loc('src/mix.tsx', 1, 1) }),
        control('cb1', 'mixed', 'true', { role: 'checkbox', location: loc('src/mix.tsx', 2, 1) }),
        control('r2', 'mixed', 'true', { location: loc('src/mix.tsx', 3, 1) }),
      ],
    });

    expect(withConflict.status).toBe('complete');
    expect(withConflict.diagnostics[0]?.conflictingMembers.map((m) => m.id)).toEqual(['r1', 'r2']);
  });

  it('produces identical deterministically sorted diagnostics for reordered input', () => {
    const inputA: AriaRadioGroupSelectionInput = {
      groups: [
        group('z-group', ['z2', 'z1'], { location: loc('src/b.tsx', 10, 1) }),
        group('a-group', ['a2', 'a1'], { location: loc('src/a.tsx', 2, 1) }),
      ],
      controls: [
        control('z2', 'z-group', 'true', { location: loc('src/b.tsx', 12, 2) }),
        control('z1', 'z-group', 'true', { location: loc('src/b.tsx', 11, 2) }),
        control('a2', 'a-group', 'true', { location: loc('src/a.tsx', 10, 2) }),
        control('a1', 'a-group', 'true', { location: loc('src/a.tsx', 2, 2) }),
      ],
    };
    const inputB: AriaRadioGroupSelectionInput = {
      groups: [...inputA.groups].reverse().map((g) => ({
        ...g,
        memberIds: [...g.memberIds].reverse(),
      })),
      controls: [...inputA.controls].reverse(),
    };

    const resultA = run(inputA);
    const resultB = run(inputB);

    expect(resultA).toEqual(resultB);
    expect(resultA.diagnostics.map((d) => d.groupId)).toEqual(['a-group', 'z-group']);
    expect(resultA.diagnostics[0]?.conflictingMembers.map((m) => m.id)).toEqual(['a1', 'a2']);
    expect(resultA.diagnostics[1]?.conflictingMembers.map((m) => m.id)).toEqual(['z1', 'z2']);
  });

  it('rejects malformed data, invalid locations, parent cycles, and oversized inputs', () => {
    expect(() => run(null as unknown as AriaRadioGroupSelectionInput)).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run({
        groups: [group('g1', ['r1'])],
        controls: [control('r1', 'g1', 'invalid' as AriaControlNodeInput['checked'])],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: [group('g1', ['r1'], { location: loc('/abs/path.tsx', 1) })],
        controls: [control('r1', 'g1', 'true')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: [group('g1', ['r1'], { location: loc('../escape.tsx', 1) })],
        controls: [control('r1', 'g1', 'true')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: [group('g1', ['r1']), group('g1', ['r2'])],
        controls: [control('r1', 'g1', 'true'), control('r2', 'g1', 'false')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: [
          group('parent', [], { parentGroupId: 'child' }),
          group('child', [], { parentGroupId: 'parent' }),
        ],
        controls: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: [group('g1', ['r1'], { parentGroupId: 'missing' })],
        controls: [control('r1', 'g1', 'true')],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        groups: Array.from({ length: 1001 }, (_, i) => group(`g-${i}`, [])),
        controls: [],
      }),
    ).toThrow('invalid normalized input');
  });
});

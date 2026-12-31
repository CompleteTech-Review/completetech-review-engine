import { describe, expect, it } from 'vitest';
import { detectAriaCurrentSetConflicts } from '../src/aria-current-set-conflicts.js';

const base = {
  mapping: { version: 'wcag-map-1', wcag: ['2.4.8', '4.1.2'] },
  membershipComplete: true,
};
const member = (document: string, set: string, line: number, current: unknown) => ({
  document,
  set,
  location: { path: `${document}/nav.tsx`, line },
  current,
});
const absent = { kind: 'absent' } as const;
const current = (value: 'false' | 'page' | 'step' | 'location' | 'date' | 'time' | 'true') =>
  ({ kind: 'resolved', value }) as const;
const run = (observations: unknown[], overrides: Record<string, unknown> = {}) =>
  detectAriaCurrentSetConflicts({ ...base, observations, ...overrides } as never);

describe('ARIA current set conflicts', () => {
  it('retains mixed page and step current coordinates together with mapped Tier 0 evidence', () => {
    const result = run([
      member('doc', 'primary', 3, current('page')),
      member('doc', 'primary', 8, current('step')),
      member('doc', 'primary', 11, absent),
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'multiple_current',
        document: 'doc',
        set: 'primary',
        locations: [
          { path: 'doc/nav.tsx', line: 3 },
          { path: 'doc/nav.tsx', line: 8 },
        ],
        currentValues: ['page', 'step'],
        wcag: ['2.4.8', '4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.status).toBe('complete');
  });

  it('keeps same-named sets separate across documents and independent breadcrumbs', () => {
    const result = run([
      member('one', 'breadcrumb', 1, current('page')),
      member('one', 'local', 2, current('step')),
      member('two', 'breadcrumb', 3, current('page')),
      member('two', 'breadcrumb', 4, current('true')),
    ]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ document: 'two', set: 'breadcrumb' });
  });

  it('does not treat absent or false as current and deduplicates repeated observations', () => {
    const item = member('doc', 'steps', 2, current('step'));
    const result = run([
      member('doc', 'steps', 1, absent),
      member('doc', 'steps', 3, current('false')),
      item,
      item,
      member('doc', 'steps', 4, current('page')),
    ]);
    expect(result.diagnostics[0]?.locations).toEqual([
      { path: 'doc/nav.tsx', line: 2 },
      { path: 'doc/nav.tsx', line: 4 },
    ]);
    expect(result.diagnostics[0]?.currentValues).toEqual(['page', 'step']);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('preserves uncertainty for dynamic states and incomplete membership while reporting known conflicts', () => {
    const result = run(
      [
        member('doc', 'set', 1, current('page')),
        member('doc', 'set', 2, { kind: 'unresolved' }),
        member('doc', 'set', 3, current('step')),
      ],
      { membershipComplete: false },
    );
    expect(result.status).toBe('incomplete');
    expect(result.diagnostics.map(({ code }) => code).sort()).toEqual([
      'incomplete_evaluation',
      'multiple_current',
    ]);
    expect(result.diagnostics.find(({ code }) => code === 'incomplete_evaluation')).toMatchObject({
      currentValues: ['page', 'step', 'unresolved'],
    });
  });

  it('does not infer membership from proximity and is deterministic without mutating inputs', () => {
    const observations = [
      member('d', 'first', 30, current('page')),
      member('d', 'second', 31, current('step')),
    ];
    const before = structuredClone(observations);
    expect(run(observations)).toMatchObject({ diagnostics: [], status: 'complete' });
    expect(observations).toEqual(before);
  });

  it('rejects malformed and oversized normalized inputs', () => {
    for (const bad of [
      [member('../doc', 'set', 1, current('page'))],
      [member('doc', 'set', 0, current('page'))],
      [member('doc', 'set', 1, { kind: 'resolved', value: 'selected' })],
      new Array(1001).fill(member('doc', 'set', 1, absent)),
    ])
      expect(() => run(bad)).toThrow('invalid normalized input');
    expect(() => run([], { membershipComplete: 'yes' })).toThrow('invalid normalized input');
  });
});

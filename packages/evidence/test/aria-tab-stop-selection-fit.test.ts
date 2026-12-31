import { describe, expect, it } from 'vitest';
import {
  inspectAriaTabStopSelectionFit,
  type AriaTabStopTab,
} from '../src/aria-tab-stop-selection-fit.js';

const mapping = { version: 'wcag-2026.1', disagreement: ['2.1.1'] };
const tab = (
  id: string,
  selected: AriaTabStopTab['selected'],
  order: number | null,
  extra: Partial<AriaTabStopTab> = {},
): AriaTabStopTab => ({
  id,
  tablistId: 'list',
  role: 'tab',
  selected,
  enabled: 'true',
  focusability: 'focusable',
  sequentialFocusOrder: order,
  location: { path: 'src/tabs.tsx', line: id === 'a' ? 1 : 2 },
  ...extra,
});
const list = (
  tabs: readonly AriaTabStopTab[],
  extra: {
    id?: string;
    role?: string;
    activation?: 'automatic' | 'manual' | 'unknown';
    settled?: boolean;
    membershipComplete?: boolean;
  } = {},
) => {
  const id = extra.id ?? 'list';
  return {
    id,
    role: extra.role ?? 'tablist',
    activation: extra.activation ?? ('automatic' as const),
    settled: extra.settled ?? true,
    membershipComplete: extra.membershipComplete ?? true,
    location: { path: 'src/tabs.tsx', line: 1 },
    tabs: tabs.map((item) => ({ ...item, tablistId: id })),
  };
};
const doc = (id: string, tablists: ReturnType<typeof list>[], extra = {}) => ({
  id,
  complete: true,
  tablists,
  ...extra,
});
const inspect = (documents: ReturnType<typeof doc>[]) =>
  inspectAriaTabStopSelectionFit({ mapping, documents });

describe('ARIA tab stop and selection fit', () => {
  it('reports both tabs and locations when settled automatic selection differs from focus order', () => {
    const result = inspect([doc('one', [list([tab('a', 'false', 0), tab('b', 'true', 1)])])]);
    expect(result.results).toMatchObject([
      { status: 'disagreement', selectedTab: 'b', focusedTab: 'a' },
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'tab_selection_focus_order_disagreement',
      selectedLocation: { line: 2 },
      focusedLocation: { line: 1 },
      wcag: ['2.1.1'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('accepts a matching pair and ignores nested lists and duplicate IDs in separate documents', () => {
    const outer = list([tab('a', 'true', 0), tab('b', 'false', 1)]);
    const inner = list([tab('a', 'false', 0), tab('b', 'true', 1)], { id: 'nested' });
    const result = inspect([doc('same-id-one', [outer, inner]), doc('same-id-two', [outer])]);
    expect(result.results.map((item) => item.status)).toEqual([
      'matching',
      'disagreement',
      'matching',
    ]);
  });

  it('leaves manual, transient, ambiguous, incomplete and unresolved cases unknown', () => {
    const pair = [tab('a', 'true', 0), tab('b', 'false', 1)];
    const result = inspect([
      doc('cases', [
        list(pair, { id: 'manual', activation: 'manual' }),
        list(pair, { id: 'transient', settled: false }),
        list([tab('a', 'true', 0), tab('b', 'true', 1)], { id: 'ambiguous' }),
        list(pair, { id: 'incomplete', membershipComplete: false }),
        list([tab('a', 'true', 0), tab('b', 'false', 1, { enabled: 'unknown' })], {
          id: 'unresolved',
        }),
        list([tab('a', 'true', null), tab('b', 'false', 1)], { id: 'no-focus-evidence' }),
      ]),
    ]);
    expect(result.results.map((item) => [item.tablist, item.status, item.reason])).toEqual([
      ['ambiguous', 'unknown', 'ambiguous_selection'],
      ['incomplete', 'unknown', 'incomplete_membership'],
      ['manual', 'unknown', 'manual_activation'],
      ['no-focus-evidence', 'unknown', 'missing_focus_evidence'],
      ['transient', 'unknown', 'transient_state'],
      ['unresolved', 'unknown', 'unresolved_state'],
    ]);
    expect(result.observations).toEqual([]);
  });

  it('is deterministic across tab and tablist permutations', () => {
    const a = list([tab('a', 'false', 0), tab('b', 'true', 1)]);
    const b = list([tab('x', 'true', 1), tab('y', 'false', 0)], { id: 'second' });
    expect(inspect([doc('d', [a, b])])).toEqual(
      inspect([
        doc('d', [
          { ...b, tabs: [...b.tabs].reverse() },
          { ...a, tabs: [...a.tabs].reverse() },
        ]),
      ]),
    );
  });

  it('rejects malformed input and exact resource limit overflow', () => {
    const valid = doc('d', [list([tab('a', 'true', 0)])]);
    expect(() =>
      inspectAriaTabStopSelectionFit({
        mapping,
        documents: [{ ...valid, tablists: [list([tab('a', 'true', -1)])] }],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaTabStopSelectionFit({
        mapping,
        documents: Array.from({ length: 201 }, (_, i) => doc(String(i), [])),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaTabStopSelectionFit({
        mapping,
        documents: [
          doc('d', [list(Array.from({ length: 20_001 }, (_, i) => tab(String(i), 'false', i)))]),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectAriaTabStopSelectionFit({
        mapping: { version: 'v', disagreement: ['2.1.1', '2.1.1'] },
        documents: [],
      }),
    ).toThrow('invalid normalized input');
  });
});

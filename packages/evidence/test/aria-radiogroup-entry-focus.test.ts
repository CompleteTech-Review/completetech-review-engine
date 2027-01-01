import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaRadiogroupEntryFocus,
  type AriaRadiogroupRadio,
} from '../src/aria-radiogroup-entry-focus.js';

const mapping = { version: 'wcag-2026.1', disagreement: ['2.1.1', '2.4.3'] };
const radio = (
  id: string,
  checked: AriaRadiogroupRadio['checked'],
  order: number | null,
  extra: Partial<AriaRadiogroupRadio> = {},
): AriaRadiogroupRadio => ({
  id,
  groupId: 'g',
  role: 'radio',
  checked,
  enabled: 'true',
  focusability: 'focusable',
  sequentialFocusOrder: order,
  location: { path: 'src/form.tsx', line: id === 'a' ? 10 : 20 },
  ...extra,
});
const group = (radios: readonly AriaRadiogroupRadio[], extra: Record<string, unknown> = {}) => ({
  id: 'g',
  role: 'radiogroup',
  toolbar: 'false' as const,
  selectionModel: 'single' as const,
  rovingTabindex: 'true' as const,
  activeDescendant: 'absent' as const,
  settled: true,
  membership: 'complete' as const,
  location: { path: 'src/form.tsx', line: 8 },
  radios: radios.map((item) => ({ ...item, groupId: String(extra.id ?? 'g') })),
  ...extra,
});
const inspect = (groups: ReturnType<typeof group>[], complete = true) =>
  inspectAriaRadiogroupEntryFocus({
    mapping,
    documents: [{ id: 'doc', complete, groups }],
  });

describe('ARIA radiogroup entry focus', () => {
  it('reports checked and entry locations for a settled mismatch, regardless of input node order', () => {
    const result = inspect([group([radio('b', 'true', 8), radio('a', 'false', 3)])]);
    expect(result.results).toMatchObject([
      { status: 'disagreement', checkedRadio: 'b', entryRadio: 'a' },
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'radiogroup_checked_entry_focus_disagreement',
      checkedLocation: { line: 20 },
      entryLocation: { line: 10 },
      wcag: ['2.1.1', '2.4.3'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('matches the unique entry and keeps identical radio IDs group-local', () => {
    const result = inspect([
      group([radio('a', 'true', 5), radio('b', 'false', 9)]),
      group([radio('b', 'true', 2), radio('a', 'false', 7)], { id: 'nested' }),
    ]);
    expect(result.results.map((x) => x.status)).toEqual(['matching', 'matching']);
    expect(result.observations).toEqual([]);
  });

  it('keeps toolbar, active descendant, selection, membership and focus uncertainty separate', () => {
    const pair = [radio('a', 'true', 0), radio('b', 'false', 1)];
    const result = inspect([
      group(pair, { id: 'toolbar', toolbar: 'true' }),
      group(pair, { id: 'active', activeDescendant: 'present' }),
      group([radio('a', 'false', 0), radio('b', 'false', 1)], { id: 'none' }),
      group(pair, { id: 'incomplete', membership: 'incomplete' }),
      group(pair, { id: 'uncertain-membership', membership: 'uncertain' }),
      group(pair, { id: 'multiple', selectionModel: 'multiple' }),
      group([radio('a', 'true', null), radio('b', 'false', 1)], { id: 'focus-unknown' }),
      group([radio('a', 'true', 0), radio('b', 'false', 1)], { id: 'transient', settled: false }),
    ]);
    expect(result.results.map((x) => [x.group, x.status, x.reason])).toEqual([
      ['active', 'unknown', 'active_descendant_management'],
      ['focus-unknown', 'unknown', 'unknown_focus_state'],
      ['incomplete', 'unknown', 'incomplete_membership'],
      ['multiple', 'unknown', 'multiple_selection'],
      ['none', 'unknown', 'no_selection'],
      ['toolbar', 'unknown', 'toolbar_behavior'],
      ['transient', 'unknown', 'transient_state'],
      ['uncertain-membership', 'unknown', 'uncertain_membership'],
    ]);
    expect(result.observations).toEqual([]);
  });

  it('rejects unknown group membership semantics and tied entry positions', () => {
    expect(
      inspect([group([radio('a', 'true', 0), radio('b', 'false', 0)])]).results[0],
    ).toMatchObject({ status: 'unknown', reason: 'unknown_focus_state' });
    expect(
      inspect([
        group([radio('a', 'true', 0), radio('b', 'false', 1)], { rovingTabindex: 'unknown' }),
      ]).results[0],
    ).toMatchObject({ status: 'unknown', reason: 'unresolved_state' });
  });

  it('scores labeled matching and mismatching corpus cases one to one', () => {
    const path = fileURLToPath(
      new URL('../../../fixtures/evaluation/aria-radiogroup-entry-focus-v1.json', import.meta.url),
    );
    const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
      cases: {
        id: string;
        document: Parameters<typeof inspectAriaRadiogroupEntryFocus>[0]['documents'][number];
        expected: string;
        checkedRadio?: string;
        entryRadio?: string;
      }[];
    };
    expect(corpus.cases.map((c) => c.id)).toEqual(['matching', 'mismatch-reordered']);
    let tp = 0,
      fp = 0,
      fn = 0;
    for (const item of corpus.cases) {
      const result = inspectAriaRadiogroupEntryFocus({ mapping, documents: [item.document] });
      expect(result.results[0]?.status).toBe(item.expected);
      if (item.expected === 'disagreement') {
        const observed = result.observations[0];
        const exact =
          observed?.checkedRadio === item.checkedRadio &&
          observed?.entryRadio === item.entryRadio &&
          observed?.checkedLocation.line === 20 &&
          observed?.entryLocation.line === 10 &&
          observed?.wcag.join(',') === mapping.disagreement.join(',');
        if (exact) tp++;
        else {
          fp++;
          fn++;
        }
      } else if (result.observations.length) fp++;
    }
    expect({ tp, fp, fn }).toEqual({ tp: 1, fp: 0, fn: 0 });
  });
});

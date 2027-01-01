import { describe, expect, it } from 'vitest';
import {
  inspectAriaTablistSelectionCardinality,
  type AriaTablistSelectionGroup,
  type AriaTablistSelectionTab,
} from '../src/aria-tablist-selection-cardinality.js';

const mapping = { version: 'wcag-2026.1', multiple: ['4.1.2'], none: ['2.4.3'] };
const group = (
  id: string,
  treeScope: string,
  extra: Partial<AriaTablistSelectionGroup> = {},
): AriaTablistSelectionGroup => ({
  id,
  treeScope,
  role: 'tablist',
  multiSelect: 'false',
  stable: true,
  membershipComplete: true,
  location: { path: 'src/tabs.tsx', line: 1 },
  ...extra,
});
const tab = (
  id: string,
  ownerId: string,
  treeScope: string,
  selected: AriaTablistSelectionTab['selected'],
  line: number,
  extra: Partial<AriaTablistSelectionTab> = {},
): AriaTablistSelectionTab => ({
  id,
  ownerId,
  treeScope,
  role: 'tab',
  selected,
  location: { path: 'src/tabs.tsx', line },
  ...extra,
});
const doc = (
  id: string,
  groups: AriaTablistSelectionGroup[],
  tabs: AriaTablistSelectionTab[],
  complete = true,
) => ({
  id,
  complete,
  groups,
  tabs,
});
const inspect = (documents: ReturnType<typeof doc>[]) =>
  inspectAriaTablistSelectionCardinality({ mapping, documents });

describe('ARIA tablist selection cardinality', () => {
  it('flags multiple explicit selections and carries supplied mapping, locations and static evidence', () => {
    const result = inspect([
      doc(
        'd',
        [group('list', 'root')],
        [tab('a', 'list', 'root', 'true', 2), tab('b', 'list', 'root', 'true', 3)],
      ),
    ]);
    expect(result.results).toMatchObject([
      { status: 'contradiction', reason: 'multiple_selected', selectedTabs: ['a', 'b'] },
    ]);
    expect(result.observations[0]).toMatchObject({
      code: 'multiple_explicit_tab_selections',
      group: 'list',
      selectedTabs: [
        { id: 'a', location: { line: 2 } },
        { id: 'b', location: { line: 3 } },
      ],
      wcag: ['4.1.2'],
      mappingVersion: 'wcag-2026.1',
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
  });

  it('flags no selection only for a stable fully observed single-select group', () => {
    const result = inspect([
      doc(
        'd',
        [group('none', 'root'), group('busy', 'root', { stable: false })],
        [
          tab('a', 'none', 'root', 'false', 2),
          tab('b', 'none', 'root', 'false', 3),
          tab('c', 'busy', 'root', 'false', 4),
        ],
      ),
    ]);
    expect(result.results.map(({ group: id, status, reason }) => [id, status, reason])).toEqual([
      ['busy', 'inconclusive', 'unstable'],
      ['none', 'contradiction', 'none_selected'],
    ]);
    expect(result.observations).toMatchObject([
      { code: 'no_explicit_tab_selection', wcag: ['2.4.3'] },
    ]);
  });

  it('keeps same local IDs in distinct scopes independent and nested ownership direct', () => {
    const result = inspect([
      doc(
        'd',
        [group('list', 'one'), group('list', 'two'), group('nested', 'one')],
        [
          tab('a', 'list', 'one', 'true', 2),
          tab('a', 'list', 'two', 'false', 3),
          tab('nested-tab', 'nested', 'one', 'true', 4),
          tab('b', 'list', 'one', 'false', 5),
        ],
      ),
    ]);
    expect(
      result.results.map(({ treeScope, group: id, status }) => [treeScope, id, status]),
    ).toEqual([
      ['one', 'list', 'consistent'],
      ['one', 'nested', 'consistent'],
      ['two', 'list', 'contradiction'],
    ]);
  });

  it('skips multiselect groups and treats missing state or incomplete transitions as inconclusive', () => {
    const result = inspect([
      doc(
        'd',
        [
          group('multi', 'root', { multiSelect: 'true' }),
          group('missing', 'root'),
          group('partial', 'root', { membershipComplete: false }),
          group('transition', 'root', { stable: false }),
        ],
        [
          tab('a', 'multi', 'root', 'true', 2),
          tab('b', 'multi', 'root', 'true', 3),
          tab('a', 'missing', 'root', 'unknown', 4),
          tab('a', 'partial', 'root', 'false', 5),
          tab('a', 'transition', 'root', 'true', 6),
        ],
      ),
      doc(
        'partial-document',
        [group('doc-partial', 'root')],
        [tab('a', 'doc-partial', 'root', 'false', 7)],
        false,
      ),
    ]);
    expect(
      result.results.map(({ document, group: id, status, reason }) => [
        document,
        id,
        status,
        reason,
      ]),
    ).toEqual([
      ['d', 'missing', 'inconclusive', 'missing_selection_state'],
      ['d', 'multi', 'skipped', 'multiselect'],
      ['d', 'partial', 'inconclusive', 'incomplete_membership'],
      ['d', 'transition', 'inconclusive', 'unstable'],
      ['partial-document', 'doc-partial', 'inconclusive', 'incomplete_document'],
    ]);
    expect(result.observations).toEqual([]);
  });

  it('is deterministic across reordered groups and children', () => {
    const groups = [group('b', 'root'), group('a', 'root')];
    const tabs = [
      tab('z', 'a', 'root', 'false', 4),
      tab('y', 'a', 'root', 'true', 3),
      tab('x', 'b', 'root', 'true', 2),
    ];
    expect(inspect([doc('d', groups, tabs)])).toEqual(
      inspect([doc('d', [...groups].reverse(), [...tabs].reverse())]),
    );
  });
});

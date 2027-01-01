import { describe, expect, it } from 'vitest';
import {
  evaluateAriaRovingFocusGroups,
  type AriaRovingFocusItem,
} from '../src/aria-roving-focus-groups.js';

const provenance = { status: 'executed' as const, tool: 'accessfirst', toolVersion: '2.0.0' };
const mappings = {
  version: 'aria-contracts-2026.1',
  rules: [
    {
      tool: 'accessfirst',
      toolVersion: '2.0.0',
      rule: 'multiple-tab-stops',
      findingType: 'aria' as const,
      wcag: ['2.4.3'],
    },
    {
      tool: 'accessfirst',
      toolVersion: '2.0.0',
      rule: 'no-reachable-stop',
      findingType: 'aria' as const,
      wcag: ['2.4.3'],
    },
  ],
};
const widget = (
  id: string,
  pattern: 'roving-tabindex' | 'aria-activedescendant' | 'other' = 'roving-tabindex',
) => ({ id, pattern });
const item = (
  path: string,
  line: number,
  memberships: string[],
  extra: Partial<AriaRovingFocusItem> = {},
): AriaRovingFocusItem => ({
  memberships,
  state: 'open',
  enabled: true,
  eligible: true,
  tabStop: false,
  membershipComplete: true,
  focusabilityComplete: true,
  location: { path, line, column: 2 },
  ...extra,
});
const run = (widgets: ReturnType<typeof widget>[], items: AriaRovingFocusItem[]) =>
  evaluateAriaRovingFocusGroups(provenance, mappings, widgets, items);

describe('ARIA roving focus groups', () => {
  it('reports multiple enabled tab stops and preserves precise element sites and mapping version', () => {
    const result = run(
      [widget('menu')],
      [
        item('src/menu.tsx', 4, ['menu'], { tabStop: true }),
        item('src/menu.tsx', 9, ['menu'], { tabStop: true }),
      ],
    );
    expect(result).toMatchObject({
      mappingVersion: 'aria-contracts-2026.1',
      evidenceCeiling: 'static_tool',
    });
    expect(
      result.diagnostics.map(({ rule, location, mapping, wcag }) => [
        rule,
        location.line,
        mapping,
        wcag,
      ]),
    ).toEqual([
      ['multiple-tab-stops', 4, 'mapped', ['2.4.3']],
      ['multiple-tab-stops', 9, 'mapped', ['2.4.3']],
    ]);
  });

  it('reports no reachable stop only for complete eligible membership and focusability', () => {
    const complete = run(
      [widget('list')],
      [item('src/list.tsx', 3, ['list']), item('src/list.tsx', 8, ['list'], { enabled: false })],
    );
    expect(complete.diagnostics.map(({ rule }) => rule)).toEqual(['no-reachable-stop']);
    const incomplete = run(
      [widget('list')],
      [item('src/list.tsx', 3, ['list'], { membershipComplete: false })],
    );
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.incompleteGroups).toBe(1);
  });

  it('honors supplied eligibility, disabled items, and valid focus transfer between states', () => {
    const result = run(
      [widget('tree')],
      [
        item('src/tree.tsx', 2, ['tree'], { state: 'collapsed', tabStop: true }),
        item('src/tree.tsx', 5, ['tree'], { state: 'expanded', tabStop: true }),
        item('src/tree.tsx', 7, ['tree'], { enabled: false, tabStop: false }),
        item('src/tree.tsx', 9, ['tree'], { eligible: false, tabStop: false }),
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('keeps nested widgets and independent rendered states separate', () => {
    const result = run(
      [widget('outer'), widget('inner')],
      [
        item('src/nested.tsx', 2, ['outer'], { tabStop: true }),
        item('src/nested.tsx', 3, ['outer'], { tabStop: true, state: 'closed' }),
        item('src/nested.tsx', 4, ['inner'], { tabStop: true }),
        item('src/nested.tsx', 5, ['inner'], { tabStop: true, state: 'closed' }),
      ],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('deduplicates repeated memberships and ignores widgets with other focus patterns', () => {
    const result = run(
      [widget('roving'), widget('active', 'aria-activedescendant'), widget('custom', 'other')],
      [
        item('src/widgets.tsx', 2, ['roving', 'roving'], { tabStop: true }),
        item('src/widgets.tsx', 3, ['roving'], { tabStop: true }),
        item('src/widgets.tsx', 4, ['active'], { tabStop: true }),
        item('src/widgets.tsx', 5, ['custom']),
      ],
    );
    expect(result.diagnostics.map(({ rule, location }) => [rule, location.line])).toEqual([
      ['multiple-tab-stops', 2],
      ['multiple-tab-stops', 3],
    ]);
  });
});

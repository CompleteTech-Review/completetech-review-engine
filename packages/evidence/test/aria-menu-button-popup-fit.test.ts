import { describe, expect, it } from 'vitest';
import {
  ARIA_MENU_BUTTON_POPUP_FIT_RULE,
  inspectAriaMenuButtonPopupFit,
  type AriaMenuButtonPopupDocument,
  type AriaMenuButtonPopupNode,
} from '../src/aria-menu-button-popup-fit.js';

const node = (
  line: number,
  extra: Omit<AriaMenuButtonPopupNode, 'location'>,
): AriaMenuButtonPopupNode => ({ location: { path: 'src/menu.tsx', line }, ...extra });
const doc = (
  nodes: readonly AriaMenuButtonPopupNode[],
  extra: Partial<AriaMenuButtonPopupDocument> = {},
): AriaMenuButtonPopupDocument => ({
  id: 'app',
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});
const trigger = (line = 4, scope = 'menu-a', popup = 'true') =>
  node(line, {
    treeScope: 'doc',
    componentScope: scope,
    role: 'button',
    ariaHaspopup: popup,
    ariaControls: 'popup',
  });
const popup = (line = 10, scope = 'menu-a', role = 'menu') =>
  node(line, { treeScope: 'doc', componentScope: scope, id: 'popup', role });
const changes = (line: number) => [{ path: 'src/menu.tsx', lines: [{ start: line, end: line }] }];

describe('ARIA menu button popup fit', () => {
  it('finds a changed incompatible popup role with an unchanged trigger and maps static evidence', () => {
    const report = inspectAriaMenuButtonPopupFit(
      {
        base: [doc([trigger(), popup(10, 'menu-a', 'menu')])],
        head: [doc([trigger(), popup(10, 'menu-a', 'listbox')])],
        changedFiles: changes(10),
      },
      { status: 'executed', tool: 'eslint-plugin-jsx-a11y', toolVersion: '6.10.0' },
      {
        version: '2027.1',
        rules: [
          {
            tool: 'eslint-plugin-jsx-a11y',
            toolVersion: '6.10.0',
            rule: ARIA_MENU_BUTTON_POPUP_FIT_RULE,
            findingType: 'aria',
            wcag: ['4.1.2'],
          },
        ],
      },
    );
    expect(report.results).toMatchObject([
      { status: 'mismatch', actualRole: 'listbox', changed: true },
    ]);
    expect(report.observations).toEqual([
      { rule: ARIA_MENU_BUTTON_POPUP_FIT_RULE, location: { path: 'src/menu.tsx', line: 10 } },
    ]);
    expect(report.diagnostics).toMatchObject([
      {
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
        mapping: 'mapped',
      },
    ]);
  });

  it('resolves identical IDs only within the explicit component scope', () => {
    const report = inspectAriaMenuButtonPopupFit({
      base: [],
      head: [
        doc([trigger(4, 'first'), popup(10, 'second', 'listbox'), popup(11, 'first', 'menu')]),
      ],
      changedFiles: changes(10),
    });
    expect(report.results).toMatchObject([{ status: 'match', actualRole: 'menu', changed: false }]);
  });

  it('accepts both true and menu as menu declarations and keeps unsupported tokens inconclusive', () => {
    const report = inspectAriaMenuButtonPopupFit({
      base: [],
      head: [
        doc([
          trigger(4, 'a', 'true'),
          popup(10, 'a'),
          trigger(14, 'b', 'menu'),
          popup(20, 'b'),
          trigger(24, 'c', 'dialog'),
          popup(30, 'c'),
        ]),
      ],
      changedFiles: changes(30),
    });
    expect(report.results.map(({ status, reason }) => [status, reason])).toEqual([
      ['match', undefined],
      ['match', undefined],
      ['inconclusive', 'unsupported-token'],
    ]);
    expect(report.observations).toEqual([]);
  });

  it('retains uncertainty for dynamic values, ambiguous targets, and incomplete scopes', () => {
    const report = inspectAriaMenuButtonPopupFit({
      base: [],
      head: [
        doc([trigger(4, 'dynamic'), popup(10, 'dynamic', 'listbox')], {
          id: 'dynamic-doc',
          dynamicContent: true,
        }),
        doc([trigger(14, 'ambiguous'), popup(20, 'ambiguous'), popup(21, 'ambiguous', 'listbox')], {
          id: 'ambiguous-doc',
        }),
        doc([trigger(24, 'partial'), popup(30, 'partial', 'listbox')], {
          id: 'partial-doc',
          complete: false,
        }),
      ],
      changedFiles: changes(30),
    });
    expect(report.results.map(({ status, reason }) => [status, reason])).toEqual([
      ['inconclusive', 'ambiguous-target'],
      ['inconclusive', 'dynamic-value'],
      ['inconclusive', 'incomplete-scope'],
    ]);
    expect(report.observations).toEqual([]);
  });

  it('does not report a mismatch after the head popup role is corrected', () => {
    const report = inspectAriaMenuButtonPopupFit({
      base: [doc([trigger(), popup(10, 'menu-a', 'listbox')])],
      head: [doc([trigger(), popup(10, 'menu-a', 'menu')])],
      changedFiles: changes(10),
    });
    expect(report.results).toMatchObject([{ status: 'match', changed: false }]);
    expect(report.observations).toEqual([]);
  });
});

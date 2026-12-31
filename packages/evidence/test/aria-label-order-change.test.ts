import { describe, expect, it } from 'vitest';
import {
  detectAriaLabelOrderChanges,
  type AriaLabelOrderDocument,
  type AriaLabelOrderNode,
} from '../src/aria-label-order-change.js';

const node = (path: string, line: number, extra: Omit<AriaLabelOrderNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaLabelOrderNode[],
  extra: Partial<Pick<AriaLabelOrderDocument, 'complete' | 'dynamicContent'>> = {},
): AriaLabelOrderDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA aria-labelledby order change detection', () => {
  it('detects a two-label swap while preserving both orders and source locations', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('checkout', [
            node('src/checkout.tsx', 12, {
              treeScope: 'main',
              sourceId: 'pay-button',
              ariaLabelledby: 'action amount',
            }),
            node('src/checkout.tsx', 3, { treeScope: 'main', id: 'action' }),
            node('src/checkout.tsx', 5, { treeScope: 'main', id: 'amount' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('checkout', [
            node('src/checkout.tsx', 18, {
              treeScope: 'main',
              sourceId: 'pay-button',
              ariaLabelledby: 'amount action',
            }),
            node('src/checkout.tsx', 3, { treeScope: 'main', id: 'action' }),
            node('src/checkout.tsx', 5, { treeScope: 'main', id: 'amount' }),
          ]),
        ],
      },
    });

    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.indeterminate).toEqual([]);
    expect(report.unpairedSources).toEqual([]);
    expect(report.reordered).toEqual([
      {
        sourceId: 'pay-button',
        status: 'reordered',
        impact: 'potential_naming_change',
        before: {
          document: 'checkout',
          treeScope: 'main',
          location: { path: 'src/checkout.tsx', line: 12 },
          tokens: ['action', 'amount'],
        },
        after: {
          document: 'checkout',
          treeScope: 'main',
          location: { path: 'src/checkout.tsx', line: 18 },
          tokens: ['amount', 'action'],
        },
        addedTargets: [],
        removedTargets: [],
        missingTargets: [],
      },
    ]);
  });

  it('isolates identical IDs across different tree scopes and flags scope changes as indeterminate', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('page', [
            node('src/a.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-control',
              ariaLabelledby: 'first second',
            }),
            node('src/a.tsx', 1, { treeScope: 'light', id: 'first' }),
            node('src/a.tsx', 2, { treeScope: 'light', id: 'second' }),
            node('src/b.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-control',
              ariaLabelledby: 'first second',
            }),
            node('src/b.tsx', 1, { treeScope: 'shadow', id: 'first' }),
            node('src/b.tsx', 2, { treeScope: 'shadow', id: 'second' }),
            node('src/c.tsx', 5, {
              treeScope: 'light',
              sourceId: 'moved-control',
              ariaLabelledby: 'first second',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/a.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-control',
              ariaLabelledby: 'first second',
            }),
            node('src/a.tsx', 1, { treeScope: 'light', id: 'first' }),
            node('src/a.tsx', 2, { treeScope: 'light', id: 'second' }),
            node('src/b.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-control',
              ariaLabelledby: 'second first',
            }),
            node('src/b.tsx', 1, { treeScope: 'shadow', id: 'first' }),
            node('src/b.tsx', 2, { treeScope: 'shadow', id: 'second' }),
            node('src/c.tsx', 5, {
              treeScope: 'shadow',
              sourceId: 'moved-control',
              ariaLabelledby: 'second first',
            }),
          ]),
        ],
      },
    });

    expect(report.results.find((r) => r.sourceId === 'light-control')?.status).toBe('unchanged');
    expect(report.reordered.map((r) => r.sourceId)).toEqual(['shadow-control']);
    expect(report.indeterminate).toEqual([
      expect.objectContaining({
        sourceId: 'moved-control',
        status: 'indeterminate',
        impact: 'none',
        reason: 'scope_changed',
      }),
    ]);
  });

  it('ignores shifted line numbers and whitespace-only edits', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('form', [
            {
              location: { path: 'src/form.tsx', line: 10, column: 4 },
              treeScope: 'root',
              sourceId: 'field',
              ariaLabelledby: 'prefix suffix',
            },
            node('src/form.tsx', 1, { treeScope: 'root', id: 'prefix' }),
            node('src/form.tsx', 2, { treeScope: 'root', id: 'suffix' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            {
              location: { path: 'src/form.tsx', line: 42, column: 9 },
              treeScope: 'root',
              sourceId: 'field',
              ariaLabelledby: '  prefix\n\t\fsuffix\r  ',
            },
            node('src/form.tsx', 20, { treeScope: 'root', id: 'prefix' }),
            node('src/form.tsx', 21, { treeScope: 'root', id: 'suffix' }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate).toEqual([]);
    expect(report.results).toEqual([
      {
        sourceId: 'field',
        status: 'unchanged',
        impact: 'none',
        before: {
          document: 'form',
          treeScope: 'root',
          location: { path: 'src/form.tsx', line: 10, column: 4 },
          tokens: ['prefix', 'suffix'],
        },
        after: {
          document: 'form',
          treeScope: 'root',
          location: { path: 'src/form.tsx', line: 42, column: 9 },
          tokens: ['prefix', 'suffix'],
        },
        addedTargets: [],
        removedTargets: [],
        missingTargets: [],
      },
    ]);
  });

  it('distinguishes added or missing targets from a pure reorder', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'added-case',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'missing-case',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 5, { treeScope: 'root', id: 'c' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'added-case',
              ariaLabelledby: 'b c a',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'missing-case',
              ariaLabelledby: 'absent a',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 5, { treeScope: 'root', id: 'c' }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.results.find((r) => r.sourceId === 'added-case')).toMatchObject({
      status: 'target_set_changed',
      impact: 'none',
      addedTargets: ['c'],
      removedTargets: [],
      missingTargets: [],
    });
    expect(report.results.find((r) => r.sourceId === 'missing-case')).toMatchObject({
      status: 'target_missing',
      impact: 'none',
      missingTargets: ['absent'],
    });
  });

  it('marks repeated tokens and duplicate target IDs as indeterminate', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'repeated-token',
              ariaLabelledby: 'a b a',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'duplicate-id',
              ariaLabelledby: 'dup b',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 5, { treeScope: 'root', id: 'dup' }),
            node('src/page.tsx', 6, { treeScope: 'root', id: 'dup' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'repeated-token',
              ariaLabelledby: 'b a a',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'duplicate-id',
              ariaLabelledby: 'b dup',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 5, { treeScope: 'root', id: 'dup' }),
            node('src/page.tsx', 6, { treeScope: 'root', id: 'dup' }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate.map((r) => [r.sourceId, r.reason])).toEqual([
      ['duplicate-id', 'ambiguous_target'],
      ['repeated-token', 'repeated_token'],
    ]);
  });

  it('marks dynamic content and incomplete inventories as indeterminate', () => {
    const baseNodes = [
      node('src/page.tsx', 1, {
        treeScope: 'root',
        sourceId: 'host',
        ariaLabelledby: 'first second',
      }),
      node('src/page.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/page.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];
    const swappedNodes = [
      node('src/page.tsx', 1, {
        treeScope: 'root',
        sourceId: 'host',
        ariaLabelledby: 'second first',
      }),
      node('src/page.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/page.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];

    const incomplete = detectAriaLabelOrderChanges({
      before: { documents: [doc('page', baseNodes, { complete: false })] },
      after: { documents: [doc('page', swappedNodes, { complete: true })] },
    });
    expect(incomplete.reordered).toEqual([]);
    expect(incomplete.indeterminate[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'incomplete_inventory',
    });

    const dynamic = detectAriaLabelOrderChanges({
      before: { documents: [doc('page', baseNodes, { dynamicContent: false })] },
      after: { documents: [doc('page', swappedNodes, { dynamicContent: true })] },
    });
    expect(dynamic.reordered).toEqual([]);
    expect(dynamic.indeterminate[0]).toMatchObject({
      status: 'indeterminate',
      reason: 'dynamic_content',
    });
  });

  it('ignores aria-describedby tokens when aligning aria-labelledby sequences', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('dialog', [
            node('src/dialog.tsx', 1, {
              treeScope: 'root',
              sourceId: 'dialog',
              ariaLabelledby: 'title subtitle',
              ariaDescribedby: 'help note',
            }),
            node('src/dialog.tsx', 2, { treeScope: 'root', id: 'title' }),
            node('src/dialog.tsx', 3, { treeScope: 'root', id: 'subtitle' }),
            node('src/dialog.tsx', 4, { treeScope: 'root', id: 'help' }),
            node('src/dialog.tsx', 5, { treeScope: 'root', id: 'note' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('dialog', [
            node('src/dialog.tsx', 1, {
              treeScope: 'root',
              sourceId: 'dialog',
              ariaLabelledby: 'subtitle title',
              ariaDescribedby: 'note help',
            }),
            node('src/dialog.tsx', 2, { treeScope: 'root', id: 'title' }),
            node('src/dialog.tsx', 3, { treeScope: 'root', id: 'subtitle' }),
            node('src/dialog.tsx', 4, { treeScope: 'root', id: 'help' }),
            node('src/dialog.tsx', 5, { treeScope: 'root', id: 'note' }),
          ]),
        ],
      },
    });

    expect(report.reordered[0]).toMatchObject({
      sourceId: 'dialog',
      before: { tokens: ['title', 'subtitle'] },
      after: { tokens: ['subtitle', 'title'] },
    });
  });

  it('reports unpaired sources and rejects missing or duplicate source identities', () => {
    const report = detectAriaLabelOrderChanges({
      before: {
        documents: [
          doc('page', [
            node('src/a.tsx', 1, {
              treeScope: 'root',
              sourceId: 'only-before',
              ariaLabelledby: 'title',
            }),
            node('src/a.tsx', 2, { treeScope: 'root', id: 'title' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/a.tsx', 3, {
              treeScope: 'root',
              sourceId: 'only-after',
              ariaLabelledby: 'title',
            }),
            node('src/a.tsx', 4, { treeScope: 'root', id: 'title' }),
          ]),
        ],
      },
    });

    expect(report.results).toEqual([]);
    expect(report.unpairedSources.map((entry) => [entry.sourceId, entry.side])).toEqual([
      ['only-after', 'after'],
      ['only-before', 'before'],
    ]);

    expect(() =>
      detectAriaLabelOrderChanges({
        before: {
          documents: [
            doc('page', [node('src/a.tsx', 1, { treeScope: 'root', ariaLabelledby: 'title' })]),
          ],
        },
        after: { documents: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectAriaLabelOrderChanges({
        before: {
          documents: [
            doc('page', [
              node('src/a.tsx', 1, {
                treeScope: 'root',
                sourceId: 'dup',
                ariaLabelledby: 'title',
              }),
              node('src/a.tsx', 2, {
                treeScope: 'root',
                sourceId: 'dup',
                ariaLabelledby: 'title',
              }),
            ]),
          ],
        },
        after: { documents: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});

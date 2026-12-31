import { describe, expect, it } from 'vitest';
import {
  ARIA_LABEL_MEMBERSHIP_LOSS_VERSION,
  detectAriaLabelMembershipLoss,
  type AriaLabelMembershipLossDocument,
  type AriaLabelMembershipLossNode,
} from '../src/aria-label-membership-loss.js';

const node = (
  path: string,
  line: number,
  extra: Omit<AriaLabelMembershipLossNode, 'location'>,
  column?: number,
): AriaLabelMembershipLossNode => ({
  location: column === undefined ? { path, line } : { path, line, column },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaLabelMembershipLossNode[],
  extra: Partial<Pick<AriaLabelMembershipLossDocument, 'complete' | 'dynamicContent'>> = {},
): AriaLabelMembershipLossDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA aria-labelledby membership loss detection', () => {
  it('reports lost unique resolved targets and their prior locations once per host when another survives', () => {
    const report = detectAriaLabelMembershipLoss({
      before: {
        documents: [
          doc('checkout', [
            node(
              'src/checkout.tsx',
              12,
              {
                treeScope: 'main',
                sourceId: 'pay-button',
                ariaLabelledby: 'action amount currency',
              },
              4,
            ),
            node('src/checkout.tsx', 3, { treeScope: 'main', id: 'action' }, 2),
            node('src/checkout.tsx', 5, { treeScope: 'main', id: 'amount' }, 2),
            node('src/checkout.tsx', 7, { treeScope: 'main', id: 'currency' }, 2),
          ]),
        ],
      },
      after: {
        documents: [
          doc('checkout', [
            node(
              'src/checkout.tsx',
              18,
              {
                treeScope: 'main',
                sourceId: 'pay-button',
                ariaLabelledby: 'action',
              },
              4,
            ),
            node('src/checkout.tsx', 3, { treeScope: 'main', id: 'action' }, 2),
            node('src/checkout.tsx', 5, { treeScope: 'main', id: 'amount' }, 2),
            node('src/checkout.tsx', 7, { treeScope: 'main', id: 'currency' }, 2),
          ]),
        ],
      },
    });

    expect(report.validatorVersion).toBe(ARIA_LABEL_MEMBERSHIP_LOSS_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.uncertain).toEqual([]);
    expect(report.unpairedSources).toEqual([]);
    expect(report.lost).toHaveLength(1);
    expect(report.lost).toEqual([
      {
        sourceId: 'pay-button',
        status: 'membership_lost',
        impact: 'potential_naming_change',
        before: {
          document: 'checkout',
          treeScope: 'main',
          location: { path: 'src/checkout.tsx', line: 12, column: 4 },
          tokens: ['action', 'amount', 'currency'],
        },
        after: {
          document: 'checkout',
          treeScope: 'main',
          location: { path: 'src/checkout.tsx', line: 18, column: 4 },
          tokens: ['action'],
        },
        lostTargets: [
          { id: 'amount', location: { path: 'src/checkout.tsx', line: 5, column: 2 } },
          { id: 'currency', location: { path: 'src/checkout.tsx', line: 7, column: 2 } },
        ],
        survivingTargets: ['action'],
        addedTargets: [],
      },
    ]);
  });

  it('handles two hosts sharing one label independently and reports loss once per affected host', () => {
    const sharedBefore = [
      doc('page', [
        node('src/form.tsx', 10, {
          treeScope: 'root',
          sourceId: 'host-a',
          ariaLabelledby: 'shared detail-a',
        }),
        node('src/form.tsx', 11, {
          treeScope: 'root',
          sourceId: 'host-b',
          ariaLabelledby: 'shared detail-b',
        }),
        node('src/form.tsx', 2, { treeScope: 'root', id: 'shared' }),
        node('src/form.tsx', 3, { treeScope: 'root', id: 'detail-a' }),
        node('src/form.tsx', 4, { treeScope: 'root', id: 'detail-b' }),
      ]),
    ];

    const oneHostDropped = detectAriaLabelMembershipLoss({
      before: { documents: sharedBefore },
      after: {
        documents: [
          doc('page', [
            node('src/form.tsx', 10, {
              treeScope: 'root',
              sourceId: 'host-a',
              ariaLabelledby: 'detail-a',
            }),
            node('src/form.tsx', 11, {
              treeScope: 'root',
              sourceId: 'host-b',
              ariaLabelledby: 'shared detail-b',
            }),
            node('src/form.tsx', 2, { treeScope: 'root', id: 'shared' }),
            node('src/form.tsx', 3, { treeScope: 'root', id: 'detail-a' }),
            node('src/form.tsx', 4, { treeScope: 'root', id: 'detail-b' }),
          ]),
        ],
      },
    });

    expect(oneHostDropped.lost.map((entry) => entry.sourceId)).toEqual(['host-a']);
    expect(oneHostDropped.lost[0]?.lostTargets).toEqual([
      { id: 'shared', location: { path: 'src/form.tsx', line: 2 } },
    ]);
    expect(oneHostDropped.results.find((entry) => entry.sourceId === 'host-b')?.status).toBe(
      'unchanged',
    );

    const bothHostsDropped = detectAriaLabelMembershipLoss({
      before: { documents: sharedBefore },
      after: {
        documents: [
          doc('page', [
            node('src/form.tsx', 10, {
              treeScope: 'root',
              sourceId: 'host-a',
              ariaLabelledby: 'detail-a',
            }),
            node('src/form.tsx', 11, {
              treeScope: 'root',
              sourceId: 'host-b',
              ariaLabelledby: 'detail-b',
            }),
            node('src/form.tsx', 2, { treeScope: 'root', id: 'shared' }),
            node('src/form.tsx', 3, { treeScope: 'root', id: 'detail-a' }),
            node('src/form.tsx', 4, { treeScope: 'root', id: 'detail-b' }),
          ]),
        ],
      },
    });

    expect(bothHostsDropped.lost.map((entry) => entry.sourceId)).toEqual(['host-a', 'host-b']);
    expect(bothHostsDropped.lost.map((entry) => entry.lostTargets)).toEqual([
      [{ id: 'shared', location: { path: 'src/form.tsx', line: 2 } }],
      [{ id: 'shared', location: { path: 'src/form.tsx', line: 2 } }],
    ]);
  });

  it('distinguishes additions and pure reorders from membership loss', () => {
    const report = detectAriaLabelMembershipLoss({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'added-only',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'reordered-only',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              sourceId: 'replaced-with-survivor',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              sourceId: 'all-replaced',
              ariaLabelledby: 'a',
            }),
            node('src/page.tsx', 10, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 11, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 12, { treeScope: 'root', id: 'c' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'added-only',
              ariaLabelledby: 'a b c',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'reordered-only',
              ariaLabelledby: 'b a',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              sourceId: 'replaced-with-survivor',
              ariaLabelledby: 'a c',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              sourceId: 'all-replaced',
              ariaLabelledby: 'c',
            }),
            node('src/page.tsx', 10, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 11, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 12, { treeScope: 'root', id: 'c' }),
          ]),
        ],
      },
    });

    expect(report.uncertain).toEqual([]);
    expect(report.results.find((r) => r.sourceId === 'added-only')).toMatchObject({
      status: 'added_only',
      impact: 'none',
      lostTargets: [],
      survivingTargets: ['a', 'b'],
      addedTargets: ['c'],
    });
    expect(report.results.find((r) => r.sourceId === 'reordered-only')).toMatchObject({
      status: 'reordered',
      impact: 'none',
      lostTargets: [],
      survivingTargets: ['a', 'b'],
      addedTargets: [],
    });
    expect(report.results.find((r) => r.sourceId === 'replaced-with-survivor')).toMatchObject({
      status: 'membership_lost',
      impact: 'potential_naming_change',
      lostTargets: [{ id: 'b', location: { path: 'src/page.tsx', line: 11 } }],
      survivingTargets: ['a'],
      addedTargets: ['c'],
    });
    expect(report.results.find((r) => r.sourceId === 'all-replaced')).toMatchObject({
      status: 'no_surviving_target',
      impact: 'none',
      lostTargets: [{ id: 'a', location: { path: 'src/page.tsx', line: 10 } }],
      survivingTargets: [],
      addedTargets: ['c'],
    });
    expect(report.lost.map((r) => r.sourceId)).toEqual(['replaced-with-survivor']);
  });

  it('isolates identical IDs across tree scopes and marks scope changes as uncertain', () => {
    const report = detectAriaLabelMembershipLoss({
      before: {
        documents: [
          doc('page', [
            node('src/light.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-host',
              ariaLabelledby: 'first second',
            }),
            node('src/light.tsx', 1, { treeScope: 'light', id: 'first' }),
            node('src/light.tsx', 2, { treeScope: 'light', id: 'second' }),
            node('src/shadow.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-host',
              ariaLabelledby: 'first second',
            }),
            node('src/shadow.tsx', 20, { treeScope: 'shadow', id: 'first' }),
            node('src/shadow.tsx', 21, { treeScope: 'shadow', id: 'second' }),
            node('src/move.tsx', 5, {
              treeScope: 'light',
              sourceId: 'moved-host',
              ariaLabelledby: 'first second',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/light.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-host',
              ariaLabelledby: 'first second',
            }),
            node('src/light.tsx', 1, { treeScope: 'light', id: 'first' }),
            node('src/light.tsx', 2, { treeScope: 'light', id: 'second' }),
            node('src/shadow.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-host',
              ariaLabelledby: 'first',
            }),
            node('src/shadow.tsx', 20, { treeScope: 'shadow', id: 'first' }),
            node('src/shadow.tsx', 21, { treeScope: 'shadow', id: 'second' }),
            node('src/move.tsx', 5, {
              treeScope: 'shadow',
              sourceId: 'moved-host',
              ariaLabelledby: 'first',
            }),
          ]),
        ],
      },
    });

    expect(report.results.find((r) => r.sourceId === 'light-host')?.status).toBe('unchanged');
    expect(report.lost).toEqual([
      expect.objectContaining({
        sourceId: 'shadow-host',
        lostTargets: [{ id: 'second', location: { path: 'src/shadow.tsx', line: 21 } }],
        survivingTargets: ['first'],
      }),
    ]);
    expect(report.uncertain).toEqual([
      expect.objectContaining({
        sourceId: 'moved-host',
        status: 'uncertain',
        impact: 'none',
        reason: 'scope_changed',
      }),
    ]);
  });

  it('tracks partial removal followed by restoration across three revisions', () => {
    const rev1 = {
      documents: [
        doc('dialog', [
          node('src/dialog.tsx', 12, {
            treeScope: 'root',
            sourceId: 'confirm-dialog',
            ariaLabelledby: 'title subtitle',
          }),
          node('src/dialog.tsx', 3, { treeScope: 'root', id: 'title' }),
          node('src/dialog.tsx', 4, { treeScope: 'root', id: 'subtitle' }),
        ]),
      ],
    };
    const rev2 = {
      documents: [
        doc('dialog', [
          node('src/dialog.tsx', 12, {
            treeScope: 'root',
            sourceId: 'confirm-dialog',
            ariaLabelledby: 'title',
          }),
          node('src/dialog.tsx', 3, { treeScope: 'root', id: 'title' }),
          node('src/dialog.tsx', 4, { treeScope: 'root', id: 'subtitle' }),
        ]),
      ],
    };
    const rev3 = {
      documents: [
        doc('dialog', [
          node('src/dialog.tsx', 15, {
            treeScope: 'root',
            sourceId: 'confirm-dialog',
            ariaLabelledby: 'title subtitle',
          }),
          node('src/dialog.tsx', 3, { treeScope: 'root', id: 'title' }),
          node('src/dialog.tsx', 4, { treeScope: 'root', id: 'subtitle' }),
        ]),
      ],
    };

    const removed = detectAriaLabelMembershipLoss({ before: rev1, after: rev2 });
    expect(removed.lost).toEqual([
      expect.objectContaining({
        sourceId: 'confirm-dialog',
        status: 'membership_lost',
        lostTargets: [{ id: 'subtitle', location: { path: 'src/dialog.tsx', line: 4 } }],
        survivingTargets: ['title'],
      }),
    ]);

    const restored = detectAriaLabelMembershipLoss({ before: rev2, after: rev3 });
    expect(restored.lost).toEqual([]);
    expect(restored.results[0]).toMatchObject({
      sourceId: 'confirm-dialog',
      status: 'added_only',
      impact: 'none',
      addedTargets: ['subtitle'],
      survivingTargets: ['title'],
    });

    const net = detectAriaLabelMembershipLoss({ before: rev1, after: rev3 });
    expect(net.lost).toEqual([]);
    expect(net.uncertain).toEqual([]);
    expect(net.results[0]).toMatchObject({
      sourceId: 'confirm-dialog',
      status: 'unchanged',
      impact: 'none',
    });
  });

  it('treats repeated tokens, duplicate target definitions, and unresolved references as uncertain', () => {
    const report = detectAriaLabelMembershipLoss({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'repeated-before',
              ariaLabelledby: 'a b a',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'repeated-after',
              ariaLabelledby: 'a b',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              sourceId: 'duplicate-target',
              ariaLabelledby: 'dup a',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              sourceId: 'missing-target',
              ariaLabelledby: 'absent a',
            }),
            node('src/page.tsx', 10, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 11, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 12, { treeScope: 'root', id: 'dup' }),
            node('src/page.tsx', 13, { treeScope: 'root', id: 'dup' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'repeated-before',
              ariaLabelledby: 'a',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'repeated-after',
              ariaLabelledby: 'a a',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              sourceId: 'duplicate-target',
              ariaLabelledby: 'a',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              sourceId: 'missing-target',
              ariaLabelledby: 'a',
            }),
            node('src/page.tsx', 10, { treeScope: 'root', id: 'a' }),
            node('src/page.tsx', 11, { treeScope: 'root', id: 'b' }),
            node('src/page.tsx', 12, { treeScope: 'root', id: 'dup' }),
            node('src/page.tsx', 13, { treeScope: 'root', id: 'dup' }),
          ]),
        ],
      },
    });

    expect(report.lost).toEqual([]);
    expect(report.uncertain.map((r) => [r.sourceId, r.reason])).toEqual([
      ['duplicate-target', 'duplicate_target'],
      ['missing-target', 'unresolved_target'],
      ['repeated-after', 'repeated_token'],
      ['repeated-before', 'repeated_token'],
    ]);
  });

  it('treats incomplete inventory and dynamic content as uncertain', () => {
    const baseNodes = [
      node('src/page.tsx', 1, {
        treeScope: 'root',
        sourceId: 'host',
        ariaLabelledby: 'first second',
      }),
      node('src/page.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/page.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];
    const droppedNodes = [
      node('src/page.tsx', 1, {
        treeScope: 'root',
        sourceId: 'host',
        ariaLabelledby: 'first',
      }),
      node('src/page.tsx', 2, { treeScope: 'root', id: 'first' }),
      node('src/page.tsx', 3, { treeScope: 'root', id: 'second' }),
    ];

    const incomplete = detectAriaLabelMembershipLoss({
      before: { documents: [doc('page', baseNodes, { complete: false })] },
      after: { documents: [doc('page', droppedNodes, { complete: true })] },
    });
    expect(incomplete.lost).toEqual([]);
    expect(incomplete.uncertain[0]).toMatchObject({
      sourceId: 'host',
      status: 'uncertain',
      reason: 'incomplete_inventory',
    });

    const dynamic = detectAriaLabelMembershipLoss({
      before: { documents: [doc('page', baseNodes, { dynamicContent: false })] },
      after: { documents: [doc('page', droppedNodes, { dynamicContent: true })] },
    });
    expect(dynamic.lost).toEqual([]);
    expect(dynamic.uncertain[0]).toMatchObject({
      sourceId: 'host',
      status: 'uncertain',
      reason: 'dynamic_content',
    });
  });

  it('treats duplicate sourceId host pairing as uncertain rather than silently selecting one host', () => {
    const report = detectAriaLabelMembershipLoss({
      before: {
        documents: [
          doc('page', [
            node('src/a.tsx', 10, {
              treeScope: 'root',
              sourceId: 'dup-host',
              ariaLabelledby: 'first second',
            }),
            node('src/a.tsx', 20, {
              treeScope: 'root',
              sourceId: 'dup-host',
              ariaLabelledby: 'first third',
            }),
            node('src/a.tsx', 1, { treeScope: 'root', id: 'first' }),
            node('src/a.tsx', 2, { treeScope: 'root', id: 'second' }),
            node('src/a.tsx', 3, { treeScope: 'root', id: 'third' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/a.tsx', 10, {
              treeScope: 'root',
              sourceId: 'dup-host',
              ariaLabelledby: 'first',
            }),
            node('src/a.tsx', 1, { treeScope: 'root', id: 'first' }),
            node('src/a.tsx', 2, { treeScope: 'root', id: 'second' }),
            node('src/a.tsx', 3, { treeScope: 'root', id: 'third' }),
          ]),
        ],
      },
    });

    expect(report.lost).toEqual([]);
    expect(report.unpairedSources).toEqual([]);
    expect(report.uncertain).toEqual([
      expect.objectContaining({
        sourceId: 'dup-host',
        status: 'uncertain',
        impact: 'none',
        reason: 'ambiguous_host_pairing',
        lostTargets: [],
        survivingTargets: [],
        addedTargets: [],
      }),
    ]);
  });

  it('ignores aria-describedby tokens and whitespace-only edits', () => {
    const report = detectAriaLabelMembershipLoss({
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
            node('src/dialog.tsx', 42, {
              treeScope: 'root',
              sourceId: 'dialog',
              ariaLabelledby: '  title\n\t\fsubtitle\r  ',
              ariaDescribedby: 'help',
            }),
            node('src/dialog.tsx', 20, { treeScope: 'root', id: 'title' }),
            node('src/dialog.tsx', 21, { treeScope: 'root', id: 'subtitle' }),
            node('src/dialog.tsx', 22, { treeScope: 'root', id: 'help' }),
            node('src/dialog.tsx', 23, { treeScope: 'root', id: 'note' }),
          ]),
        ],
      },
    });

    expect(report.lost).toEqual([]);
    expect(report.uncertain).toEqual([]);
    expect(report.results[0]).toMatchObject({
      sourceId: 'dialog',
      status: 'unchanged',
      impact: 'none',
    });
  });

  it('reports unpaired sources and rejects missing or malformed sourceId', () => {
    const report = detectAriaLabelMembershipLoss({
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
      detectAriaLabelMembershipLoss({
        before: {
          documents: [
            doc('page', [node('src/a.tsx', 1, { treeScope: 'root', ariaLabelledby: 'title' })]),
          ],
        },
        after: { documents: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectAriaLabelMembershipLoss({
        before: {
          documents: [
            doc('page', [
              node('src/a.tsx', 1, {
                treeScope: 'root',
                sourceId: 'bad\u0000id',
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

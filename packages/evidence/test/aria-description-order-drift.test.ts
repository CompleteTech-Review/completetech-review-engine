import { describe, expect, it } from 'vitest';
import {
  ARIA_DESCRIPTION_ORDER_DRIFT_VERSION,
  detectAriaDescriptionOrderDrift,
  type AriaDescriptionOrderDocument,
  type AriaDescriptionOrderNode,
} from '../src/aria-description-order-drift.js';

const node = (
  path: string,
  line: number,
  extra: Omit<AriaDescriptionOrderNode, 'location'>,
): AriaDescriptionOrderNode => ({
  location: { path, line },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaDescriptionOrderNode[],
  extra: Partial<Pick<AriaDescriptionOrderDocument, 'complete' | 'dynamicContent'>> = {},
): AriaDescriptionOrderDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA aria-describedby order drift detection', () => {
  it('detects reordered warning and instructions without copying user-facing text into diagnostics', () => {
    const warningText = 'Warning: deleting this workspace cannot be undone.';
    const instructionsText = 'Enter your workspace name to confirm deletion.';

    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('settings', [
            node('src/settings.tsx', 24, {
              treeScope: 'main',
              sourceId: 'delete-input',
              ariaDescribedby: 'delete-warning delete-instructions',
            }),
            node('src/settings.tsx', 10, {
              treeScope: 'main',
              id: 'delete-warning',
              descriptionText: warningText,
            }),
            node('src/settings.tsx', 14, {
              treeScope: 'main',
              id: 'delete-instructions',
              descriptionText: instructionsText,
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('settings', [
            node('src/settings.tsx', 31, {
              treeScope: 'main',
              sourceId: 'delete-input',
              ariaDescribedby: 'delete-instructions delete-warning',
            }),
            node('src/settings.tsx', 10, {
              treeScope: 'main',
              id: 'delete-warning',
              descriptionText: warningText,
            }),
            node('src/settings.tsx', 14, {
              treeScope: 'main',
              id: 'delete-instructions',
              descriptionText: instructionsText,
            }),
          ]),
        ],
      },
    });

    expect(report.validatorVersion).toBe(ARIA_DESCRIPTION_ORDER_DRIFT_VERSION);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.indeterminate).toEqual([]);
    expect(report.unpairedSources).toEqual([]);
    expect(report.reordered).toEqual([
      {
        sourceId: 'delete-input',
        status: 'reordered',
        impact: 'potential_description_change',
        before: {
          document: 'settings',
          treeScope: 'main',
          location: { path: 'src/settings.tsx', line: 24 },
          tokens: ['delete-warning', 'delete-instructions'],
        },
        after: {
          document: 'settings',
          treeScope: 'main',
          location: { path: 'src/settings.tsx', line: 31 },
          tokens: ['delete-instructions', 'delete-warning'],
        },
        addedTargets: [],
        removedTargets: [],
        missingTargets: [],
      },
    ]);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(warningText);
    expect(serialized).not.toContain(instructionsText);
    expect(serialized).not.toContain('deleting this workspace');
    expect(serialized).not.toContain('confirm deletion');
  });

  it('treats reordered IDs with identical description text as unchanged', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('form', [
            node('src/form.tsx', 10, {
              treeScope: 'root',
              sourceId: 'amount-field',
              ariaDescribedby: 'hint-a hint-b',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'hint-a',
              descriptionText: 'Required field',
            }),
            node('src/form.tsx', 4, {
              treeScope: 'root',
              id: 'hint-b',
              descriptionText: 'Required field',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            node('src/form.tsx', 10, {
              treeScope: 'root',
              sourceId: 'amount-field',
              ariaDescribedby: 'hint-b hint-a',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'hint-a',
              descriptionText: 'Required field',
            }),
            node('src/form.tsx', 4, {
              treeScope: 'root',
              id: 'hint-b',
              descriptionText: 'Required field',
            }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate).toEqual([]);
    expect(report.results).toEqual([
      expect.objectContaining({
        sourceId: 'amount-field',
        status: 'unchanged',
        impact: 'none',
      }),
    ]);
  });

  it('ignores whitespace-only edits in ID lists and caller-resolved description text', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('form', [
            {
              location: { path: 'src/form.tsx', line: 10, column: 4 },
              treeScope: 'root',
              sourceId: 'email',
              ariaDescribedby: 'warn help',
            },
            node('src/form.tsx', 1, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: 'Must be valid',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Used for receipts',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            {
              location: { path: 'src/form.tsx', line: 42, column: 9 },
              treeScope: 'root',
              sourceId: 'email',
              ariaDescribedby: '  warn\n\t\fhelp\r  ',
            },
            node('src/form.tsx', 20, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: '  Must\tbe\nvalid  ',
            }),
            node('src/form.tsx', 21, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Used   for\r\nreceipts',
            }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate).toEqual([]);
    expect(report.results).toEqual([
      {
        sourceId: 'email',
        status: 'unchanged',
        impact: 'none',
        before: {
          document: 'form',
          treeScope: 'root',
          location: { path: 'src/form.tsx', line: 10, column: 4 },
          tokens: ['warn', 'help'],
        },
        after: {
          document: 'form',
          treeScope: 'root',
          location: { path: 'src/form.tsx', line: 42, column: 9 },
          tokens: ['warn', 'help'],
        },
        addedTargets: [],
        removedTargets: [],
        missingTargets: [],
      },
    ]);
  });

  it('reports unchanged when ID order is unchanged', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('dialog', [
            node('src/dialog.tsx', 8, {
              treeScope: 'root',
              sourceId: 'confirm-button',
              ariaDescribedby: 'warning instructions',
            }),
            node('src/dialog.tsx', 1, {
              treeScope: 'root',
              id: 'warning',
              descriptionText: 'Action is irreversible.',
            }),
            node('src/dialog.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Press Enter to proceed.',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('dialog', [
            node('src/dialog.tsx', 12, {
              treeScope: 'root',
              sourceId: 'confirm-button',
              ariaDescribedby: 'warning instructions',
            }),
            node('src/dialog.tsx', 3, {
              treeScope: 'root',
              id: 'warning',
              descriptionText: 'Action is irreversible.',
            }),
            node('src/dialog.tsx', 4, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Press Enter to proceed.',
            }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate).toEqual([]);
    expect(report.results).toEqual([
      expect.objectContaining({
        sourceId: 'confirm-button',
        status: 'unchanged',
        impact: 'none',
      }),
    ]);
  });

  it('distinguishes a removed reference from a pure reorder', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 5, {
              treeScope: 'root',
              sourceId: 'field',
              ariaDescribedby: 'warning instructions',
            }),
            node('src/page.tsx', 1, {
              treeScope: 'root',
              id: 'warning',
              descriptionText: 'Sensitive data.',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Keep private.',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 5, {
              treeScope: 'root',
              sourceId: 'field',
              ariaDescribedby: 'instructions',
            }),
            node('src/page.tsx', 1, {
              treeScope: 'root',
              id: 'warning',
              descriptionText: 'Sensitive data.',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Keep private.',
            }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.results).toEqual([
      expect.objectContaining({
        sourceId: 'field',
        status: 'target_set_changed',
        impact: 'none',
        addedTargets: [],
        removedTargets: ['warning'],
        missingTargets: [],
      }),
    ]);
  });

  it('marks duplicate target IDs as indeterminate', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'duplicate-host',
              ariaDescribedby: 'dup second',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'dup',
              descriptionText: 'First copy',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              id: 'dup',
              descriptionText: 'Second copy',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              id: 'second',
              descriptionText: 'Instructions',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'duplicate-host',
              ariaDescribedby: 'second dup',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'dup',
              descriptionText: 'First copy',
            }),
            node('src/page.tsx', 3, {
              treeScope: 'root',
              id: 'dup',
              descriptionText: 'Second copy',
            }),
            node('src/page.tsx', 4, {
              treeScope: 'root',
              id: 'second',
              descriptionText: 'Instructions',
            }),
          ]),
        ],
      },
    });

    expect(report.reordered).toEqual([]);
    expect(report.indeterminate).toEqual([
      expect.objectContaining({
        sourceId: 'duplicate-host',
        status: 'indeterminate',
        impact: 'none',
        reason: 'ambiguous_target',
      }),
    ]);
  });

  it('reports unresolved targets as target_missing in static complete documents and indeterminate in incomplete or dynamic ones', () => {
    const missing = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'control',
              ariaDescribedby: 'missing-id instructions',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Enter value',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'control',
              ariaDescribedby: 'instructions missing-id',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Enter value',
            }),
          ]),
        ],
      },
    });

    expect(missing.reordered).toEqual([]);
    expect(missing.results).toEqual([
      expect.objectContaining({
        sourceId: 'control',
        status: 'target_missing',
        impact: 'none',
        missingTargets: ['missing-id'],
      }),
    ]);

    const incomplete = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc(
            'page',
            [
              node('src/page.tsx', 1, {
                treeScope: 'root',
                sourceId: 'control',
                ariaDescribedby: 'unknown-id instructions',
              }),
              node('src/page.tsx', 2, {
                treeScope: 'root',
                id: 'instructions',
                descriptionText: 'Enter value',
              }),
            ],
            { complete: false },
          ),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'control',
              ariaDescribedby: 'instructions unknown-id',
            }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              id: 'instructions',
              descriptionText: 'Enter value',
            }),
          ]),
        ],
      },
    });

    expect(incomplete.reordered).toEqual([]);
    expect(incomplete.indeterminate).toEqual([
      expect.objectContaining({
        sourceId: 'control',
        status: 'indeterminate',
        impact: 'none',
        reason: 'incomplete_inventory',
      }),
    ]);
  });

  it('isolates identical IDs repeated in different documents', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('doc-a', [
            node('src/a.tsx', 10, {
              treeScope: 'root',
              sourceId: 'control-a',
              ariaDescribedby: 'warn help',
            }),
            node('src/a.tsx', 1, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: 'Document A warning',
            }),
            node('src/a.tsx', 2, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Document A help',
            }),
          ]),
          doc('doc-b', [
            node('src/b.tsx', 10, {
              treeScope: 'root',
              sourceId: 'control-b',
              ariaDescribedby: 'warn help',
            }),
            node('src/b.tsx', 1, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: 'Document B warning',
            }),
            node('src/b.tsx', 2, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Document B help',
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('doc-a', [
            node('src/a.tsx', 10, {
              treeScope: 'root',
              sourceId: 'control-a',
              ariaDescribedby: 'warn help',
            }),
            node('src/a.tsx', 1, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: 'Document A warning',
            }),
            node('src/a.tsx', 2, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Document A help',
            }),
          ]),
          doc('doc-b', [
            node('src/b.tsx', 14, {
              treeScope: 'root',
              sourceId: 'control-b',
              ariaDescribedby: 'help warn',
            }),
            node('src/b.tsx', 1, {
              treeScope: 'root',
              id: 'warn',
              descriptionText: 'Document B warning',
            }),
            node('src/b.tsx', 2, {
              treeScope: 'root',
              id: 'help',
              descriptionText: 'Document B help',
            }),
          ]),
        ],
      },
    });

    expect(report.indeterminate).toEqual([]);
    expect(report.results.find((r) => r.sourceId === 'control-a')?.status).toBe('unchanged');
    expect(report.reordered.map((r) => r.sourceId)).toEqual(['control-b']);
    expect(report.reordered[0]).toMatchObject({
      before: { document: 'doc-b', location: { path: 'src/b.tsx', line: 10 } },
      after: { document: 'doc-b', location: { path: 'src/b.tsx', line: 14 } },
    });
  });

  it('marks missing or changed description text as indeterminate without leaking text', () => {
    const missingText = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'host',
              ariaDescribedby: 'a b',
            }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'a', descriptionText: 'First' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'b' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'host',
              ariaDescribedby: 'b a',
            }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'a', descriptionText: 'First' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'b', descriptionText: 'Second' }),
          ]),
        ],
      },
    });

    expect(missingText.reordered).toEqual([]);
    expect(missingText.indeterminate).toEqual([
      expect.objectContaining({
        sourceId: 'host',
        status: 'indeterminate',
        impact: 'none',
        reason: 'missing_description_text',
      }),
    ]);

    const changedText = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'host',
              ariaDescribedby: 'a b',
            }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'a', descriptionText: 'Old secret' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'b', descriptionText: 'Second' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, {
              treeScope: 'root',
              sourceId: 'host',
              ariaDescribedby: 'b a',
            }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'a', descriptionText: 'New secret' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'b', descriptionText: 'Second' }),
          ]),
        ],
      },
    });

    expect(changedText.reordered).toEqual([]);
    expect(changedText.indeterminate).toEqual([
      expect.objectContaining({
        sourceId: 'host',
        status: 'indeterminate',
        impact: 'none',
        reason: 'description_text_changed',
      }),
    ]);
    expect(JSON.stringify(changedText)).not.toContain('secret');
  });

  it('reports unpaired sources and rejects invalid or duplicate source identities', () => {
    const report = detectAriaDescriptionOrderDrift({
      before: {
        documents: [
          doc('page', [
            node('src/a.tsx', 1, {
              treeScope: 'root',
              sourceId: 'only-before',
              ariaDescribedby: 'help',
            }),
            node('src/a.tsx', 2, { treeScope: 'root', id: 'help', descriptionText: 'Help text' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('src/a.tsx', 3, {
              treeScope: 'root',
              sourceId: 'only-after',
              ariaDescribedby: 'help',
            }),
            node('src/a.tsx', 4, { treeScope: 'root', id: 'help', descriptionText: 'Help text' }),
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
      detectAriaDescriptionOrderDrift({
        before: {
          documents: [
            doc('page', [node('src/a.tsx', 1, { treeScope: 'root', ariaDescribedby: 'help' })]),
          ],
        },
        after: { documents: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});

import { describe, expect, it } from 'vitest';
import { inspectAriaDialogNameSource } from '../src/aria-dialog-name-source.js';

const provenance = { status: 'executed' as const, tool: 'axe-core', toolVersion: '4.10.3' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'axe-core',
      toolVersion: '4.10.3',
      rule: 'dialog-name',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const node = (key: string, role: string, extra: Record<string, unknown> = {}) => ({
  key,
  location: { path: 'src/dialog.tsx', line: 3 },
  treeScope: 'root',
  role,
  ...extra,
});
const doc = (id: string, nodes: readonly object[], extra: Record<string, unknown> = {}) => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});
const run = (before: unknown, after: unknown) =>
  inspectAriaDialogNameSource(provenance, mappings, before as never, after as never);

describe('static dialog name source evidence', () => {
  it('reports a formerly valid title reference that becomes missing', () => {
    const result = run(
      {
        documents: [
          doc('page', [
            node('dialog', 'dialog', { ariaLabelledby: 'title' }),
            node('title', 'heading', { id: 'title' }),
          ]),
        ],
      },
      { documents: [doc('page', [node('dialog', 'dialog', { ariaLabelledby: 'title' })])] },
    );
    expect(result.diagnostics).toMatchObject([
      { rule: 'dialog-name', mapping: 'mapped', wcag: ['4.1.2'], evidenceLevel: 'static_tool' },
    ]);
  });

  it('detects an ambiguous title, but isolates duplicate IDs across documents', () => {
    const result = run(
      {
        documents: [
          doc('page', [
            node('dialog', 'alertdialog', { ariaLabelledby: 'title' }),
            node('title', 'heading', { id: 'title' }),
          ]),
          doc('other', [node('x', 'heading', { id: 'title' })]),
        ],
      },
      {
        documents: [
          doc('page', [
            node('dialog', 'alertdialog', { ariaLabelledby: 'title' }),
            node('a', 'heading', { id: 'title' }),
            node('b', 'heading', { id: 'title' }),
          ]),
          doc('other', [node('x', 'heading', { id: 'title' })]),
        ],
      },
    );
    expect(result.diagnostics).toHaveLength(1);
  });

  it('reports a supplied definitively empty name and preserves valid explicit labels', () => {
    const result = run(
      {
        documents: [
          doc('page', [
            node('empty', 'dialog', { computedName: 'empty' }),
            node('labelled', 'dialog', { computedName: 'resolved', ariaLabel: 'Settings' }),
          ]),
        ],
      },
      {
        documents: [
          doc('page', [
            node('empty', 'dialog', { computedName: 'empty' }),
            node('labelled', 'dialog', { computedName: 'resolved', ariaLabel: 'Settings' }),
          ]),
        ],
      },
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.location.line).toBe(3);
  });

  it('keeps dynamic missing titles inconclusive and ignores dialogs with description alone', () => {
    const result = run(
      {
        documents: [
          doc(
            'page',
            [
              node('dynamic', 'dialog', { ariaLabelledby: 'later' }),
              node('described', 'dialog', { ariaDescribedby: 'description' }),
            ],
            { dynamicContent: true },
          ),
        ],
      },
      {
        documents: [
          doc(
            'page',
            [
              node('dynamic', 'dialog', { ariaLabelledby: 'later' }),
              node('described', 'dialog', { ariaDescribedby: 'description' }),
            ],
            { dynamicContent: true },
          ),
        ],
      },
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toBe(1);
  });

  it('keeps ordered multi-reference names and ignores non-dialog nodes', () => {
    const result = run(
      {
        documents: [
          doc('page', [
            node('d', 'dialog', { ariaLabelledby: 'first second' }),
            node('1', 'heading', { id: 'first' }),
            node('2', 'heading', { id: 'second' }),
            node('button', 'button', { ariaLabelledby: 'gone' }),
          ]),
        ],
      },
      {
        documents: [
          doc('page', [
            node('d', 'dialog', { ariaLabelledby: 'first second' }),
            node('1', 'heading', { id: 'first' }),
            node('2', 'heading', { id: 'second' }),
            node('button', 'button', { ariaLabelledby: 'gone' }),
          ]),
        ],
      },
    );
    expect(result.diagnostics).toEqual([]);
  });
});

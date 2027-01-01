import { describe, expect, it } from 'vitest';
import {
  compareMarkdownReferenceTitleLoss,
  MARKDOWN_REFERENCE_TITLE_LOSS_VERSION,
  type MarkdownReferenceTitleLossDefinition,
  type MarkdownReferenceTitleLossSnapshot,
  type MarkdownReferenceTitleLossUse,
} from '../src/markdown-reference-title-loss.js';

const use = (
  occurrenceId: string,
  label: string,
  line: number,
  options: { documentPath?: string; visibleLabel?: string } = {},
): MarkdownReferenceTitleLossUse => ({
  occurrenceId,
  documentPath: options.documentPath ?? 'docs/a.md',
  line,
  label,
  ...(options.visibleLabel !== undefined ? { visibleLabel: options.visibleLabel } : {}),
});

const definition = (
  label: string,
  line: number,
  destination: string,
  options: { documentPath?: string; title?: string } = {},
): MarkdownReferenceTitleLossDefinition => ({
  documentPath: options.documentPath ?? 'docs/a.md',
  line,
  label,
  destination,
  ...(options.title !== undefined ? { title: options.title } : {}),
});

const snapshot = (options: {
  complete?: boolean;
  uses?: readonly MarkdownReferenceTitleLossUse[];
  definitions?: readonly MarkdownReferenceTitleLossDefinition[];
}): MarkdownReferenceTitleLossSnapshot => ({
  complete: options.complete ?? true,
  uses: options.uses ?? [],
  definitions: options.definitions ?? [],
});

describe('Markdown reference title loss comparison', () => {
  it('detects title loss when a shared definition moves and groups multiple uses in stable order', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [
          use('use-b', 'guide', 9, { visibleLabel: 'Guide' }),
          use('use-a', 'guide', 3, { visibleLabel: 'Guide' }),
        ],
        definitions: [definition('guide', 20, 'target.md#intro', { title: 'Getting started' })],
      }),
      after: snapshot({
        uses: [
          use('use-a', 'guide', 4, { visibleLabel: 'Guide' }),
          use('use-b', 'guide', 10, { visibleLabel: 'Guide' }),
        ],
        definitions: [definition('guide', 35, 'target.md#intro')],
      }),
    });

    expect(result).toEqual({
      helperVersion: MARKDOWN_REFERENCE_TITLE_LOSS_VERSION,
      evidenceLevel: 'static_tool',
      titleLosses: [
        {
          definition: {
            documentPath: 'docs/a.md',
            label: 'guide',
            beforeLine: 20,
            afterLine: 35,
            destination: 'target.md#intro',
          },
          beforeTitle: 'Getting started',
          afterTitle: null,
          uses: [
            {
              occurrenceId: 'use-a',
              before: { documentPath: 'docs/a.md', line: 3 },
              after: { documentPath: 'docs/a.md', line: 4 },
            },
            {
              occurrenceId: 'use-b',
              before: { documentPath: 'docs/a.md', line: 9 },
              after: { documentPath: 'docs/a.md', line: 10 },
            },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
      unresolved: [],
    });
  });

  it('scopes equal labels independently across separate documents', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [
          use('a', 'same', 2, { documentPath: 'docs/a.md', visibleLabel: 'Read more' }),
          use('b', 'same', 2, { documentPath: 'docs/b.md', visibleLabel: 'Read more' }),
        ],
        definitions: [
          definition('same', 10, 'target.md', {
            documentPath: 'docs/a.md',
            title: 'Target overview',
          }),
          definition('same', 11, 'other.md', {
            documentPath: 'docs/b.md',
            title: 'Other overview',
          }),
        ],
      }),
      after: snapshot({
        uses: [
          use('a', 'same', 3, { documentPath: 'docs/a.md', visibleLabel: 'Read more' }),
          use('b', 'same', 3, { documentPath: 'docs/b.md', visibleLabel: 'Read more' }),
        ],
        definitions: [
          definition('same', 12, 'target.md', {
            documentPath: 'docs/a.md',
            title: 'Target overview',
          }),
          definition('same', 13, 'other.md', { documentPath: 'docs/b.md' }),
        ],
      }),
    });

    expect(result.titleLosses).toEqual([
      {
        definition: {
          documentPath: 'docs/b.md',
          label: 'same',
          beforeLine: 11,
          afterLine: 13,
          destination: 'other.md',
        },
        beforeTitle: 'Other overview',
        afterTitle: null,
        uses: [
          {
            occurrenceId: 'b',
            before: { documentPath: 'docs/b.md', line: 2 },
            after: { documentPath: 'docs/b.md', line: 3 },
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('ignores unchanged titles and replacement nonblank titles', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [use('same-title', 'unchanged', 2), use('new-title', 'replaced', 3)],
        definitions: [
          definition('unchanged', 10, 'a.md', { title: 'Keep me' }),
          definition('replaced', 11, 'b.md', { title: 'Old title' }),
        ],
      }),
      after: snapshot({
        uses: [use('same-title', 'unchanged', 2), use('new-title', 'replaced', 3)],
        definitions: [
          definition('unchanged', 15, 'a.md', { title: 'Keep me' }),
          definition('replaced', 16, 'b.md', { title: 'Updated title' }),
        ],
      }),
    });

    expect(result.titleLosses).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('treats blank or whitespace-only titles as disappeared and skips previously blank titles', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [use('blank-after', 'cleared', 2), use('blank-before', 'empty', 3)],
        definitions: [
          definition('cleared', 10, 'a.md', { title: 'API reference' }),
          definition('empty', 11, 'b.md', { title: '   ' }),
        ],
      }),
      after: snapshot({
        uses: [use('blank-after', 'cleared', 2), use('blank-before', 'empty', 3)],
        definitions: [
          definition('cleared', 10, 'a.md', { title: '   ' }),
          definition('empty', 11, 'b.md'),
        ],
      }),
    });

    expect(result.titleLosses).toHaveLength(1);
    expect(result.titleLosses[0]).toMatchObject({
      definition: { documentPath: 'docs/a.md', label: 'cleared', destination: 'a.md' },
      beforeTitle: 'API reference',
      afterTitle: null,
    });
  });

  it('reports missing definitions and ambiguous resolution separately from title losses', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [use('miss', 'missing', 2), use('amb', 'ambiguous', 3)],
        definitions: [
          definition('missing', 10, 'a.md', { title: 'Was titled' }),
          definition('ambiguous', 11, 'b.md', { title: 'First' }),
          definition('ambiguous', 12, 'b.md', { title: 'Second' }),
        ],
      }),
      after: snapshot({
        uses: [use('miss', 'missing', 2), use('amb', 'ambiguous', 3)],
        definitions: [definition('ambiguous', 21, 'b.md'), definition('ambiguous', 22, 'b.md')],
      }),
    });

    expect(result.titleLosses).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        occurrenceId: 'amb',
        reason: 'ambiguous-definition',
        side: 'both',
        beforeReason: 'ambiguous-definition',
        afterReason: 'ambiguous-definition',
        evidenceLevel: 'static_tool',
      },
      {
        occurrenceId: 'miss',
        reason: 'missing-definition',
        side: 'after',
        afterReason: 'missing-definition',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes changed destinations, changed visible labels, unused definitions, and incomplete inventories', () => {
    const result = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [
          use('dest', 'retargeted', 2, { visibleLabel: 'Docs' }),
          use('text', 'renamed-text', 3, { visibleLabel: 'Before text' }),
        ],
        definitions: [
          definition('retargeted', 10, 'old.md', { title: 'Old doc' }),
          definition('renamed-text', 11, 'same.md', { title: 'Same doc' }),
          definition('unused', 12, 'unused.md', { title: 'Unused doc' }),
        ],
      }),
      after: snapshot({
        uses: [
          use('dest', 'retargeted', 2, { visibleLabel: 'Docs' }),
          use('text', 'renamed-text', 3, { visibleLabel: 'After text' }),
        ],
        definitions: [
          definition('retargeted', 10, 'new.md'),
          definition('renamed-text', 11, 'same.md'),
          definition('unused', 12, 'unused.md'),
        ],
      }),
    });
    expect(result.titleLosses).toEqual([]);
    expect(result.unresolved).toEqual([]);

    const incomplete = compareMarkdownReferenceTitleLoss({
      before: snapshot({
        uses: [use('u1', 'guide', 2)],
        definitions: [definition('guide', 10, 'target.md', { title: 'Guide' })],
      }),
      after: snapshot({
        complete: false,
        uses: [use('u1', 'guide', 2)],
        definitions: [definition('guide', 10, 'target.md')],
      }),
    });
    expect(incomplete.titleLosses).toEqual([]);
    expect(incomplete.unresolved).toEqual([
      {
        occurrenceId: 'u1',
        reason: 'incomplete-inventory',
        side: 'after',
        afterReason: 'incomplete-inventory',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed or over-limit normalized inputs', () => {
    expect(() =>
      compareMarkdownReferenceTitleLoss({
        before: snapshot({
          uses: [use('dup', 'guide', 1), use('dup', 'guide', 2)],
          definitions: [definition('guide', 10, 'target.md', { title: 'Title' })],
        }),
        after: snapshot({}),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareMarkdownReferenceTitleLoss({
        before: snapshot({
          uses: [use('u1', 'guide', 1, { documentPath: '../escape.md' })],
          definitions: [],
        }),
        after: snapshot({}),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareMarkdownReferenceTitleLoss({
        before: snapshot({
          uses: [],
          definitions: [definition('guide', 1, 'target.md', { title: 'bad\u0007title' })],
        }),
        after: snapshot({}),
      }),
    ).toThrow('invalid normalized input');

    const tooMany = Array.from({ length: 1001 }, (_, i) => use(`u-${i}`, 'guide', i + 1));
    expect(() =>
      compareMarkdownReferenceTitleLoss({
        before: snapshot({ uses: tooMany }),
        after: snapshot({}),
      }),
    ).toThrow('invalid normalized input');
  });
});

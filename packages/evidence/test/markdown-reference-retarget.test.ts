import { describe, expect, it } from 'vitest';
import { compareMarkdownReferenceRetargets } from '../src/markdown-reference-retarget.js';

const use = (occurrenceId: string, label: string, line: number, documentPath = 'docs/a.md') => ({
  occurrenceId,
  documentPath,
  line,
  label,
});
const definition = (
  label: string,
  line: number,
  destination: string,
  documentPath = 'docs/a.md',
) => ({ documentPath, line, label, destination });
const snapshot = (options: {
  complete?: boolean;
  uses?: ReturnType<typeof use>[];
  definitions?: ReturnType<typeof definition>[];
  files?: Array<{ path: string; anchors?: string[] }>;
}) => ({
  complete: options.complete ?? true,
  uses: options.uses ?? [],
  definitions: options.definitions ?? [],
  files: options.files ?? [
    { path: 'docs/a.md', anchors: ['start', 'next'] },
    { path: 'docs/b.md', anchors: ['start', 'next'] },
    { path: 'docs/target.md', anchors: ['old', 'new'] },
    { path: 'docs/other.md', anchors: ['old', 'new'] },
  ],
});
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareMarkdownReferenceRetargets({ before, after });

describe('Markdown reference retarget comparison', () => {
  it('reports changed valid targets with all shared uses in stable order', () => {
    const result = compare(
      snapshot({
        uses: [use('use-b', 'guide', 9), use('use-a', 'guide', 3)],
        definitions: [definition('guide', 20, 'target.md#old')],
      }),
      snapshot({
        uses: [use('use-a', 'guide', 4), use('use-b', 'guide', 10)],
        definitions: [definition('guide', 24, './target.md#new')],
      }),
    );
    expect(result.retargets).toEqual([
      {
        definition: {
          documentPath: 'docs/a.md',
          label: 'guide',
          beforeLine: 20,
          afterLine: 24,
        },
        beforeTarget: { path: 'docs/target.md', fragment: 'old' },
        afterTarget: { path: 'docs/target.md', fragment: 'new' },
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
    ]);
    expect(result.unresolved).toEqual([]);
  });

  it('normalizes relative paths and scopes reused labels to their document', () => {
    const before = snapshot({
      uses: [use('a', 'same', 2), use('b', 'same', 2, 'docs/b.md')],
      definitions: [
        definition('same', 10, 'target.md#old'),
        definition('same', 11, 'other.md#old', 'docs/b.md'),
      ],
    });
    const after = snapshot({
      uses: [use('a', 'same', 3), use('b', 'same', 3, 'docs/b.md')],
      definitions: [
        definition('same', 12, './sub/../target.md#old'),
        definition('same', 13, 'other.md#new', 'docs/b.md'),
      ],
    });
    const result = compare(before, after);
    expect(
      result.retargets.map((item) => [item.definition.documentPath, item.afterTarget]),
    ).toEqual([['docs/b.md', { path: 'docs/other.md', fragment: 'new' }]]);
  });

  it('reports fragment-only changes within the source document', () => {
    const result = compare(
      snapshot({
        uses: [use('same', 'here', 2)],
        definitions: [definition('here', 10, '#start')],
      }),
      snapshot({
        uses: [use('same', 'here', 3)],
        definitions: [definition('here', 11, '#next')],
      }),
    );
    expect(result.retargets[0]).toMatchObject({
      beforeTarget: { path: 'docs/a.md', fragment: 'start' },
      afterTarget: { path: 'docs/a.md', fragment: 'next' },
    });
  });

  it('ignores changed unused labels', () => {
    const result = compare(
      snapshot({ definitions: [definition('unused', 10, 'target.md#old')] }),
      snapshot({ definitions: [definition('unused', 11, 'other.md#new')] }),
    );
    expect(result.retargets).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps ambiguous definitions, unknown anchors, and missing targets unresolved', () => {
    const before = snapshot({
      uses: [
        use('amb', 'ambiguous', 2),
        use('anchor', 'anchor', 3),
        use('unknown', 'unknown', 4),
        use('missing', 'missing', 5),
      ],
      definitions: [
        definition('ambiguous', 10, 'target.md#old'),
        definition('ambiguous', 11, 'other.md#new'),
        definition('anchor', 12, 'target.md#not-present'),
        definition('unknown', 13, 'unknown.md#x'),
        definition('missing', 14, 'absent.md#x'),
      ],
      files: [
        { path: 'docs/a.md' },
        { path: 'docs/target.md', anchors: ['old'] },
        { path: 'docs/other.md', anchors: ['new'] },
        { path: 'docs/unknown.md' },
      ],
    });
    const after = snapshot({
      uses: [
        use('amb', 'ambiguous', 2),
        use('anchor', 'anchor', 3),
        use('unknown', 'unknown', 4),
        use('missing', 'missing', 5),
      ],
      definitions: [
        definition('ambiguous', 20, 'target.md#old'),
        definition('ambiguous', 21, 'other.md#new'),
        definition('anchor', 22, 'target.md#still-absent'),
        definition('unknown', 23, 'unknown.md#x'),
        definition('missing', 24, 'absent.md#y'),
      ],
      files: before.files,
    });
    const result = compare(before, after);
    expect(result.retargets).toEqual([]);
    expect(result.unresolved.map((item) => [item.occurrenceId, item.reason])).toEqual([
      ['amb', 'ambiguous-definition'],
      ['anchor', 'missing-anchor'],
      ['missing', 'missing-file'],
      ['unknown', 'unknown-anchors'],
    ]);
  });

  it('does not claim retargets from incomplete inventories', () => {
    const result = compare(
      snapshot({
        uses: [use('same', 'guide', 2)],
        definitions: [definition('guide', 10, 'target.md#old')],
      }),
      snapshot({
        complete: false,
        uses: [use('same', 'guide', 3)],
        definitions: [definition('guide', 11, 'target.md#new')],
      }),
    );
    expect(result.retargets).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        occurrenceId: 'same',
        reason: 'incomplete-inventory',
        side: 'after',
        afterReason: 'incomplete-inventory',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_REFERENCE_ANCHOR_CONVERGENCE_VERSION,
  compareMarkdownReferenceAnchorConvergence,
} from '../src/markdown-reference-anchor-convergence.js';

const use = (
  occurrenceId: string,
  label: string,
  line: number,
  options: { navigationList?: string; documentPath?: string } = {},
) => ({
  navigationList: options.navigationList ?? 'sidebar',
  occurrenceId,
  documentPath: options.documentPath ?? 'docs/nav.md',
  line,
  label,
});

const definition = (
  label: string,
  line: number,
  destination: string,
  documentPath = 'docs/nav.md',
) => ({ documentPath, line, label, destination });

const defaultFiles = [
  { path: 'docs/nav.md', anchors: ['intro', 'overview'] },
  { path: 'docs/guide.md', anchors: ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'merged'] },
  { path: 'docs/other.md', anchors: ['alpha', 'beta', 'merged'] },
];

const snapshot = (options: {
  complete?: boolean;
  uses?: ReturnType<typeof use>[];
  definitions?: ReturnType<typeof definition>[];
  files?: Array<{ path: string; anchors?: string[] }>;
}) => ({
  complete: options.complete ?? true,
  uses: options.uses ?? [],
  definitions: options.definitions ?? [],
  files: options.files ?? defaultFiles,
});

const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareMarkdownReferenceAnchorConvergence({ before, after });

describe('Markdown reference anchor convergence', () => {
  it('reports distinct targets collapsing onto one surviving fragment', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-b', 'beta', 8), use('occ-a', 'alpha', 3)],
        definitions: [
          definition('alpha', 20, 'guide.md#alpha'),
          definition('beta', 21, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 3), use('occ-b', 'beta', 8)],
        definitions: [
          definition('alpha', 20, 'guide.md#merged'),
          definition('beta', 21, './guide.md#merged'),
        ],
      }),
    );

    expect(result).toEqual({
      helperVersion: MARKDOWN_REFERENCE_ANCHOR_CONVERGENCE_VERSION,
      status: 'complete',
      evidenceLevel: 'static_tool',
      convergences: [
        {
          navigationList: 'sidebar',
          afterTarget: { path: 'docs/guide.md', fragment: 'merged' },
          beforeTargets: [
            {
              target: { path: 'docs/guide.md', fragment: 'alpha' },
              occurrences: [
                {
                  occurrenceId: 'occ-a',
                  before: { documentPath: 'docs/nav.md', line: 3, label: 'alpha' },
                  after: { documentPath: 'docs/nav.md', line: 3, label: 'alpha' },
                },
              ],
            },
            {
              target: { path: 'docs/guide.md', fragment: 'beta' },
              occurrences: [
                {
                  occurrenceId: 'occ-b',
                  before: { documentPath: 'docs/nav.md', line: 8, label: 'beta' },
                  after: { documentPath: 'docs/nav.md', line: 8, label: 'beta' },
                },
              ],
            },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
      unresolved: [],
    });
  });

  it('treats equivalent relative paths as the same target', () => {
    const alreadySame = compare(
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, './sub/../guide.md#alpha'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, './guide.md#merged'),
          definition('beta', 11, 'sub/../guide.md#merged'),
        ],
      }),
    );
    expect(alreadySame.status).toBe('complete');
    expect(alreadySame.convergences).toEqual([]);

    const collapsesViaRelative = compare(
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, './guide.md#alpha'),
          definition('beta', 11, './sub/../guide.md#alpha'),
        ],
      }),
    );
    expect(collapsesViaRelative.status).toBe('complete');
    expect(collapsesViaRelative.convergences).toHaveLength(1);
    expect(collapsesViaRelative.convergences[0]?.afterTarget).toEqual({
      path: 'docs/guide.md',
      fragment: 'alpha',
    });
  });

  it('does not report two references that already shared an anchor', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-1', 'first', 2), use('occ-2', 'second', 5)],
        definitions: [
          definition('first', 10, 'guide.md#alpha'),
          definition('second', 11, 'guide.md#alpha'),
        ],
      }),
      snapshot({
        uses: [use('occ-1', 'first', 2), use('occ-2', 'second', 5)],
        definitions: [
          definition('first', 10, 'guide.md#alpha'),
          definition('second', 11, 'guide.md#alpha'),
        ],
      }),
    );
    expect(result.status).toBe('complete');
    expect(result.convergences).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('distinguishes the same anchor spelling across different documents', () => {
    const separateDocs = compare(
      snapshot({
        uses: [use('occ-g', 'g-alpha', 2), use('occ-o', 'o-alpha', 4)],
        definitions: [
          definition('g-alpha', 10, 'guide.md#alpha'),
          definition('o-alpha', 11, 'other.md#alpha'),
        ],
      }),
      snapshot({
        uses: [use('occ-g', 'g-alpha', 2), use('occ-o', 'o-alpha', 4)],
        definitions: [
          definition('g-alpha', 10, 'guide.md#merged'),
          definition('o-alpha', 11, 'other.md#merged'),
        ],
      }),
    );
    expect(separateDocs.status).toBe('complete');
    expect(separateDocs.convergences).toEqual([]);

    const collapsedDocs = compare(
      snapshot({
        uses: [use('occ-g', 'g-alpha', 2), use('occ-o', 'o-alpha', 4)],
        definitions: [
          definition('g-alpha', 10, 'guide.md#alpha'),
          definition('o-alpha', 11, 'other.md#alpha'),
        ],
      }),
      snapshot({
        uses: [use('occ-g', 'g-alpha', 2), use('occ-o', 'o-alpha', 4)],
        definitions: [
          definition('g-alpha', 10, 'guide.md#alpha'),
          definition('o-alpha', 11, 'guide.md#alpha'),
        ],
      }),
    );
    expect(collapsedDocs.status).toBe('complete');
    expect(collapsedDocs.convergences).toHaveLength(1);
    expect(collapsedDocs.convergences[0]?.beforeTargets.map((item) => item.target)).toEqual([
      { path: 'docs/guide.md', fragment: 'alpha' },
      { path: 'docs/other.md', fragment: 'alpha' },
    ]);
  });

  it('produces identical output for reordered entries', () => {
    const usesA = [
      use('occ-2', 'beta', 8),
      use('occ-1', 'alpha', 2),
      use('occ-3', 'gamma', 5, { navigationList: 'footer' }),
      use('occ-4', 'delta', 9, { navigationList: 'footer' }),
    ];
    const defsA = [
      definition('delta', 24, 'guide.md#delta'),
      definition('gamma', 23, 'guide.md#gamma'),
      definition('beta', 21, 'guide.md#beta'),
      definition('alpha', 20, 'guide.md#alpha'),
    ];
    const afterDefsA = [
      definition('alpha', 20, 'guide.md#merged'),
      definition('beta', 21, 'guide.md#merged'),
      definition('gamma', 23, 'guide.md#merged'),
      definition('delta', 24, 'guide.md#merged'),
    ];

    const forward = compare(
      snapshot({ uses: usesA, definitions: defsA }),
      snapshot({ uses: usesA, definitions: afterDefsA }),
    );
    const reversed = compare(
      snapshot({
        uses: [...usesA].reverse(),
        definitions: [...defsA].reverse(),
        files: [...defaultFiles].reverse(),
      }),
      snapshot({
        uses: [...usesA].reverse(),
        definitions: [...afterDefsA].reverse(),
        files: [...defaultFiles].reverse(),
      }),
    );

    expect(reversed).toEqual(forward);
    expect(forward.convergences.map((item) => item.navigationList)).toEqual(['footer', 'sidebar']);
  });

  it('keeps a missing fragment unresolved and inconclusive', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#merged'),
          definition('beta', 11, 'guide.md#missing'),
        ],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.convergences).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        navigationList: 'sidebar',
        occurrenceId: 'occ-b',
        reason: 'missing-anchor',
        side: 'after',
        afterReason: 'missing-anchor',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports incomplete inventories as inconclusive without convergence', () => {
    const result = compare(
      snapshot({
        complete: false,
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#merged'),
          definition('beta', 11, 'guide.md#merged'),
        ],
      }),
    );

    expect(result.status).toBe('inconclusive');
    expect(result.convergences).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        navigationList: 'sidebar',
        occurrenceId: 'occ-a',
        reason: 'incomplete-inventory',
        side: 'before',
        beforeReason: 'incomplete-inventory',
        evidenceLevel: 'static_tool',
      },
      {
        navigationList: 'sidebar',
        occurrenceId: 'occ-b',
        reason: 'incomplete-inventory',
        side: 'before',
        beforeReason: 'incomplete-inventory',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('groups many collapsing occurrences into one entry instead of enumerating pairs', () => {
    const labels = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];
    const result = compare(
      snapshot({
        uses: labels.map((label, index) => use(`occ-${label}`, label, index + 1)),
        definitions: labels.map((label, index) =>
          definition(label, index + 20, `guide.md#${label}`),
        ),
      }),
      snapshot({
        uses: labels.map((label, index) => use(`occ-${label}`, label, index + 1)),
        definitions: labels.map((label, index) => definition(label, index + 20, 'guide.md#merged')),
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.convergences).toHaveLength(1);
    expect(result.convergences[0]?.beforeTargets).toHaveLength(5);
  });

  it('ignores external destinations without marking the result inconclusive', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-ext', 'ext', 2), use('occ-a', 'alpha', 3)],
        definitions: [
          definition('ext', 10, 'https://example.com/docs#alpha'),
          definition('alpha', 11, 'guide.md#alpha'),
        ],
      }),
      snapshot({
        uses: [use('occ-ext', 'ext', 2), use('occ-a', 'alpha', 3)],
        definitions: [
          definition('ext', 10, 'https://example.com/docs#alpha'),
          definition('alpha', 11, 'guide.md#alpha'),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.convergences).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps convergence scoped to each caller-designated navigation list', () => {
    const result = compare(
      snapshot({
        uses: [
          use('occ-a', 'alpha', 2, { navigationList: 'header' }),
          use('occ-b', 'beta', 4, { navigationList: 'footer' }),
        ],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [
          use('occ-a', 'alpha', 2, { navigationList: 'header' }),
          use('occ-b', 'beta', 4, { navigationList: 'footer' }),
        ],
        definitions: [
          definition('alpha', 10, 'guide.md#merged'),
          definition('beta', 11, 'guide.md#merged'),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.convergences).toEqual([]);
  });

  it('detects convergence when a retained occurrence switches to another label', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'alpha', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.convergences).toHaveLength(1);
    expect(result.convergences[0]?.afterTarget).toEqual({
      path: 'docs/guide.md',
      fragment: 'alpha',
    });
  });

  it('does not report convergence onto an empty fragment', () => {
    const result = compare(
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [
          definition('alpha', 10, 'guide.md#alpha'),
          definition('beta', 11, 'guide.md#beta'),
        ],
      }),
      snapshot({
        uses: [use('occ-a', 'alpha', 2), use('occ-b', 'beta', 4)],
        definitions: [definition('alpha', 10, 'guide.md'), definition('beta', 11, 'guide.md')],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.convergences).toEqual([]);
  });

  it('rejects duplicate navigationList and occurrenceId pairs', () => {
    expect(() =>
      compare(
        snapshot({
          uses: [use('dup', 'alpha', 2), use('dup', 'beta', 3)],
          definitions: [
            definition('alpha', 10, 'guide.md#alpha'),
            definition('beta', 11, 'guide.md#beta'),
          ],
        }),
        snapshot({}),
      ),
    ).toThrow('invalid normalized input');
  });
});

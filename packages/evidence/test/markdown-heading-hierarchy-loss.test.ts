import { describe, expect, it } from 'vitest';
import {
  detectMarkdownHeadingHierarchyLoss,
  type MarkdownHierarchySnapshot,
  type MarkdownHeading,
} from '../src/markdown-heading-hierarchy-loss.js';

const guide = 'docs/guide.md';
const index = 'docs/index.md';
const heading = (headingId: string, level: number, line: number, anchorId = headingId) => ({
  headingId,
  level,
  line,
  anchorId,
});
const link = (occurrenceId: string, destination: string, line = 7, sourcePath = index) => ({
  occurrenceId,
  destination,
  line,
  sourcePath,
});
const parent = heading('install', 2, 3);
const section = heading('setup', 3, 5);
const promoted = heading('setup', 2, 8);
const snapshot = (
  headings: readonly MarkdownHeading[],
  links = [link('ref', 'guide.md#setup')],
): MarkdownHierarchySnapshot => ({
  files: [{ path: index }, { path: guide, headings }],
  links,
});
const base = snapshot([parent, section]);
const head = snapshot([parent, promoted]);
const compare = (
  before: MarkdownHierarchySnapshot,
  after: MarkdownHierarchySnapshot,
  declaredParentIds = ['install'],
) => detectMarkdownHeadingHierarchyLoss({ base: before, head: after, declaredParentIds });

describe('Markdown heading hierarchy loss', () => {
  it('reports every retained reference to a promoted section and its still-nested descendant', () => {
    const root = heading('guide', 1, 1);
    const before = snapshot(
      [root, parent, section, heading('linux', 5, 9), heading('other', 2, 20)],
      [
        link('z', 'guide.md#setup'),
        link('b', '#linux', 25, guide),
        link('a', 'guide.md#linux', 10),
        link('unaffected', 'guide.md#other'),
      ],
    );
    const after = snapshot(
      [root, heading('install', 2, 4), promoted, heading('linux', 5, 12), heading('other', 2, 21)],
      [
        link('z', 'guide.md#setup', 13),
        link('unaffected', 'guide.md#other'),
        link('a', 'guide.md?view=full#lin%75x', 11),
        link('b', '#linux', 28, guide),
      ],
    );
    const result = compare(before, after, ['install', 'guide', 'setup']);
    const common = {
      status: 'hierarchy-loss',
      targetPath: guide,
      lostParents: [
        {
          previous: { headingId: 'install', path: guide, line: 3, level: 2 },
          current: { headingId: 'install', path: guide, line: 4, level: 2 },
        },
      ],
    };
    const linux = {
      ...common,
      previousHeading: {
        headingId: 'linux',
        path: guide,
        line: 9,
        level: 5,
        ancestorIds: ['guide', 'install', 'setup'],
      },
      currentHeading: {
        headingId: 'linux',
        path: guide,
        line: 12,
        level: 5,
        ancestorIds: ['guide', 'setup'],
      },
    };
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          ...linux,
          occurrenceId: 'a',
          previousSourcePath: index,
          previousLine: 10,
          sourcePath: index,
          line: 11,
        },
        {
          ...linux,
          occurrenceId: 'b',
          previousSourcePath: guide,
          previousLine: 25,
          sourcePath: guide,
          line: 28,
        },
        {
          ...common,
          occurrenceId: 'z',
          previousSourcePath: index,
          previousLine: 7,
          sourcePath: index,
          line: 13,
          previousHeading: {
            headingId: 'setup',
            path: guide,
            line: 5,
            level: 3,
            ancestorIds: ['guide', 'install'],
          },
          currentHeading: {
            headingId: 'setup',
            path: guide,
            line: 8,
            level: 2,
            ancestorIds: ['guide'],
          },
        },
      ],
    });
    expect(
      compare(before, { files: [...after.files].reverse(), links: [...after.links].reverse() }, [
        'guide',
        'setup',
        'install',
      ]),
    ).toEqual(result);
  });

  it('keeps the parent through an intermediate heading and skipped levels', () => {
    const before = snapshot([parent, section, heading('next', 3, 9)]);
    const after = snapshot([
      parent,
      heading('next', 3, 4),
      heading('middle', 3, 6),
      heading('setup', 6, 10),
    ]);
    expect(compare(before, after).diagnostics).toEqual([]);
    expect(compare(after, before).diagnostics).toEqual([]);
  });

  it('keeps sibling moves quiet and follows the suffixed occurrence when its parent changes level', () => {
    const first = heading('first', 3, 5, 'usage');
    const second = heading('second', 3, 7, 'usage-1');
    const links = [
      link('first-ref', '../docs/guide.md#usage'),
      link('second-ref', './%67uide.md#usage-1'),
    ];
    const before = snapshot([parent, first, second], links);
    const reordered = snapshot([parent, second, { ...first, line: 9 }], links);
    expect(compare(before, reordered).diagnostics).toEqual([]);

    // Only the second Usage becomes a sibling of Install.
    const after = snapshot([{ ...parent, level: 3 }, { ...first, level: 4 }, second], links);
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        occurrenceId: 'second-ref',
        previousHeading: { headingId: 'second', ancestorIds: ['install'] },
        currentHeading: { headingId: 'second', ancestorIds: [] },
        lostParents: [{ previous: { level: 2 }, current: { level: 3 } }],
      },
    ]);
  });

  it('distinguishes repeated labels and only reports lost declared ancestors, outermost first', () => {
    const root = heading('root', 1, 1);
    const first = heading('first', 2, 2, 'usage');
    const second = heading('second', 2, 6, 'usage-1');
    const before = snapshot([root, first, second, heading('setup', 3, 7)]);
    const after = snapshot([root, first, second, heading('setup', 1, 9)]);
    expect(compare(before, after, ['first']).diagnostics).toEqual([]);
    expect(compare(before, after, ['second', 'root', 'first']).diagnostics).toMatchObject([
      {
        lostParents: [{ previous: { headingId: 'root' } }, { previous: { headingId: 'second' } }],
      },
    ]);
  });

  it('follows confirmed identities through anchor renames and a moved source without copying raw input', () => {
    const renamed = { ...promoted, anchorId: 'private label', text: 'private prose' };
    const after = snapshot(
      [heading('install', 2, 2, 'renamed'), renamed],
      [link('ref', '#private%20label', 15, guide)],
    );
    const result = compare(base, after);
    expect(result.diagnostics).toMatchObject([
      {
        status: 'hierarchy-loss',
        previousSourcePath: index,
        sourcePath: guide,
        line: 15,
        previousHeading: { headingId: 'setup' },
        currentHeading: { headingId: 'setup' },
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private|anchorId|destination|renamed/);
    expect(
      compare(base, snapshot([heading('other', 2, 3, 'install'), promoted])).diagnostics,
    ).toEqual([]);
    expect(compare(base, snapshot([parent, heading('other', 2, 8, 'setup')])).diagnostics).toEqual(
      [],
    );
  });

  it('separates missing and incomplete inventories from proven losses and known empty outlines', () => {
    for (const file of [
      { path: guide },
      { path: guide, headings: [parent, promoted], headingsComplete: false },
      { path: guide, headings: [], headingsComplete: false },
    ]) {
      const partial = { ...head, files: [file, { path: index }] };
      for (const result of [compare(base, partial), compare(partial, head)]) {
        expect(result.diagnostics).toMatchObject([
          {
            status: 'inconclusive',
            reason: 'unknown-headings',
            occurrenceId: 'ref',
            sourcePath: index,
            line: 7,
            targetPath: guide,
          },
        ]);
      }
      expect(compare(partial, snapshot([])).diagnostics).toEqual([]);
      expect(compare(base, partial, []).diagnostics).toEqual([]);
    }
  });

  it('does not pick a winner for ambiguous anchors in either revision', () => {
    const ambiguous = snapshot([parent, section, heading('duplicate', 3, 6, 'setup')]);
    for (const result of [compare(ambiguous, head), compare(base, ambiguous)]) {
      expect(result.diagnostics).toMatchObject([
        { status: 'inconclusive', reason: 'ambiguous-anchor' },
      ]);
    }
  });

  it('leaves unrelated, new, removed, broken and invalid links to other checks', () => {
    const links = [
      'guide.md',
      'guide.md#',
      'guide.md#Setup',
      'missing.md#setup',
      'guide.md#%xx',
      'https://example.test/guide.md#setup',
      '//example.test#setup',
      '/docs/guide.md#setup',
      '../../docs/guide.md#setup',
      'guide.md%00#setup',
      'guide.md/#setup',
      'guide.md#setup%00',
      'guide.md#%2573etup',
    ].map((destination, i) => link(String(i), destination));
    expect(
      compare(
        snapshot([parent, section], [...links, link('old', 'guide.md#setup')]),
        snapshot([parent, promoted], [...links, link('new', 'guide.md#setup')]),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(base, snapshot([parent, heading('setup', 2, 5, 'changed')])).diagnostics,
    ).toEqual([]);
    expect(compare(base, snapshot([promoted])).diagnostics).toEqual([]);
    expect(compare(base, head, []).diagnostics).toEqual([]);
  });

  it('rejects invalid levels, order, identities, locations and malformed inventories generically', () => {
    const invalid: MarkdownHierarchySnapshot[] = [
      ...[0, 7, 2.5, NaN].map((level) => snapshot([heading('a', level, 1)])),
      ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((line) => snapshot([heading('a', 1, line)])),
      snapshot([section, parent]),
      snapshot([parent, heading('a', 3, 3)]),
      snapshot([section, promoted]),
      snapshot([heading('', 2, 1)]),
      snapshot([heading('a', 1, 2, '')]),
      snapshot([heading('a'.repeat(257), 2, 1)]),
      snapshot([heading('a', 2, 1, 'b'.repeat(2049))]),
      {
        files: [
          { path: guide, headings: [parent] },
          { path: index, headings: [parent] },
        ],
        links: [],
      },
      { files: [{ path: index }, { path: index }], links: [] },
      { files: [{ path: '../outside' }], links: [] },
      { files: [{ path: 'x'.repeat(513) }], links: [] },
      snapshot([], [link('a', 'x'), link('a', 'y')]),
      snapshot([], [link('x', 'y', 1, 'missing')]),
      snapshot([], [link('x', 'y', 0)]),
      snapshot([], [link('x\n', 'y')]),
      snapshot([], [link('x', 'y'.repeat(2049))]),
      snapshot(new Array<MarkdownHeading>(1)),
    ];
    for (const bad of invalid) {
      expect(() => compare(bad, head)).toThrow(/^invalid normalized input$/);
      expect(() => compare(base, bad)).toThrow(/^invalid normalized input$/);
    }
    for (const ids of [['install', 'install'], [''], ['x'.repeat(257)]]) {
      expect(() => compare(base, head, ids)).toThrow(/^invalid normalized input$/);
    }
  });

  it('bounds total headings across files, files, occurrences and declared parents', () => {
    const headings = Array.from({ length: 1000 }, (_, i) => heading(String(i), 1, i + 1));
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: String(i) }));
    const links = files.map(({ path }) => link(path, '0#' + path, 1, path));
    const full = { files: [{ path: '0', headings }, ...files.slice(1)], links };
    const ids = headings.map((h) => h.headingId);
    expect(compare(full, full, ids).diagnostics).toEqual([]);
    expect(() => compare(base, { files: [...full.files, { path: guide }], links })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(base, {
        files: [
          { path: index, headings },
          { path: guide, headings: [parent] },
        ],
        links: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(base, { ...full, links: [...links, link('extra', '#0', 1, '0')] }),
    ).toThrow('invalid normalized input');
    expect(() => compare(base, head, [...ids, 'extra'])).toThrow('invalid normalized input');
  });
});

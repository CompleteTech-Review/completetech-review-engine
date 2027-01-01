import { describe, expect, it } from 'vitest';
import {
  DOC_LINK_BREAKAGE_IMPACT_VERSION,
  summarizeDocLinkBreakageImpact,
  type DocLinkTargetIdentity,
} from '../src/doc-link-breakage-impact.js';

const snapshot = (
  files: { path: string; anchors?: string[] }[],
  links: { id: string; sourcePath: string; line: number; destination: string }[],
) => ({
  files: [
    ...files,
    ...[...new Set(links.map((link) => link.sourcePath))]
      .filter((sourcePath) => !files.some((file) => file.path === sourcePath))
      .map((path) => ({ path })),
  ],
  links: links.map(({ id, ...link }) => ({ ...link, occurrenceId: id })),
});

describe('doc link breakage impact summary', () => {
  it('groups a deleted guide linked from several pages and counts repeated references separately', () => {
    const result = summarizeDocLinkBreakageImpact({
      base: snapshot(
        [{ path: 'docs/guide.md', anchors: ['setup'] }],
        [
          { id: 'home-1', sourcePath: 'docs/index.md', line: 3, destination: 'guide.md' },
          { id: 'home-2', sourcePath: 'docs/index.md', line: 7, destination: 'guide.md' },
          { id: 'faq-1', sourcePath: 'docs/faq.md', line: 4, destination: 'guide.md' },
        ],
      ),
      head: snapshot(
        [],
        [
          { id: 'home-1', sourcePath: 'docs/index.md', line: 5, destination: 'guide.md' },
          { id: 'home-2', sourcePath: 'docs/index.md', line: 11, destination: 'guide.md' },
          { id: 'faq-1', sourcePath: 'docs/faq.md', line: 9, destination: 'guide.md' },
        ],
      ),
      targets: [
        { occurrenceId: 'home-1', targetPath: 'docs/guide.md' },
        { occurrenceId: 'home-2', targetPath: 'docs/guide.md' },
        { occurrenceId: 'faq-1', targetPath: 'docs/guide.md' },
      ],
    });

    expect(result.validatorVersion).toBe(DOC_LINK_BREAKAGE_IMPACT_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.preExisting).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.otherNew).toEqual([]);
    expect(result.groups).toEqual([
      {
        code: 'missing-file',
        targetPath: 'docs/guide.md',
        occurrenceCount: 3,
        affectedDocumentCount: 2,
        affectedDocuments: ['docs/faq.md', 'docs/index.md'],
        occurrences: [
          { occurrenceId: 'faq-1', sourcePath: 'docs/faq.md', line: 9 },
          { occurrenceId: 'home-1', sourcePath: 'docs/index.md', line: 5 },
          { occurrenceId: 'home-2', sourcePath: 'docs/index.md', line: 11 },
        ],
      },
    ]);
  });

  it('keeps two missing anchors on the same file in separate target groups with head locations', () => {
    const result = summarizeDocLinkBreakageImpact({
      base: snapshot(
        [{ path: 'docs/reference.md', anchors: ['alpha', 'beta', 'keep'] }],
        [
          { id: 'a-1', sourcePath: 'docs/a.md', line: 2, destination: 'reference.md#alpha' },
          { id: 'a-2', sourcePath: 'docs/a.md', line: 10, destination: 'reference.md#beta' },
          { id: 'b-1', sourcePath: 'docs/b.md', line: 1, destination: 'reference.md#alpha' },
          { id: 'c-1', sourcePath: 'docs/c.md', line: 4, destination: 'reference.md#keep' },
        ],
      ),
      head: snapshot(
        [{ path: 'docs/reference.md', anchors: ['keep'] }],
        [
          { id: 'a-1', sourcePath: 'docs/a.md', line: 20, destination: 'reference.md#alpha' },
          { id: 'a-2', sourcePath: 'docs/a.md', line: 35, destination: 'reference.md#beta' },
          { id: 'b-1', sourcePath: 'docs/b.md', line: 8, destination: 'reference.md#alpha' },
          { id: 'c-1', sourcePath: 'docs/c.md', line: 4, destination: 'reference.md#keep' },
        ],
      ),
      targets: [
        { occurrenceId: 'a-1', targetPath: 'docs/reference.md', fragment: 'alpha' },
        { occurrenceId: 'a-2', targetPath: 'docs/reference.md', fragment: 'beta' },
        { occurrenceId: 'b-1', targetPath: 'docs/reference.md', fragment: 'alpha' },
        { occurrenceId: 'c-1', targetPath: 'docs/reference.md', fragment: 'keep' },
      ],
    });

    expect(result.groups).toEqual([
      {
        code: 'missing-anchor',
        targetPath: 'docs/reference.md',
        fragment: 'alpha',
        occurrenceCount: 2,
        affectedDocumentCount: 2,
        affectedDocuments: ['docs/a.md', 'docs/b.md'],
        occurrences: [
          { occurrenceId: 'a-1', sourcePath: 'docs/a.md', line: 20 },
          { occurrenceId: 'b-1', sourcePath: 'docs/b.md', line: 8 },
        ],
      },
      {
        code: 'missing-anchor',
        targetPath: 'docs/reference.md',
        fragment: 'beta',
        occurrenceCount: 1,
        affectedDocumentCount: 1,
        affectedDocuments: ['docs/a.md'],
        occurrences: [{ occurrenceId: 'a-2', sourcePath: 'docs/a.md', line: 35 }],
      },
    ]);
  });

  it('keeps pre-existing, inconclusive (unknown anchor inventories), and invalid-destination results separate', () => {
    const result = summarizeDocLinkBreakageImpact({
      base: snapshot(
        [
          { path: 'docs/unknown.md' },
          { path: 'docs/live.md', anchors: ['gone'] },
          { path: 'docs/index.md', anchors: [] },
        ],
        [
          { id: 'pre', sourcePath: 'docs/index.md', line: 1, destination: 'old-missing.md' },
          { id: 'inc-base', sourcePath: 'docs/index.md', line: 2, destination: 'unknown.md#sec' },
          { id: 'inc-head', sourcePath: 'docs/index.md', line: 3, destination: 'unknown.md#other' },
          { id: 'new-anchor', sourcePath: 'docs/index.md', line: 4, destination: 'live.md#gone' },
        ],
      ),
      head: snapshot(
        [
          { path: 'docs/unknown.md', anchors: [] },
          { path: 'docs/head-unknown.md' },
          { path: 'docs/live.md', anchors: [] },
          { path: 'docs/index.md', anchors: [] },
        ],
        [
          { id: 'pre', sourcePath: 'docs/index.md', line: 10, destination: 'old-missing.md' },
          { id: 'inc-base', sourcePath: 'docs/index.md', line: 12, destination: 'unknown.md#sec' },
          {
            id: 'inc-head',
            sourcePath: 'docs/index.md',
            line: 13,
            destination: 'head-unknown.md#x',
          },
          { id: 'new-anchor', sourcePath: 'docs/index.md', line: 14, destination: 'live.md#gone' },
          { id: 'bad-dest', sourcePath: 'docs/index.md', line: 15, destination: '/absolute.md' },
        ],
      ),
      targets: [
        { occurrenceId: 'pre', targetPath: 'docs/old-missing.md' },
        { occurrenceId: 'inc-base', targetPath: 'docs/unknown.md', fragment: 'sec' },
        { occurrenceId: 'inc-head', targetPath: 'docs/head-unknown.md', fragment: 'x' },
        { occurrenceId: 'new-anchor', targetPath: 'docs/live.md', fragment: 'gone' },
      ],
    });

    expect(result.groups).toEqual([
      {
        code: 'missing-anchor',
        targetPath: 'docs/live.md',
        fragment: 'gone',
        occurrenceCount: 1,
        affectedDocumentCount: 1,
        affectedDocuments: ['docs/index.md'],
        occurrences: [{ occurrenceId: 'new-anchor', sourcePath: 'docs/index.md', line: 14 }],
      },
    ]);
    expect(result.preExisting).toEqual([
      {
        status: 'pre-existing',
        code: 'missing-file',
        occurrenceId: 'pre',
        sourcePath: 'docs/index.md',
        line: 10,
      },
    ]);
    expect(result.inconclusive).toEqual([
      {
        status: 'inconclusive',
        code: 'missing-anchor',
        occurrenceId: 'inc-base',
        sourcePath: 'docs/index.md',
        line: 12,
      },
      {
        status: 'inconclusive',
        code: 'unknown-anchors',
        occurrenceId: 'inc-head',
        sourcePath: 'docs/index.md',
        line: 13,
      },
    ]);
    expect(result.otherNew).toEqual([
      {
        status: 'new',
        code: 'invalid-destination',
        occurrenceId: 'bad-dest',
        sourcePath: 'docs/index.md',
        line: 15,
      },
    ]);
  });

  it('produces identical output when files, links, and target mappings are shuffled', () => {
    const baseFiles = [
      { path: 'docs/guide.md', anchors: ['intro', 'usage'] },
      { path: 'docs/a.md', anchors: [] },
      { path: 'docs/b.md', anchors: [] },
    ];
    const baseLinks = [
      { id: 'l1', sourcePath: 'docs/a.md', line: 1, destination: 'guide.md#intro' },
      { id: 'l2', sourcePath: 'docs/b.md', line: 2, destination: 'guide.md#intro' },
      { id: 'l3', sourcePath: 'docs/a.md', line: 5, destination: 'guide.md#usage' },
    ];
    const headFiles = [
      { path: 'docs/a.md', anchors: [] },
      { path: 'docs/b.md', anchors: [] },
    ];
    const headLinks = [
      { id: 'l1', sourcePath: 'docs/a.md', line: 3, destination: 'guide.md#intro' },
      { id: 'l2', sourcePath: 'docs/b.md', line: 6, destination: 'guide.md#intro' },
      { id: 'l3', sourcePath: 'docs/a.md', line: 9, destination: 'guide.md#usage' },
    ];
    const targets: DocLinkTargetIdentity[] = [
      { occurrenceId: 'l1', targetPath: 'docs/guide.md' },
      { occurrenceId: 'l2', targetPath: 'docs/guide.md' },
      { occurrenceId: 'l3', targetPath: 'docs/guide.md' },
    ];

    const forward = summarizeDocLinkBreakageImpact({
      base: snapshot(baseFiles, baseLinks),
      head: snapshot(headFiles, headLinks),
      targets,
    });
    const shuffled = summarizeDocLinkBreakageImpact({
      base: snapshot([...baseFiles].reverse(), [...baseLinks].reverse()),
      head: snapshot([...headFiles].reverse(), [...headLinks].reverse()),
      targets: [...targets].reverse(),
    });

    expect(shuffled).toEqual(forward);
  });

  it('rejects duplicate, unbound, missing, and invalid occurrence mappings', () => {
    const base = snapshot(
      [{ path: 'docs/guide.md', anchors: ['intro'] }],
      [{ id: 'l1', sourcePath: 'docs/index.md', line: 1, destination: 'guide.md#intro' }],
    );
    const head = snapshot(
      [{ path: 'docs/guide.md', anchors: [] }],
      [{ id: 'l1', sourcePath: 'docs/index.md', line: 2, destination: 'guide.md#intro' }],
    );

    // Duplicate target mapping
    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: [
          { occurrenceId: 'l1', targetPath: 'docs/guide.md', fragment: 'intro' },
          { occurrenceId: 'l1', targetPath: 'docs/guide.md', fragment: 'intro' },
        ],
      }),
    ).toThrow('invalid normalized input');

    // Unbound target mapping (not in head.links)
    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: [
          { occurrenceId: 'l1', targetPath: 'docs/guide.md', fragment: 'intro' },
          { occurrenceId: 'ghost', targetPath: 'docs/other.md' },
        ],
      }),
    ).toThrow('invalid normalized input');

    // Missing target mapping for newly missing anchor
    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: [],
      }),
    ).toThrow('invalid normalized input');

    // Missing fragment on missing-anchor target mapping
    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: [{ occurrenceId: 'l1', targetPath: 'docs/guide.md' }],
      }),
    ).toThrow('invalid normalized input');

    // Invalid targetPath
    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: [{ occurrenceId: 'l1', targetPath: '../escape.md', fragment: 'intro' }],
      }),
    ).toThrow('invalid normalized input');
  });

  it('enforces bounded array limits on targets', () => {
    const base = snapshot([{ path: 'docs/index.md', anchors: [] }], []);
    const head = snapshot([{ path: 'docs/index.md', anchors: [] }], []);
    const tooManyTargets: DocLinkTargetIdentity[] = Array.from({ length: 1001 }, (_, i) => ({
      occurrenceId: `occ-${i}`,
      targetPath: 'docs/index.md',
    }));

    expect(() =>
      summarizeDocLinkBreakageImpact({
        base,
        head,
        targets: tooManyTargets,
      }),
    ).toThrow('invalid normalized input');
  });
});

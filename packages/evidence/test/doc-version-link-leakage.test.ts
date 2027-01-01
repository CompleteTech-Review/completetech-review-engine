import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectDocVersionLinkLeakage } from '../src/doc-version-link-leakage.js';

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/doc-version-link-leakage-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  releases: { id: string; path: string }[];
  sharedRoots: string[];
  permittedCrossRelease: { from: string; to: string }[];
  cases: {
    id: string;
    base: { files: string[]; links: never[] };
    head: { files: string[]; links: never[] };
    headInventoryComplete?: boolean;
    expected: unknown[];
  }[];
};

describe('versioned documentation link leakage', () => {
  it('replays the local fixture by exact witness and reports scorable precision and recall', () => {
    const expectedIds = [
      'clean-approved-and-shared',
      'missing-destination-and-partial-inventory',
      'new-leak-with-exact-witness',
    ];
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(expectedIds);
    const expected = corpus.cases.flatMap((item) => item.expected);
    const actual = corpus.cases.flatMap((item) =>
      detectDocVersionLinkLeakage({
        ...item,
        releases: corpus.releases,
        sharedRoots: corpus.sharedRoots,
        permittedCrossRelease: corpus.permittedCrossRelease,
      }).diagnostics.filter((entry) => entry.status !== 'inconclusive'),
    );
    const key = (item: unknown) => JSON.stringify(item);
    const actualKeys = actual.map(key);
    const expectedKeys = expected.map(key);
    const tp = expectedKeys.filter((item) => actualKeys.includes(item)).length;
    expect({ tp, fp: actual.length - tp, fn: expected.length - tp }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
    });
  });

  it('uses segment boundaries and the most specific unambiguous release root', () => {
    const result = detectDocVersionLinkLeakage({
      releases: corpus.releases,
      base: { files: [], links: [] },
      head: {
        files: ['docs/v1/a.md', 'docs/v10/b.md', 'docs/v2/index.md', 'docs/v2/guide/page.md'],
        links: [
          {
            occurrenceId: 'v10-boundary',
            sourcePath: 'docs/v1/a.md',
            line: 1,
            destination: '../v10/b.md',
          },
          {
            occurrenceId: 'nested',
            sourcePath: 'docs/v2/index.md',
            line: 2,
            destination: 'guide/page.md',
          },
        ],
      },
    });
    expect(result.diagnostics).toMatchObject([
      {
        occurrenceId: 'nested',
        sourceReleaseId: 'v2',
        destinationReleaseId: 'v2-guide',
        destinationPath: 'docs/v2/guide/page.md',
        line: 2,
      },
      {
        occurrenceId: 'v10-boundary',
        sourceReleaseId: 'v1',
        destinationReleaseId: 'v10',
        destinationPath: 'docs/v10/b.md',
        line: 1,
      },
    ]);
  });

  it('treats coordinated release copies as clean when the resolved destination stays in the source release', () => {
    const result = detectDocVersionLinkLeakage({
      releases: corpus.releases,
      base: {
        files: ['docs/v1/a.md', 'docs/v1/guide.md'],
        links: [
          { occurrenceId: 'copy', sourcePath: 'docs/v1/a.md', line: 1, destination: 'guide.md' },
        ],
      },
      head: {
        files: ['docs/v1/a.md', 'docs/v1/guide.md', 'docs/v10/a.md', 'docs/v10/guide.md'],
        links: [
          { occurrenceId: 'copy', sourcePath: 'docs/v1/a.md', line: 8, destination: 'guide.md' },
        ],
      },
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate identities, malformed paths and unsafe links', () => {
    const base = { files: ['docs/v1/a.md'], links: [] };
    for (const head of [
      {
        files: ['docs/v1/a.md'],
        links: [
          { occurrenceId: 'x', sourcePath: 'docs/v1/a.md', line: 1, destination: '../v10/a.md' },
          { occurrenceId: 'x', sourcePath: 'docs/v1/a.md', line: 2, destination: '../v10/a.md' },
        ],
      },
      {
        files: ['docs/v1/a.md'],
        links: [
          {
            occurrenceId: 'x',
            sourcePath: 'docs/v1/a.md',
            line: 1,
            destination: '../../../outside.md',
          },
        ],
      },
    ])
      expect(() => detectDocVersionLinkLeakage({ releases: corpus.releases, base, head })).toThrow(
        'invalid normalized input',
      );
  });
});

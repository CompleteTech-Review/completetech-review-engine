import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownSectionScopeDrift as run,
  MARKDOWN_SECTION_SCOPE_DRIFT_VERSION,
} from '../src/markdown-section-scope-drift.js';
import type {
  MarkdownSectionSnapshot,
  MarkdownSectionLink,
  MarkdownSectionScopeDiagnostic,
} from '../src/markdown-section-scope-drift.js';

type Case = {
  id: string;
  previous: MarkdownSectionSnapshot;
  current: MarkdownSectionSnapshot;
  links: MarkdownSectionLink[];
  previousComplete?: boolean;
  currentComplete?: boolean;
  expected: Omit<
    MarkdownSectionScopeDiagnostic,
    'sourcePath' | 'sourceLine' | 'targetPath' | 'targetAnchor'
  >[];
};
type Corpus = { schemaVersion: number; corpusId: string; cases: Case[]; unknownLabels: string[] };
const path = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/markdown-section-scope-drift-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;
const heading = (
  headingId: string,
  path: string,
  anchor: string,
  level: number,
  line: number,
  sectionId?: string,
) => ({ headingId, path, anchor, level, line, ...(sectionId ? { sectionId } : {}) });
const files = (
  headings: ReturnType<typeof heading>[],
  ref = 'docs/ref.md',
): MarkdownSectionSnapshot => ({
  files: [
    { path: 'docs/api.md', anchors: headings.map((h) => h.anchor) },
    { path: ref, anchors: [] },
  ],
  headings,
});
const link = (destination: string, sourcePath = 'docs/ref.md') => [
  { occurrenceId: 'ref-1', sourcePath, line: 8, destination },
];

describe('Markdown section scope drift', () => {
  it('preserves section scope across heading insertions and reports moved subsection ancestry', () => {
    const previous = files([
      heading('api', 'docs/api.md', 'api', 1, 1, 'api-v1'),
      heading('intro', 'docs/api.md', 'intro', 2, 4),
    ]);
    const inserted = files([
      heading('api', 'docs/api.md', 'api', 1, 1, 'api-v1'),
      heading('new', 'docs/api.md', 'new', 2, 3),
      heading('intro', 'docs/api.md', 'intro', 3, 7),
    ]);
    expect(run({ previous, current: inserted, links: link('api.md#intro') }).diagnostics).toEqual(
      [],
    );
    const moved = files([
      heading('api', 'docs/api.md', 'api', 1, 1, 'api-v1'),
      heading('v2', 'docs/api.md', 'v2', 2, 4, 'api-v2'),
      heading('intro', 'docs/api.md', 'intro', 3, 7),
    ]);
    expect(
      run({ previous, current: moved, links: link('api.md#intro') }).diagnostics[0],
    ).toMatchObject({
      status: 'drift',
      previousSectionId: 'api-v1',
      currentSectionId: 'api-v2',
      previousTargetLine: 4,
      currentTargetLine: 7,
    });
  });

  it('keeps repeated titles ambiguous, resolves relative links, and separates incomplete inventories', () => {
    const duplicate = files([
      heading('a', 'docs/api.md', 'same', 1, 1, 'a'),
      heading('b', 'docs/api.md', 'same', 1, 5, 'b'),
    ]);
    expect(
      run({ previous: duplicate, current: duplicate, links: link('../docs/api.md#same') })
        .diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'ambiguous-target' });
    const simple = files([heading('api', 'docs/api.md', 'intro', 1, 2, 'api-v1')]);
    expect(
      run({ previous: simple, current: simple, links: link('./api.md#intro') }).diagnostics,
    ).toEqual([]);
    expect(
      run({
        previous: simple,
        current: simple,
        links: link('api.md#intro'),
        previousComplete: false,
      }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'incomplete-inventory' });
  });

  it('replays independent clean and defect labels with exact witness scoring and unknowns separate', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('markdown-section-scope-drift-v1');
    const ids = corpus.cases.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    const expected: string[] = [];
    const actual: string[] = [];
    const unknowns: string[] = [];
    for (const item of corpus.cases) {
      const result = run(item);
      expect(result.helperVersion).toBe(MARKDOWN_SECTION_SCOPE_DRIFT_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      const got = result.diagnostics.map((d) => JSON.stringify(d));
      const labels = item.expected.map((d) =>
        JSON.stringify({
          ...d,
          sourcePath: item.links[0]!.sourcePath,
          sourceLine: item.links[0]!.line,
          targetPath: 'docs/api.md',
          targetAnchor: 'target',
        }),
      );
      // Corpus expected witnesses carry complete diagnostic records and are compared verbatim below.
      expect(got).toEqual(labels);
      expected.push(...labels);
      actual.push(...got);
      unknowns.push(
        ...result.diagnostics.filter((d) => d.status === 'unknown').map((d) => JSON.stringify(d)),
      );
    }
    expect(actual).toEqual(expected);
    expect(unknowns).toHaveLength(corpus.unknownLabels.length);
  });
});

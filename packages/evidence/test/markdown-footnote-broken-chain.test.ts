import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MarkdownFootnoteCycleSnapshot } from '../src/markdown-footnote-cycles.js';
import {
  MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION,
  compareMarkdownFootnoteBrokenChains,
  type MarkdownFootnoteBrokenChainUncertaintyReason,
} from '../src/markdown-footnote-broken-chain.js';

const use = (
  occurrenceId: string,
  label: string,
  line: number,
  documentPath = 'docs/readme.md',
  owner?: { documentPath: string; label: string },
) => ({
  occurrenceId,
  label,
  line,
  documentPath,
  ...(owner ? { owner } : {}),
});

const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});

const snapshot = (
  uses: readonly ReturnType<typeof use>[],
  definitions: readonly ReturnType<typeof definition>[],
  complete = true,
): MarkdownFootnoteCycleSnapshot => ({ complete, uses, definitions });

const normalizeLabel = (label: string) => label.trim().toLocaleLowerCase('en-US');

interface CorpusExpected {
  readonly documentPath: string;
  readonly rootOccurrenceId: string;
  readonly endpointOccurrenceId: string;
  readonly resolution: string;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly category: 'seeded' | 'clean' | 'uncertain';
  readonly base: MarkdownFootnoteCycleSnapshot;
  readonly head: MarkdownFootnoteCycleSnapshot;
  readonly expected: readonly CorpusExpected[];
  readonly expectedUncertainties: readonly MarkdownFootnoteBrokenChainUncertaintyReason[];
}

interface CorpusFixture {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly agentId: string;
  readonly checkerVersion: string;
  readonly externalFloorStatus: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = resolve(
  process.cwd(),
  '../../fixtures/evaluation/markdown-footnote-broken-chain-v1/corpus.json',
);

describe('Markdown footnote broken-chain regressions', () => {
  it('traces a removed leaf back to two visible body roots with static_tool evidence', () => {
    const base = snapshot(
      [
        use('root-a', 'shared', 2),
        use('root-b', 'shared', 5),
        use('shared-leaf', 'leaf', 12, 'docs/readme.md', {
          documentPath: 'docs/readme.md',
          label: 'shared',
        }),
      ],
      [definition('shared', 10), definition('leaf', 20)],
    );
    const head = snapshot([...base.uses], [definition('shared', 10)]);

    const result = compareMarkdownFootnoteBrokenChains({ base, head });
    expect(result.validatorVersion).toBe(MARKDOWN_FOOTNOTE_BROKEN_CHAIN_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.uncertainties).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'new-reachable-broken-reference',
        resolution: 'missing-definition',
        rootOccurrenceId: 'root-a',
        endpointOccurrenceId: 'shared-leaf',
        documentPath: 'docs/readme.md',
        rootLine: 2,
        endpointLabel: 'leaf',
        endpointLine: 12,
        witness: [
          { occurrenceId: 'root-a', documentPath: 'docs/readme.md', label: 'shared', line: 2 },
          { occurrenceId: 'shared-leaf', documentPath: 'docs/readme.md', label: 'leaf', line: 12 },
        ],
      },
      {
        code: 'new-reachable-broken-reference',
        resolution: 'missing-definition',
        rootOccurrenceId: 'root-b',
        endpointOccurrenceId: 'shared-leaf',
        documentPath: 'docs/readme.md',
        rootLine: 5,
        endpointLabel: 'leaf',
        endpointLine: 12,
        witness: [
          { occurrenceId: 'root-b', documentPath: 'docs/readme.md', label: 'shared', line: 5 },
          { occurrenceId: 'shared-leaf', documentPath: 'docs/readme.md', label: 'leaf', line: 12 },
        ],
      },
    ]);
  });

  it('reports one deterministic shortest witness across a diamond without enumerating all paths', () => {
    const uses = [
      use('root', 'start', 1),
      use('start-to-left', 'left', 11, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'start',
      }),
      use('start-to-right', 'right', 12, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'start',
      }),
      use('left-to-mid', 'mid', 21, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'left',
      }),
      use('right-to-mid', 'mid', 31, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'right',
      }),
      use('mid-to-leaf', 'leaf', 41, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'mid',
      }),
    ];
    const base = snapshot(uses, [
      definition('start', 10),
      definition('left', 20),
      definition('right', 30),
      definition('mid', 40),
      definition('leaf', 50),
    ]);
    const head = snapshot(uses, [
      definition('start', 10),
      definition('left', 20),
      definition('right', 30),
      definition('mid', 40),
    ]);

    const result = compareMarkdownFootnoteBrokenChains({ base, head });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.witness.map((step) => step.occurrenceId)).toEqual([
      'root',
      'start-to-left',
      'left-to-mid',
      'mid-to-leaf',
    ]);
  });

  it('handles a cycle with a broken exit and honors caller-normalized labels', () => {
    const doc = 'docs/cycle.md';
    const uses = [
      use('root', normalizeLabel('A'), 1, doc),
      use('a-to-b', normalizeLabel('B'), 11, doc, {
        documentPath: doc,
        label: normalizeLabel('a'),
      }),
      use('b-to-a', normalizeLabel('a'), 21, doc, {
        documentPath: doc,
        label: normalizeLabel('B'),
      }),
      use('b-to-exit', normalizeLabel('EXIT'), 22, doc, {
        documentPath: doc,
        label: normalizeLabel('b'),
      }),
    ];
    const base = snapshot(uses, [
      definition('a', 10, doc),
      definition('b', 20, doc),
      definition('exit', 30, doc),
    ]);
    const head = snapshot(uses, [definition('a', 10, doc), definition('b', 20, doc)]);

    const result = compareMarkdownFootnoteBrokenChains({ base, head });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      rootOccurrenceId: 'root',
      endpointOccurrenceId: 'b-to-exit',
      resolution: 'missing-definition',
    });
    expect(result.diagnostics[0]?.witness.map((step) => step.occurrenceId)).toEqual([
      'root',
      'a-to-b',
      'b-to-exit',
    ]);
  });

  it('ignores unreachable definitions and isolates identical labels across documents', () => {
    const base = snapshot(
      [
        use('a-root', 'note', 1, 'docs/a.md'),
        use('a-leaf', 'leaf', 11, 'docs/a.md', { documentPath: 'docs/a.md', label: 'note' }),
        use('b-root', 'note', 1, 'docs/b.md'),
        use('b-leaf', 'leaf', 11, 'docs/b.md', { documentPath: 'docs/b.md', label: 'note' }),
        use('orphan-leaf', 'missing', 51, 'docs/b.md', {
          documentPath: 'docs/b.md',
          label: 'orphan',
        }),
      ],
      [
        definition('note', 10, 'docs/a.md'),
        definition('leaf', 20, 'docs/a.md'),
        definition('note', 10, 'docs/b.md'),
        definition('leaf', 20, 'docs/b.md'),
        definition('orphan', 50, 'docs/b.md'),
      ],
    );
    const head = snapshot(base.uses, [
      definition('note', 10, 'docs/a.md'),
      definition('note', 10, 'docs/b.md'),
      definition('leaf', 20, 'docs/b.md'),
      definition('orphan', 50, 'docs/b.md'),
    ]);

    const result = compareMarkdownFootnoteBrokenChains({ base, head });
    expect(result.diagnostics.map((d) => [d.documentPath, d.rootOccurrenceId])).toEqual([
      ['docs/a.md', 'a-root'],
    ]);
  });

  it('suppresses pre-existing broken chains even when line numbers change', () => {
    const base = snapshot(
      [
        use('root', 'outer', 2),
        use('outer-missing', 'gone', 12, 'docs/readme.md', {
          documentPath: 'docs/readme.md',
          label: 'outer',
        }),
      ],
      [definition('outer', 10)],
    );
    const head = snapshot(
      [
        use('root', 'outer', 9),
        use('outer-missing', 'gone', 29, 'docs/readme.md', {
          documentPath: 'docs/readme.md',
          label: 'outer',
        }),
      ],
      [definition('outer', 25)],
    );

    const result = compareMarkdownFootnoteBrokenChains({ base, head });
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('reports uncertainty explicitly for ambiguous ownership, incomplete inventories, and traversal limits', () => {
    const incomplete = compareMarkdownFootnoteBrokenChains({
      base: snapshot([], [], false),
      head: snapshot(
        [
          use('root', 'outer', 2),
          use('outer-missing', 'gone', 12, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'outer',
          }),
        ],
        [definition('outer', 10)],
      ),
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.uncertainties.map((u) => u.reason)).toContain('incomplete-inventory');

    const ambiguousOwner = compareMarkdownFootnoteBrokenChains({
      base: snapshot([], []),
      head: snapshot(
        [
          use('root', 'dup', 2),
          use('dup-edge', 'gone', 12, 'docs/readme.md', {
            documentPath: 'docs/readme.md',
            label: 'dup',
          }),
        ],
        [definition('dup', 10), definition('dup', 15)],
      ),
    });
    expect(ambiguousOwner.diagnostics).toEqual([]);
    expect(ambiguousOwner.uncertainties.map((u) => u.reason)).toEqual([
      'ambiguous-owner',
      'ambiguous-root',
    ]);

    const limited = compareMarkdownFootnoteBrokenChains({
      base: snapshot(
        [
          use('root', 'n1', 1),
          use('e1', 'n2', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'n1' }),
          use('e2', 'n3', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'n2' }),
        ],
        [definition('n1', 10), definition('n2', 20), definition('n3', 30)],
      ),
      head: snapshot(
        [
          use('root', 'n1', 1),
          use('e1', 'n2', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'n1' }),
          use('e2', 'n3', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'n2' }),
        ],
        [definition('n1', 10), definition('n2', 20)],
      ),
      maxTraversal: 1,
    });
    expect(limited.diagnostics).toEqual([]);
    expect(limited.uncertainties.map((u) => u.reason)).toContain('traversal-limit');
  });

  it('validates traversal limits and malformed snapshot inputs', () => {
    expect(() =>
      compareMarkdownFootnoteBrokenChains({
        base: snapshot([], []),
        head: snapshot([], []),
        maxTraversal: 0,
      }),
    ).toThrow('invalid normalized input');
  });

  it('scores local precision and recall on the evaluation corpus while tracking uncertainty separately', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFixture;
    expect(corpus.externalFloorStatus).toBe('open');

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let uncertaintyCases = 0;

    for (const testCase of corpus.cases) {
      const result = compareMarkdownFootnoteBrokenChains({
        base: testCase.base,
        head: testCase.head,
      });

      const actualReasons = new Set(result.uncertainties.map((entry) => entry.reason));
      for (const expectedReason of testCase.expectedUncertainties) {
        expect(actualReasons.has(expectedReason), `${testCase.id}: ${expectedReason}`).toBe(true);
      }
      if (testCase.category === 'uncertain') {
        expect(
          result.uncertainties.length,
          `${testCase.id} must record uncertainty`,
        ).toBeGreaterThan(0);
        expect(result.diagnostics, `${testCase.id} must not emit certain diagnostics`).toEqual([]);
        uncertaintyCases += 1;
        continue;
      }

      const expectedKeys = new Set(
        testCase.expected.map(
          (item) =>
            `${item.documentPath}\0${item.rootOccurrenceId}\0${item.endpointOccurrenceId}\0${item.resolution}`,
        ),
      );
      const actualKeys = new Set(
        result.diagnostics.map(
          (item) =>
            `${item.documentPath}\0${item.rootOccurrenceId}\0${item.endpointOccurrenceId}\0${item.resolution}`,
        ),
      );

      for (const key of actualKeys) {
        if (expectedKeys.has(key)) truePositives += 1;
        else falsePositives += 1;
      }
      for (const key of expectedKeys) {
        if (!actualKeys.has(key)) falseNegatives += 1;
      }
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    expect(uncertaintyCases).toBe(2);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});

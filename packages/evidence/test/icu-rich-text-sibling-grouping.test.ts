import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS,
  compareIcuRichTextArgumentScope,
  type IcuRichTextArgumentScopeInput,
  type IcuRichTextArgumentScopeObservation,
  type IcuRichTextScopeBranch,
  type IcuRichTextScopeNode,
} from '../src/icu-rich-text-argument-scope.js';
import {
  ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS,
  ICU_RICH_TEXT_SIBLING_GROUPING_VERSION,
  compareIcuRichTextSiblingGrouping,
  type IcuRichTextSiblingGroupingDiagnostic,
} from '../src/icu-rich-text-sibling-grouping.js';

const sourceLoc = { file: 'en.json', line: 10, column: 2 };
const targetLoc = { file: 'fr.json', line: 14, column: 5 };

const arg = (name: string, location?: typeof sourceLoc): IcuRichTextScopeNode => ({
  kind: 'argument',
  name,
  ...(location ? { location } : {}),
});

const tag = (
  id: string,
  children: readonly IcuRichTextScopeNode[] = [],
  location?: typeof sourceLoc,
): IcuRichTextScopeNode => ({
  kind: 'tag',
  id,
  children,
  ...(location ? { location } : {}),
});

const plural = (
  name: string,
  branches: readonly IcuRichTextScopeBranch[],
): IcuRichTextScopeNode => ({
  kind: 'plural',
  name,
  branches,
});

const select = (
  name: string,
  branches: readonly IcuRichTextScopeBranch[],
): IcuRichTextScopeNode => ({
  kind: 'select',
  name,
  branches,
});

const obs = (
  messageId: string,
  nodes: readonly IcuRichTextScopeNode[],
  location = sourceLoc,
): IcuRichTextArgumentScopeObservation => ({
  messageId,
  location,
  status: 'parsed',
  nodes,
});

const input = (
  source: readonly IcuRichTextArgumentScopeObservation[],
  target: readonly IcuRichTextArgumentScopeObservation[],
): IcuRichTextArgumentScopeInput => ({
  source,
  target,
});

const INCONCLUSIVE_CODES = new Set<IcuRichTextSiblingGroupingDiagnostic['code']>([
  'syntax-unavailable',
  'unsupported-syntax',
  'missing-message',
  'missing-source-message',
  'unmatched-branch',
  'ambiguous-branch',
  'ambiguous-parent',
  'tag-tree-changed',
  'argument-count-changed',
]);

interface CorpusLabel {
  readonly messageId: string;
  readonly selectorPath: readonly string[];
  readonly outcome: 'mismatch' | 'clean' | 'inconclusive';
}

interface CorpusCase {
  readonly id: string;
  readonly category: 'seeded' | 'clean' | 'inconclusive';
  readonly description: string;
  readonly input: IcuRichTextArgumentScopeInput;
  readonly expectedLabels: readonly CorpusLabel[];
}

interface CorpusFile {
  readonly version: number;
  readonly evidenceLevel: string;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

function labelOutcome(
  diagnostics: readonly IcuRichTextSiblingGroupingDiagnostic[],
  messageId: string,
  selectorPath: readonly string[],
): 'mismatch' | 'clean' | 'inconclusive' {
  const pathKey = selectorPath.join('\u0000');
  const matching = diagnostics.filter(
    (d) => d.messageId === messageId && (d.selectorPath?.join('\u0000') ?? '') === pathKey,
  );
  if (matching.some((d) => INCONCLUSIVE_CODES.has(d.code))) return 'inconclusive';
  if (matching.some((d) => d.code === 'sibling-grouping-mismatch')) return 'mismatch';
  return 'clean';
}

describe('ICU rich text sibling grouping', () => {
  it('reuses the existing ICU argument scope depth and node limits', () => {
    expect(ICU_RICH_TEXT_SIBLING_GROUPING_VERSION).toBe('1.0.0');
    expect(ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS).toBe(ICU_RICH_TEXT_ARGUMENT_SCOPE_LIMITS);
  });

  it('detects a merge that icu-rich-text-argument-scope treats as equivalent', () => {
    const pair = input(
      [obs('links', [tag('link', [arg('first')]), tag('link', [arg('second')])])],
      [obs('links', [tag('link', [arg('first'), arg('second')]), tag('link', [])], targetLoc)],
    );

    const baseline = compareIcuRichTextArgumentScope(pair);
    expect(baseline.status).toBe('checked');
    expect(baseline.diagnostics).toEqual([]);

    const result = compareIcuRichTextSiblingGrouping(pair);
    expect(result.validatorVersion).toBe(ICU_RICH_TEXT_SIBLING_GROUPING_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'sibling-grouping-mismatch',
        messageId: 'links',
        tagId: 'link',
        selectorPath: [],
        tagPath: ['link'],
        sourceSignatures: ['[["first",1]]', '[["second",1]]'],
        targetSignatures: ['[["first",1],["second",1]]', '[]'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('detects a split from one combined link into two separate links', () => {
    const result = compareIcuRichTextSiblingGrouping(
      input(
        [obs('split', [tag('link', [arg('a'), arg('b')]), tag('link', [])])],
        [obs('split', [tag('link', [arg('a')]), tag('link', [arg('b')])], targetLoc)],
      ),
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'sibling-grouping-mismatch',
        messageId: 'split',
        tagId: 'link',
        selectorPath: [],
        tagPath: ['link'],
        sourceSignatures: ['[["a",1],["b",1]]', '[]'],
        targetSignatures: ['[["a",1]]', '[["b",1]]'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('permits swapped intact sibling links and inner argument reordering', () => {
    const result = compareIcuRichTextSiblingGrouping(
      input(
        [obs('swap', [tag('link', [arg('first')]), tag('link', [arg('second'), arg('third')])])],
        [
          obs(
            'swap',
            [tag('link', [arg('third'), arg('second')]), tag('link', [arg('first')])],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('detects redistribution of repeated identical arguments across sibling tags', () => {
    const result = compareIcuRichTextSiblingGrouping(
      input(
        [obs('repeat', [tag('link', [arg('count')]), tag('link', [arg('count')])])],
        [obs('repeat', [tag('link', [arg('count'), arg('count')]), tag('link', [])], targetLoc)],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'sibling-grouping-mismatch',
        messageId: 'repeat',
        tagId: 'link',
        selectorPath: [],
        tagPath: ['link'],
        sourceSignatures: ['[["count",1]]', '[["count",1]]'],
        targetSignatures: ['[["count",2]]', '[]'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('isolates nested selector branches when comparing sibling grouping', () => {
    const result = compareIcuRichTextSiblingGrouping(
      input(
        [
          obs('nested', [
            select('role', [
              {
                selector: 'admin',
                children: [
                  plural('count', [
                    {
                      selector: 'one',
                      children: [tag('link', [arg('a')]), tag('link', [arg('b')])],
                    },
                    {
                      selector: 'other',
                      children: [tag('link', [arg('a')]), tag('link', [arg('b')])],
                    },
                  ]),
                ],
              },
            ]),
          ]),
        ],
        [
          obs(
            'nested',
            [
              select('role', [
                {
                  selector: 'admin',
                  children: [
                    plural('count', [
                      {
                        selector: 'one',
                        children: [tag('link', [arg('b')]), tag('link', [arg('a')])],
                      },
                      {
                        selector: 'other',
                        children: [tag('link', [arg('a'), arg('b')]), tag('link', [])],
                      },
                    ]),
                  ],
                },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'sibling-grouping-mismatch',
        messageId: 'nested',
        tagId: 'link',
        selectorPath: ['select:role=admin', 'plural:count=other'],
        tagPath: ['link'],
        sourceSignatures: ['[["a",1]]', '[["b",1]]'],
        targetSignatures: ['[["a",1],["b",1]]', '[]'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('stays inconclusive when repeated sibling tags have nested tags or selectors', () => {
    const nestedTagResult = compareIcuRichTextSiblingGrouping(
      input(
        [
          obs('cards', [
            tag('card', [tag('link', [arg('a')])]),
            tag('card', [tag('link', [arg('b')])]),
          ]),
        ],
        [
          obs(
            'cards',
            [tag('card', [tag('link', [arg('a'), arg('b')])]), tag('card', [tag('link', [])])],
            targetLoc,
          ),
        ],
      ),
    );

    expect(nestedTagResult.status).toBe('inconclusive');
    expect(nestedTagResult.diagnostics).toEqual([
      {
        code: 'ambiguous-parent',
        messageId: 'cards',
        tagId: 'card',
        selectorPath: [],
        tagPath: ['card'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);

    const nestedSelectorResult = compareIcuRichTextSiblingGrouping(
      input(
        [
          obs('sel-cards', [
            tag('card', [select('kind', [{ selector: 'a', children: [arg('x')] }])]),
            tag('card', [arg('y')]),
          ]),
        ],
        [
          obs(
            'sel-cards',
            [
              tag('card', [select('kind', [{ selector: 'a', children: [arg('x')] }])]),
              tag('card', [arg('y')]),
            ],
            targetLoc,
          ),
        ],
      ),
    );

    expect(nestedSelectorResult.status).toBe('inconclusive');
    expect(nestedSelectorResult.diagnostics[0]?.code).toBe('ambiguous-parent');
  });

  it('keeps unavailable, unsupported, missing, and changed structures inconclusive', () => {
    const unavailable = compareIcuRichTextSiblingGrouping(
      input(
        [obs('m', [tag('link', [arg('a')])])],
        [{ messageId: 'm', location: targetLoc, status: 'unavailable' }],
      ),
    );
    expect(unavailable.status).toBe('inconclusive');
    expect(unavailable.diagnostics[0]?.code).toBe('syntax-unavailable');

    const unsupported = compareIcuRichTextSiblingGrouping(
      input(
        [{ messageId: 'm', location: sourceLoc, status: 'unsupported' }],
        [obs('m', [tag('link', [arg('a')])], targetLoc)],
      ),
    );
    expect(unsupported.status).toBe('inconclusive');
    expect(unsupported.diagnostics[0]?.code).toBe('unsupported-syntax');

    const missingTarget = compareIcuRichTextSiblingGrouping(
      input([obs('m', [tag('link', [arg('a')])])], []),
    );
    expect(missingTarget.status).toBe('inconclusive');
    expect(missingTarget.diagnostics[0]?.code).toBe('missing-message');

    const missingSource = compareIcuRichTextSiblingGrouping(
      input([], [obs('m', [tag('link', [arg('a')])], targetLoc)]),
    );
    expect(missingSource.status).toBe('inconclusive');
    expect(missingSource.diagnostics[0]?.code).toBe('missing-source-message');

    const tagChanged = compareIcuRichTextSiblingGrouping(
      input(
        [obs('m', [tag('link', [arg('a'), arg('b')])])],
        [obs('m', [tag('link', [arg('a')]), tag('link', [arg('b')])], targetLoc)],
      ),
    );
    expect(tagChanged.status).toBe('inconclusive');
    expect(tagChanged.diagnostics[0]?.code).toBe('tag-tree-changed');

    const countChanged = compareIcuRichTextSiblingGrouping(
      input(
        [obs('m', [tag('link', [arg('a')]), tag('link', [arg('b')])])],
        [obs('m', [tag('link', [arg('a')]), tag('link', [arg('b')]), arg('c')], targetLoc)],
      ),
    );
    expect(countChanged.status).toBe('inconclusive');
    expect(countChanged.diagnostics[0]?.code).toBe('argument-count-changed');
  });

  it('rejects malformed fields, cycles, shared references, and excessive nesting depth', () => {
    const withRawText = {
      kind: 'argument',
      name: 'user',
      text: 'do not retain translated text',
    } as unknown as IcuRichTextScopeNode;
    expect(() => compareIcuRichTextSiblingGrouping(input([obs('m', [withRawText])], []))).toThrow(
      'invalid input',
    );

    const cyclic: { kind: 'tag'; id: string; children: unknown[] } = {
      kind: 'tag',
      id: 'b',
      children: [],
    };
    cyclic.children.push(cyclic);
    expect(() =>
      compareIcuRichTextSiblingGrouping(
        input([obs('m', [cyclic as unknown as IcuRichTextScopeNode])], []),
      ),
    ).toThrow('invalid input');

    const shared = arg('x');
    expect(() =>
      compareIcuRichTextSiblingGrouping(input([obs('m', [shared, shared])], [])),
    ).toThrow('invalid input');

    let deep: IcuRichTextScopeNode = arg('x');
    for (let i = 0; i <= ICU_RICH_TEXT_SIBLING_GROUPING_LIMITS.maxNestingDepth + 1; i++) {
      deep = tag('t', [deep]);
    }
    expect(() => compareIcuRichTextSiblingGrouping(input([obs('m', [deep])], []))).toThrow(
      'resource limit',
    );
  });

  it('scores local precision and recall on the evaluation corpus and tracks uncertainty separately', () => {
    const corpusPath = resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/icu-rich-text-sibling-grouping-v1/corpus.json',
    );
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
    expect(corpus.version).toBe(1);
    expect(corpus.evidenceLevel).toBe('static_tool');
    expect(corpus.cases.length).toBeGreaterThanOrEqual(10);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let trueNegatives = 0;
    let expectedInconclusive = 0;
    let correctlyInconclusive = 0;
    let unexpectedInconclusive = 0;

    for (const testCase of corpus.cases) {
      const result = compareIcuRichTextSiblingGrouping(testCase.input);
      expect(result.evidenceLevel).toBe('static_tool');

      for (const expected of testCase.expectedLabels) {
        const actual = labelOutcome(result.diagnostics, expected.messageId, expected.selectorPath);
        if (expected.outcome === 'inconclusive') {
          expectedInconclusive += 1;
          if (actual === 'inconclusive') {
            correctlyInconclusive += 1;
          }
          continue;
        }
        if (actual === 'inconclusive') {
          unexpectedInconclusive += 1;
          if (expected.outcome === 'mismatch') falseNegatives += 1;
          continue;
        }
        if (expected.outcome === 'mismatch' && actual === 'mismatch') truePositives += 1;
        else if (expected.outcome === 'clean' && actual === 'mismatch') falsePositives += 1;
        else if (expected.outcome === 'mismatch' && actual === 'clean') falseNegatives += 1;
        else trueNegatives += 1;
      }
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);

    expect(truePositives).toBe(6);
    expect(trueNegatives).toBe(6);
    expect(falsePositives).toBe(0);
    expect(falseNegatives).toBe(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(expectedInconclusive).toBe(5);
    expect(correctlyInconclusive).toBe(5);
    expect(unexpectedInconclusive).toBe(0);
  });
});

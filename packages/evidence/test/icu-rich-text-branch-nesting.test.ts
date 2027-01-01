import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareIcuRichTextBranchNesting,
  type IcuRichTextBranchNestingInput,
} from '../src/icu-rich-text-branch-nesting.js';
import type { IcuRichTextObservation } from '../src/icu-rich-text-parity.js';

const sl = { file: 'en.json', line: 2, column: 1 };
const tl = { file: 'fr.json', line: 7, column: 1 };
const observation = (
  messageId: string,
  tags: IcuRichTextObservation['tags'],
  location = sl,
): IcuRichTextObservation => ({ messageId, location, status: 'parsed', tags });
const input = (
  source: IcuRichTextObservation[],
  target: IcuRichTextObservation[],
  pairs = [{ ancestorTagId: 'link', descendantTagId: 'button' }],
): IcuRichTextBranchNestingInput => ({
  source,
  target,
  requiredMessageIds: ['m'],
  sourceComplete: true,
  targetComplete: true,
  disallowedPairs: pairs,
});

describe('ICU rich text branch nesting', () => {
  it('finds introduced nesting through neutral tags even when tag counts are unchanged', () => {
    const result = compareIcuRichTextBranchNesting(
      input(
        [observation('m', [{ id: 'link' }, { id: 'button' }])],
        [
          observation(
            'm',
            [{ id: 'link', children: [{ id: 'span', children: [{ id: 'button' }] }] }],
            tl,
          ),
        ],
      ),
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'disallowed-nesting',
        messageId: 'm',
        ancestorTagId: 'link',
        descendantTagId: 'button',
        branchPath: [],
        sourceLocation: sl,
        targetLocation: tl,
      },
    ]);
  });

  it('ignores siblings and mutually exclusive branches', () => {
    const tags = [
      {
        id: 'select',
        branches: [
          { selector: 'one', tags: [{ id: 'link' }] },
          { selector: 'other', tags: [{ id: 'button' }] },
        ],
      },
    ];
    expect(
      compareIcuRichTextBranchNesting(
        input(
          [observation('m', structuredClone(tags))],
          [observation('m', structuredClone(tags), tl)],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports each introduced occurrence and preserves selector branch identity', () => {
    const target = [
      {
        id: 'plural',
        branches: [
          {
            selector: 'one',
            tags: [{ id: 'link', children: [{ id: 'button' }, { id: 'button' }] }],
          },
          { selector: 'other', tags: [{ id: 'link' }, { id: 'button' }] },
        ],
      },
    ];
    const got = compareIcuRichTextBranchNesting(
      input([observation('m', [])], [observation('m', target, tl)]),
    ).diagnostics;
    expect(got).toHaveLength(2);
    expect(got.map((d) => [d.branchPath, d.ancestorTagId, d.descendantTagId])).toEqual([
      [['plural', 'one'], 'link', 'button'],
      [['plural', 'one'], 'link', 'button'],
    ]);
  });

  it('does not relabel a source violation as introduced', () => {
    const bad = [{ id: 'link', children: [{ id: 'button' }] }];
    expect(
      compareIcuRichTextBranchNesting(
        input(
          [observation('m', structuredClone(bad))],
          [observation('m', structuredClone(bad), tl)],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('keeps unavailable and incomplete observations out of positive checks', () => {
    expect(
      compareIcuRichTextBranchNesting(
        input(
          [{ messageId: 'm', location: sl, status: 'unavailable' }],
          [observation('m', [], tl)],
        ),
      ).diagnostics[0]?.code,
    ).toBe('syntax-unavailable');
    const partial = { ...input([observation('m', [])], []), targetComplete: false };
    expect(compareIcuRichTextBranchNesting(partial).diagnostics[0]?.code).toBe('unknown-message');
  });

  it('bounds excessive nesting', () => {
    let tags: IcuRichTextObservation['tags'] = [];
    for (let i = 0; i < 18; i++) tags = [{ id: `t${i}`, children: tags }];
    expect(() =>
      compareIcuRichTextBranchNesting(input([observation('m', tags)], [observation('m', [])])),
    ).toThrow('resource limit');
  });

  it('replays the local corpus and scores exact witnesses with unknowns separate', () => {
    const corpus = JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          '../../fixtures/evaluation/icu-rich-text-branch-nesting-v1/corpus.json',
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        input: IcuRichTextBranchNestingInput;
        labels: { clean?: boolean; unknown?: boolean; witnesses?: unknown[] }[];
      }[];
    };
    expect(corpus.cases.length).toBeGreaterThan(0);
    let tp = 0;
    let fp = 0;
    let misses = 0;
    let unknown = 0;
    for (const testCase of corpus.cases) {
      const diagnostics = compareIcuRichTextBranchNesting(testCase.input).diagnostics.filter(
        (d) => d.code === 'disallowed-nesting',
      );
      const labels = testCase.labels.flatMap((label) => label.witnesses ?? []);
      if (testCase.labels.some((label) => label.unknown)) {
        unknown++;
        expect(diagnostics).toEqual([]);
        continue;
      }
      if (testCase.labels.some((label) => label.clean)) expect(diagnostics).toEqual([]);
      const key = (x: unknown) => JSON.stringify(x);
      const remaining = [...labels];
      for (const diagnostic of diagnostics) {
        const index = remaining.findIndex((label) => key(label) === key(diagnostic));
        if (index < 0) fp++;
        else {
          tp++;
          remaining.splice(index, 1);
        }
      }
      misses += remaining.length;
    }
    expect({ tp, fp, misses, unknown }).toEqual({ tp: 4, fp: 0, misses: 0, unknown: 1 });
  });
});

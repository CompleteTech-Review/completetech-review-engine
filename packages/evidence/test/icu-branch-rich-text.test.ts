import { describe, expect, it } from 'vitest';
import {
  compareIcuBranchRichText,
  type IcuBranchRichTextInput,
} from '../src/icu-branch-rich-text.js';
import type { IcuRichTextObservation, IcuRichTextTag } from '../src/icu-rich-text-parity.js';

const sourceLoc = { file: 'en.json', line: 2, column: 4 };
const targetLoc = { file: 'fr.json', line: 8, column: 2 };
const obs = (
  messageId: string,
  tags: readonly IcuRichTextTag[],
  location = sourceLoc,
): IcuRichTextObservation => ({ messageId, location, status: 'parsed', tags });
const input = (
  source: readonly IcuRichTextObservation[],
  target: readonly IcuRichTextObservation[],
): IcuBranchRichTextInput => ({
  source,
  target,
  requiredMessageIds: ['m'],
  sourceComplete: true,
  targetComplete: true,
});
const selector = (
  branchEntries: readonly { selector: string; tags: readonly IcuRichTextTag[] }[],
) => ({ id: 'count', branches: branchEntries });

describe('ICU branch rich text parity', () => {
  it('detects tags swapped across selector branches when aggregate counts are unchanged', () => {
    const result = compareIcuBranchRichText(
      input(
        [
          obs('m', [
            selector([
              { selector: 'one', tags: [{ id: 'b' }] },
              { selector: 'other', tags: [{ id: 'i' }] },
            ]),
          ]),
        ],
        [
          obs(
            'm',
            [
              selector([
                { selector: 'other', tags: [{ id: 'b' }] },
                { selector: 'one', tags: [{ id: 'i' }] },
              ]),
            ],
            targetLoc,
          ),
        ],
      ),
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(
      result.diagnostics.map(({ code, tagId, selectorPath }) => [code, tagId, selectorPath]),
    ).toEqual([
      ['missing-tag', 'b', ['count', 'one']],
      ['extra-tag', 'i', ['count', 'one']],
      ['extra-tag', 'b', ['count', 'other']],
      ['missing-tag', 'i', ['count', 'other']],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      sourceLocation: sourceLoc,
      targetLocation: targetLoc,
    });
  });

  it('compares nested selector paths and repeated tags, independent of sibling order', () => {
    const nested = (order: string[], tags: Record<string, IcuRichTextTag[]>) =>
      selector(order.map((key) => ({ selector: key, tags: tags[key]! })));
    const sourceTags = [
      nested(['one', 'other'], {
        one: [selector([{ selector: 'male', tags: [{ id: 'b' }, { id: 'b' }] }])],
        other: [{ id: 'i' }],
      }),
    ];
    const targetTags = [
      nested(['other', 'one'], {
        one: [selector([{ selector: 'male', tags: [{ id: 'b' }, { id: 'b' }] }])],
        other: [{ id: 'i' }],
      }),
    ];
    expect(
      compareIcuBranchRichText(input([obs('m', sourceTags)], [obs('m', targetTags, targetLoc)]))
        .diagnostics,
    ).toEqual([]);
  });

  it('ignores unmatched locale specific plural categories and applies inventory status conventions', () => {
    const sourceTags = [
      selector([
        { selector: 'other', tags: [{ id: 'b' }] },
        { selector: 'one', tags: [] },
      ]),
    ];
    const targetTags = [
      selector([
        { selector: 'few', tags: [{ id: 'i' }] },
        { selector: 'other', tags: [{ id: 'b' }] },
      ]),
    ];
    expect(
      compareIcuBranchRichText(input([obs('m', sourceTags)], [obs('m', targetTags, targetLoc)]))
        .diagnostics,
    ).toEqual([]);
    const unavailable = { messageId: 'm', location: sourceLoc, status: 'unsupported' as const };
    expect(
      compareIcuBranchRichText(input([unavailable], [obs('m', [], targetLoc)])).diagnostics[0]
        ?.code,
    ).toBe('unsupported-syntax');
  });
});

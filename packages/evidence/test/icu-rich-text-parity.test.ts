import { describe, expect, it } from 'vitest';
import {
  compareIcuRichTextParity,
  type IcuRichTextObservation,
  type IcuRichTextParityInput,
  type IcuRichTextTag,
} from '../src/icu-rich-text-parity.js';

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
  requiredMessageIds = ['m'],
): IcuRichTextParityInput => ({
  source,
  target,
  requiredMessageIds,
  sourceComplete: true,
  targetComplete: true,
});

describe('ICU rich text parity', () => {
  it('allows translated text, sibling reordering, and repeated matching tags', () => {
    const source = [
      obs('m', [{ id: 'b' }, { id: 'em', children: [{ id: 'strong' }] }, { id: 'em' }]),
    ];
    const target = [
      obs('m', [{ id: 'em' }, { id: 'b' }, { id: 'em', children: [{ id: 'strong' }] }], targetLoc),
    ];
    expect(compareIcuRichTextParity(input(source, target)).diagnostics).toEqual([]);
  });

  it('cancels matching repeated wrappers before comparing changed occurrences', () => {
    const matching = () => ({ id: 'b', children: [{ id: 'link' }] });
    const empty = () => ({ id: 'b' });
    const changed = () => ({ id: 'b', children: [{ id: 'em' }] });
    const expected = [
      {
        code: 'extra-tag',
        messageId: 'm',
        tagId: 'em',
        tagPath: ['b', 'em'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ];

    for (const sourceTags of [
      [matching(), empty()],
      [empty(), matching()],
    ]) {
      const result = compareIcuRichTextParity(
        input([obs('m', sourceTags)], [obs('m', [matching(), changed()], targetLoc)]),
      );
      expect(result.diagnostics).toEqual(expected);
    }
  });

  it('compares nested wrappers and reports missing and extra occurrences at their tag paths', () => {
    const result = compareIcuRichTextParity(
      input(
        [obs('m', [{ id: 'strong', children: [{ id: 'link' }] }])],
        [obs('m', [{ id: 'strong' }, { id: 'link' }], targetLoc)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'extra-tag',
        messageId: 'm',
        tagId: 'link',
        tagPath: ['link'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
      {
        code: 'missing-tag',
        messageId: 'm',
        tagId: 'link',
        tagPath: ['strong', 'link'],
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
  });

  it('compares only corresponding branches and isolates a changed plural branch', () => {
    const result = compareIcuRichTextParity(
      input(
        [
          obs('m', [
            {
              id: 'plural',
              branches: [
                { selector: 'one', tags: [{ id: 'b' }] },
                { selector: 'other', tags: [{ id: 'i' }] },
              ],
            },
          ]),
        ],
        [
          obs(
            'm',
            [
              {
                id: 'plural',
                branches: [
                  { selector: 'one', tags: [{ id: 'b' }] },
                  { selector: 'other', tags: [{ id: 'strong' }] },
                  { selector: 'few', tags: [{ id: 'new' }] },
                ],
              },
            ],
            targetLoc,
          ),
        ],
      ),
    );
    expect(
      result.diagnostics.map(({ code, tagId, tagPath }) => ({ code, tagId, tagPath })),
    ).toEqual([
      { code: 'missing-tag', tagId: 'i', tagPath: ['plural', 'other', 'i'] },
      { code: 'extra-tag', tagId: 'strong', tagPath: ['plural', 'other', 'strong'] },
    ]);
  });

  it('distinguishes unavailable parsing from an empty parsed tag tree', () => {
    const result = compareIcuRichTextParity(
      input(
        [{ messageId: 'm', location: sourceLoc, status: 'unavailable' }],
        [obs('m', [], targetLoc)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'm',
        sourceLocation: sourceLoc,
        targetLocation: targetLoc,
      },
    ]);
    expect(
      compareIcuRichTextParity(input([obs('m', [])], [obs('m', [], targetLoc)])).diagnostics,
    ).toEqual([]);
  });

  it('reports missing observations according to inventory completeness', () => {
    expect(compareIcuRichTextParity(input([obs('m', [])], [])).diagnostics).toEqual([
      { code: 'missing-message', messageId: 'm', sourceLocation: sourceLoc },
    ]);
    const partial = { ...input([], []), sourceComplete: false };
    expect(compareIcuRichTextParity(partial).diagnostics[0]?.code).toBe('unknown-message');
  });

  it('rejects cyclic and shared input structures', () => {
    const cyclic: { id: string; children?: unknown[] } = { id: 'b' };
    cyclic.children = [cyclic];
    expect(() =>
      compareIcuRichTextParity(input([obs('m', [cyclic as IcuRichTextTag])], [obs('m', [])])),
    ).toThrow('invalid input');
    const shared = { id: 'b' };
    expect(() =>
      compareIcuRichTextParity(input([obs('m', [shared, shared])], [obs('m', [])])),
    ).toThrow('invalid input');
  });
});

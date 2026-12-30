import { describe, expect, it } from 'vitest';
import {
  compareIcuPluralOffsets,
  ICU_PLURAL_OFFSET_PARITY_VERSION,
  type IcuPluralOffsetMessage,
  type IcuPluralOffsetParityInput,
} from '../src/icu-plural-offset-parity.js';

const sourceLoc = (line = 1) => ({ file: 'messages/en.json', line });
const targetLoc = (line = 1) => ({ file: 'messages/fr.json', line });

const message = (
  id: string,
  args: IcuPluralOffsetMessage['arguments'] = [],
  location = sourceLoc(),
): IcuPluralOffsetMessage => ({ id, location, status: 'parsed', arguments: args });

const input = (
  sourceArgs: IcuPluralOffsetMessage['arguments'],
  targetArgs: IcuPluralOffsetMessage['arguments'],
): IcuPluralOffsetParityInput => ({
  targetLocale: 'fr-FR',
  source: [message('items', sourceArgs)],
  target: [message('items', targetArgs, targetLoc(9))],
  requiredMessageIds: ['items'],
  sourceComplete: true,
  targetComplete: true,
});

const plural = (
  name: string,
  offset: number | undefined,
  branches: NonNullable<IcuPluralOffsetMessage['arguments']>[number]['branches'] = [
    { selector: 'other', arguments: [] },
  ],
) => ({ name, kind: 'plural', ...(offset !== undefined ? { offset } : {}), branches });

describe('ICU plural offset parity', () => {
  it('reports changed number substitutions with both message locations and argument path', () => {
    expect(
      compareIcuPluralOffsets(input([plural('count', 1)], [plural('count', 2)])),
    ).toMatchObject({
      validatorVersion: ICU_PLURAL_OFFSET_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'offset-changed',
          messageId: 'items',
          argument: 'count',
          path: ['count'],
          sourceOffset: 1,
          targetOffset: 2,
          sourceLocation: sourceLoc(),
          targetLocation: targetLoc(9),
        },
      ],
    });
  });

  it('treats explicit and omitted zero as the same normalized offset', () => {
    expect(
      compareIcuPluralOffsets(input([plural('count', 0)], [plural('count', undefined)]))
        .diagnostics,
    ).toEqual([]);
  });

  it('pairs repeated argument names by nested argument and branch path, regardless of branch order', () => {
    const nested = (selector: string, offset: number) => ({
      name: 'count',
      kind: 'plural',
      offset,
      branches: [{ selector, arguments: [] }],
    });
    const source = [
      {
        name: 'gender',
        kind: 'select',
        branches: [
          { selector: 'female', arguments: [nested('one', 1)] },
          { selector: 'male', arguments: [nested('other', 2)] },
        ],
      },
    ];
    const target = [
      {
        name: 'gender',
        kind: 'select',
        branches: [
          { selector: 'male', arguments: [nested('other', 3)] },
          { selector: 'female', arguments: [nested('one', 1)] },
        ],
      },
    ];
    expect(compareIcuPluralOffsets(input(source, target)).diagnostics).toMatchObject([
      {
        code: 'offset-changed',
        argument: 'count',
        path: ['gender', 'male', 'count'],
        sourceOffset: 2,
        targetOffset: 3,
      },
    ]);
  });

  it('pairs same-path plural occurrences in order and reports unmatched occurrences', () => {
    const source = [plural('count', 1), plural('count', 2)];
    const target = [plural('count', 5), plural('count', 2)];
    expect(compareIcuPluralOffsets(input(source, target)).diagnostics).toMatchObject([
      {
        code: 'offset-changed',
        argument: 'count',
        path: ['count'],
        sourceOffset: 1,
        targetOffset: 5,
      },
    ]);

    expect(compareIcuPluralOffsets(input(source, [plural('count', 2)])).diagnostics).toMatchObject([
      {
        code: 'offset-changed',
        argument: 'count',
        path: ['count'],
        sourceOffset: 1,
        targetOffset: 2,
      },
      {
        code: 'missing-counterpart',
        argument: 'count',
        path: ['count'],
      },
    ]);
  });

  it('rejects negative, fractional non-finite and unsafe offsets', () => {
    for (const offset of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        compareIcuPluralOffsets(input([plural('count', offset)], [plural('count', 0)])),
      ).toThrow('invalid input');
    }
  });

  it('reports missing counterpart and unavailable parsing distinctly', () => {
    const missing = compareIcuPluralOffsets(input([plural('count', 1)], []));
    expect(missing.diagnostics).toMatchObject([
      {
        code: 'missing-counterpart',
        argument: 'count',
        path: ['count'],
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(9),
      },
    ]);
    const unavailable = compareIcuPluralOffsets({
      ...input([plural('count', 1)], [plural('count', 2)]),
      target: [
        { id: 'items', location: targetLoc(9), status: 'unavailable', reason: 'parser-not-run' },
      ],
    });
    expect(unavailable.diagnostics).toMatchObject([
      {
        code: 'syntax-unavailable',
        messageId: 'items',
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(9),
      },
    ]);
  });
});

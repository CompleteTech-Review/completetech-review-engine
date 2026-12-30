import { describe, expect, it } from 'vitest';
import {
  checkIcuPluralSelectors,
  ICU_PLURAL_SELECTOR_LIMITS,
  ICU_PLURAL_SELECTORS_VERSION,
  type CldrPluralData,
} from '../src/icu-plural-selectors.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const loc = (line = 1, file = 'messages/target.json') => ({ file, line, column: 3 });

const obs = (
  id: string,
  args: FormatJsMessageObservation['arguments'] = [],
  location = loc(),
): FormatJsMessageObservation => ({
  id,
  location,
  status: 'parsed',
  arguments: args,
});

const CLDR_DATA: CldrPluralData = {
  version: '46.0.0',
  locales: {
    'en-US': {
      cardinal: ['one', 'other'],
      ordinal: ['one', 'two', 'few', 'other'],
    },
    'fr-FR': {
      cardinal: ['one', 'many', 'other'],
      ordinal: ['one', 'other'],
    },
    'ru-RU': {
      cardinal: ['one', 'few', 'many', 'other'],
      ordinal: ['other'],
    },
  },
};

describe('ICU plural selector validation', () => {
  it('returns checked static_tool evidence for valid selectors without demanding every allowed category', () => {
    const result = checkIcuPluralSelectors({
      targetLocale: 'ru-RU',
      cldrData: CLDR_DATA,
      target: [
        obs('cart.items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'one', arguments: [{ name: 'count', kind: 'number' }] },
              { selector: 'other', arguments: [{ name: 'count', kind: 'number' }] },
            ],
          },
        ]),
        obs(
          'simple.other',
          [
            {
              name: 'n',
              kind: 'plural',
              branches: [{ selector: 'other', arguments: [] }],
            },
          ],
          loc(8),
        ),
      ],
    });

    expect(result).toEqual({
      targetLocale: 'ru-RU',
      validatorVersion: ICU_PLURAL_SELECTORS_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('recognizes valid exact numeric selectors and flags malformed numeric selectors', () => {
    const result = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('exact.valid', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: '=1', arguments: [] },
              { selector: '=0.5', arguments: [] },
              { selector: '=42', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'exact.invalid',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [
                { selector: '=', arguments: [] },
                { selector: '=abc', arguments: [] },
                { selector: '=-1', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(10),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-plural-category',
        messageId: 'exact.invalid',
        location: loc(10),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=',
        path: ['count'],
      },
      {
        code: 'unsupported-plural-category',
        messageId: 'exact.invalid',
        location: loc(10),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=abc',
        path: ['count'],
      },
      {
        code: 'unsupported-plural-category',
        messageId: 'exact.invalid',
        location: loc(10),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=-1',
        path: ['count'],
      },
    ]);
  });

  it('distinguishes cardinal and ordinal category sets for the same locale', () => {
    const enResult = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('cardinal.bad', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'one', arguments: [] },
              { selector: 'two', arguments: [] },
              { selector: 'few', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'ordinal.good',
          [
            {
              name: 'rank',
              kind: 'selectordinal',
              branches: [
                { selector: 'one', arguments: [] },
                { selector: 'two', arguments: [] },
                { selector: 'few', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(4),
        ),
      ],
    });

    expect(enResult.status).toBe('checked');
    expect(enResult.diagnostics).toEqual([
      {
        code: 'unsupported-plural-category',
        messageId: 'cardinal.bad',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        selector: 'two',
        path: ['count'],
      },
      {
        code: 'unsupported-plural-category',
        messageId: 'cardinal.bad',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        selector: 'few',
        path: ['count'],
      },
    ]);

    const ruResult = checkIcuPluralSelectors({
      targetLocale: 'ru-RU',
      cldrData: CLDR_DATA,
      target: [
        obs('ordinal.bad', [
          {
            name: 'rank',
            kind: 'selectordinal',
            branches: [
              { selector: 'one', arguments: [] },
              { selector: 'few', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(ruResult.diagnostics).toEqual([
      {
        code: 'unsupported-plural-category',
        messageId: 'ordinal.bad',
        location: loc(1),
        argument: 'rank',
        argumentKind: 'selectordinal',
        selector: 'one',
        path: ['rank'],
      },
      {
        code: 'unsupported-plural-category',
        messageId: 'ordinal.bad',
        location: loc(1),
        argument: 'rank',
        argumentKind: 'selectordinal',
        selector: 'few',
        path: ['rank'],
      },
    ]);
  });

  it('walks nested select and plural branches without restricting ordinary select labels', () => {
    const result = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('nested', [
          {
            name: 'gender',
            kind: 'select',
            branches: [
              {
                selector: 'female',
                arguments: [
                  {
                    name: 'count',
                    kind: 'plural',
                    branches: [
                      {
                        selector: 'one',
                        arguments: [
                          {
                            name: 'rank',
                            kind: 'selectordinal',
                            branches: [{ selector: 'many', arguments: [] }],
                          },
                        ],
                      },
                      { selector: 'other', arguments: [] },
                    ],
                  },
                ],
              },
              {
                selector: 'female',
                arguments: [],
              },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-plural-category',
        messageId: 'nested',
        location: loc(1),
        argument: 'rank',
        argumentKind: 'selectordinal',
        selector: 'many',
        path: ['gender', 'female', 'count', 'one', 'rank'],
      },
      {
        code: 'missing-other-branch',
        messageId: 'nested',
        location: loc(1),
        argument: 'rank',
        argumentKind: 'selectordinal',
        path: ['gender', 'female', 'count', 'one', 'rank'],
      },
    ]);
  });

  it('flags duplicate selectors and missing other branches', () => {
    const result = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('dups', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: '=0', arguments: [] },
              { selector: 'one', arguments: [] },
              { selector: 'one', arguments: [] },
            ],
          },
        ]),
        obs(
          'empty',
          [
            {
              name: 'n',
              kind: 'plural',
              branches: [],
            },
          ],
          loc(5),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-selector',
        messageId: 'dups',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=0',
        path: ['count'],
      },
      {
        code: 'duplicate-selector',
        messageId: 'dups',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        selector: 'one',
        path: ['count'],
      },
      {
        code: 'missing-other-branch',
        messageId: 'dups',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        path: ['count'],
      },
      {
        code: 'missing-other-branch',
        messageId: 'empty',
        location: loc(5),
        argument: 'n',
        argumentKind: 'plural',
        path: ['n'],
      },
    ]);
  });

  it('remains inconclusive when locale data is missing or omitted without falling back', () => {
    const unknownLocale = checkIcuPluralSelectors({
      targetLocale: 'fr-CA',
      cldrData: CLDR_DATA,
      target: [
        obs('msg', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'bogus', arguments: [] },
              { selector: 'one', arguments: [] },
              { selector: 'one', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(unknownLocale.status).toBe('inconclusive');
    expect(unknownLocale.cldrVersion).toBe('46.0.0');
    expect(unknownLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-cldr-data',
      },
      {
        code: 'duplicate-selector',
        messageId: 'msg',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        selector: 'one',
        path: ['count'],
      },
      {
        code: 'missing-other-branch',
        messageId: 'msg',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        path: ['count'],
      },
    ]);

    const omittedCldr = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      target: [obs('ok', [{ name: 'n', kind: 'argument' }])],
    });

    expect(omittedCldr).toEqual({
      targetLocale: 'en-US',
      validatorVersion: ICU_PLURAL_SELECTORS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'missing-locale-data',
          reason: 'cldr-data-missing',
        },
      ],
    });

    const protoLocale = checkIcuPluralSelectors({
      targetLocale: 'toString',
      cldrData: CLDR_DATA,
      target: [],
    });

    expect(protoLocale.status).toBe('inconclusive');
    expect(protoLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-cldr-data',
      },
    ]);
  });

  it('keeps unavailable and unsupported syntax inconclusive with located diagnostics', () => {
    const result = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        {
          id: 'unavail',
          location: loc(1),
          status: 'unavailable',
          reason: 'parser-not-run',
        },
        {
          id: 'unsupp',
          location: loc(2),
          status: 'unsupported',
          reason: 'custom-tag',
        },
        obs('missing-branches', [{ name: 'count', kind: 'plural' }], loc(3)),
        obs('bad-kind', [{ name: 'x', kind: 'tag' }], loc(4)),
        obs(
          'unexpected-branch',
          [{ name: 'x', kind: 'number', branches: [{ selector: 'other', arguments: [] }] }],
          loc(5),
        ),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'bad-kind',
        location: loc(4),
        reason: 'unsupported-argument-kind',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'missing-branches',
        location: loc(3),
        argument: 'count',
        argumentKind: 'plural',
        path: ['count'],
        reason: 'missing-branches',
      },
      {
        code: 'syntax-unavailable',
        messageId: 'unavail',
        location: loc(1),
        reason: 'parser-not-run',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unexpected-branch',
        location: loc(5),
        reason: 'unexpected-branches',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unsupp',
        location: loc(2),
        reason: 'custom-tag',
      },
    ]);
  });

  it('enforces nesting depth limits', () => {
    const nest = (depth: number): FormatJsMessageObservation['arguments'] => {
      if (depth === 0) return [{ name: 'leaf', kind: 'argument' }];
      return [
        {
          name: `d${depth}`,
          kind: 'select',
          branches: [{ selector: 'other', arguments: nest(depth - 1)! }],
        },
      ];
    };

    expect(
      checkIcuPluralSelectors({
        targetLocale: 'en-US',
        cldrData: CLDR_DATA,
        target: [obs('at-limit', nest(ICU_PLURAL_SELECTOR_LIMITS.maxNestingDepth))],
      }).status,
    ).toBe('checked');

    expect(() =>
      checkIcuPluralSelectors({
        targetLocale: 'en-US',
        cldrData: CLDR_DATA,
        target: [obs('over-limit', nest(ICU_PLURAL_SELECTOR_LIMITS.maxNestingDepth + 1))],
      }),
    ).toThrow('resource limit');
  });

  it('does not mutate caller input and rejects malformed CLDR or inventory structures', () => {
    const input = {
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('greeting', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'one', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    };
    const snapshot = structuredClone(input);
    checkIcuPluralSelectors(input);
    expect(input).toEqual(snapshot);

    expect(() => checkIcuPluralSelectors({ ...input, targetLocale: '   ' })).toThrow(
      'invalid input',
    );
    expect(() =>
      checkIcuPluralSelectors({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: {
            'en-US': {
              cardinal: ['one'],
              ordinal: ['other'],
            },
          },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      checkIcuPluralSelectors({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: {
            'en-US': {
              cardinal: ['one', 'invalid' as 'other'],
              ordinal: ['other'],
            },
          },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      checkIcuPluralSelectors({
        ...input,
        target: [obs('dup'), obs('dup')],
      }),
    ).toThrow('duplicate message id');

    const sharedArg = { name: 'x', kind: 'argument' };
    expect(() =>
      checkIcuPluralSelectors({
        ...input,
        target: [obs('shared', [sharedArg, sharedArg])],
      }),
    ).toThrow('invalid input');
  });

  it('sorts diagnostics deterministically by messageId', () => {
    const a = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('z', [{ name: 'n', kind: 'plural', branches: [] }], loc(2)),
        obs('a', [{ name: 'n', kind: 'plural', branches: [] }], loc(1)),
      ],
    });
    const b = checkIcuPluralSelectors({
      targetLocale: 'en-US',
      cldrData: CLDR_DATA,
      target: [
        obs('a', [{ name: 'n', kind: 'plural', branches: [] }], loc(1)),
        obs('z', [{ name: 'n', kind: 'plural', branches: [] }], loc(2)),
      ],
    });
    expect(a).toEqual(b);
    expect(a.diagnostics.map((d) => d.messageId)).toEqual(['a', 'z']);
  });
});

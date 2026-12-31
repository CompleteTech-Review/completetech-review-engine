import { describe, expect, it } from 'vitest';
import {
  assessIcuCldrUpgradeCoverage,
  ICU_CLDR_UPGRADE_COVERAGE_LIMITS,
  ICU_CLDR_UPGRADE_COVERAGE_VERSION,
} from '../src/icu-cldr-upgrade-coverage.js';
import type { CldrPluralData } from '../src/icu-plural-selectors.js';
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

const CLDR_V45: CldrPluralData = {
  version: '45.0.0',
  locales: {
    'en-US': {
      cardinal: ['one', 'other'],
      ordinal: ['one', 'two', 'few', 'other'],
    },
    'fr-FR': {
      cardinal: ['one', 'other'],
      ordinal: ['one', 'other'],
    },
    'ru-RU': {
      cardinal: ['one', 'few', 'many', 'other'],
      ordinal: ['other'],
    },
  },
};

const CLDR_V46: CldrPluralData = {
  version: '46.0.0',
  locales: {
    'en-US': {
      cardinal: ['other', 'one'],
      ordinal: ['other', 'few', 'two', 'one'],
    },
    'fr-FR': {
      cardinal: ['one', 'many', 'other'],
      ordinal: ['one', 'other'],
    },
    'ru-RU': {
      cardinal: ['zero', 'one', 'few', 'many', 'other'],
      ordinal: ['one', 'other'],
    },
  },
};

describe('ICU CLDR upgrade plural branch coverage', () => {
  it('identifies newly applicable cardinal and ordinal categories relying on other with static_tool attribution', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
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
          'finish.rank',
          [
            {
              name: 'rank',
              kind: 'selectordinal',
              branches: [{ selector: 'other', arguments: [] }],
            },
          ],
          loc(9),
        ),
      ],
    });

    expect(result).toEqual({
      targetLocale: 'ru-RU',
      validatorVersion: ICU_CLDR_UPGRADE_COVERAGE_VERSION,
      previousCldrVersion: '45.0.0',
      nextCldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      addedCategories: {
        cardinal: ['zero'],
        ordinal: ['one'],
      },
      diagnostics: [
        {
          code: 'newly-applicable-category-fallback',
          messageId: 'cart.items',
          location: loc(1),
          argument: 'count',
          argumentKind: 'plural',
          category: 'zero',
          path: ['count'],
          reason: 'relies-on-other',
        },
        {
          code: 'newly-applicable-category-fallback',
          messageId: 'finish.rank',
          location: loc(9),
          argument: 'rank',
          argumentKind: 'selectordinal',
          category: 'one',
          path: ['rank'],
          reason: 'relies-on-other',
        },
      ],
    });
  });

  it('does not flag a newly applicable category that already has an explicit branch', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'fr-FR',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('already.covered', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'one', arguments: [] },
              { selector: 'many', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'uncovered',
          [
            {
              name: 'total',
              kind: 'plural',
              branches: [
                { selector: 'one', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(12),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.addedCategories).toEqual({
      cardinal: ['many'],
      ordinal: [],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-applicable-category-fallback',
        messageId: 'uncovered',
        location: loc(12),
        argument: 'total',
        argumentKind: 'plural',
        category: 'many',
        path: ['total'],
        reason: 'relies-on-other',
      },
    ]);
  });

  it('does not treat exact numeric selectors as coverage for a whole category', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('exact.only', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: '=1', arguments: [] },
              { selector: '=0.5', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-applicable-category-fallback',
        messageId: 'exact.only',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        category: 'zero',
        path: ['count'],
        reason: 'relies-on-other',
      },
    ]);
  });

  it('reports unchanged category sets in different orders as clean checked evidence', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'en-US',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'other', arguments: [] }],
          },
        ]),
      ],
    });

    expect(result).toEqual({
      targetLocale: 'en-US',
      validatorVersion: ICU_CLDR_UPGRADE_COVERAGE_VERSION,
      previousCldrVersion: '45.0.0',
      nextCldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      addedCategories: {
        cardinal: [],
        ordinal: [],
      },
      diagnostics: [],
    });
  });

  it('allows passing the same CLDR data object for both versions', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'en-US',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V45,
      target: [
        obs('items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'other', arguments: [] }],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.addedCategories).toEqual({ cardinal: [], ordinal: [] });
    expect(result.diagnostics).toEqual([]);
  });

  it('walks nested select, plural, and selectordinal branches and records full selector paths', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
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
                            branches: [{ selector: 'other', arguments: [] }],
                          },
                        ],
                      },
                      { selector: 'other', arguments: [] },
                    ],
                  },
                ],
              },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-applicable-category-fallback',
        messageId: 'nested',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        category: 'zero',
        path: ['gender', 'female', 'count'],
        reason: 'relies-on-other',
      },
      {
        code: 'newly-applicable-category-fallback',
        messageId: 'nested',
        location: loc(1),
        argument: 'rank',
        argumentKind: 'selectordinal',
        category: 'one',
        path: ['gender', 'female', 'count', 'one', 'rank'],
        reason: 'relies-on-other',
      },
    ]);
  });

  it('reports missing-other-branch alongside newly applicable categories without treating fallback as syntax failure', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('no-other', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'one', arguments: [] }],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'newly-applicable-category-fallback',
        messageId: 'no-other',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        category: 'zero',
        path: ['count'],
        reason: 'missing-other-branch',
      },
      {
        code: 'missing-other-branch',
        messageId: 'no-other',
        location: loc(1),
        argument: 'count',
        argumentKind: 'plural',
        path: ['count'],
      },
    ]);
  });

  it('remains inconclusive when either CLDR dataset is missing or lacks the target locale', () => {
    const missingPrev = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      nextCldrData: CLDR_V46,
      target: [
        obs('items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'other', arguments: [] }],
          },
        ]),
      ],
    });

    expect(missingPrev).toEqual({
      targetLocale: 'ru-RU',
      validatorVersion: ICU_CLDR_UPGRADE_COVERAGE_VERSION,
      nextCldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      addedCategories: { cardinal: [], ordinal: [] },
      diagnostics: [
        {
          code: 'missing-locale-data',
          reason: 'previous-cldr-data-missing',
        },
      ],
    });

    const missingLocale = assessIcuCldrUpgradeCoverage({
      targetLocale: 'fr-CA',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [],
    });

    expect(missingLocale.status).toBe('inconclusive');
    expect(missingLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-previous-cldr-data',
      },
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-next-cldr-data',
      },
    ]);

    const protoLocale = assessIcuCldrUpgradeCoverage({
      targetLocale: 'toString',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [],
    });

    expect(protoLocale.status).toBe('inconclusive');
    expect(protoLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-previous-cldr-data',
      },
      {
        code: 'missing-locale-data',
        reason: 'target-locale-missing-in-next-cldr-data',
      },
    ]);
  });

  it('keeps unavailable, unsupported, and malformed observations inconclusive with located diagnostics', () => {
    const result = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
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
      assessIcuCldrUpgradeCoverage({
        targetLocale: 'en-US',
        previousCldrData: CLDR_V45,
        nextCldrData: CLDR_V46,
        target: [obs('at-limit', nest(ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxNestingDepth))],
      }).status,
    ).toBe('checked');

    expect(() =>
      assessIcuCldrUpgradeCoverage({
        targetLocale: 'en-US',
        previousCldrData: CLDR_V45,
        nextCldrData: CLDR_V46,
        target: [obs('over-limit', nest(ICU_CLDR_UPGRADE_COVERAGE_LIMITS.maxNestingDepth + 1))],
      }),
    ).toThrow('resource limit');
  });

  it('does not mutate caller input and rejects malformed CLDR or inventory structures', () => {
    const input = {
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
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
    assessIcuCldrUpgradeCoverage(input);
    expect(input).toEqual(snapshot);

    expect(() => assessIcuCldrUpgradeCoverage({ ...input, targetLocale: '   ' })).toThrow(
      'invalid input',
    );
    expect(() =>
      assessIcuCldrUpgradeCoverage({
        ...input,
        nextCldrData: {
          version: '46.0.0',
          locales: {
            'ru-RU': {
              cardinal: ['one'],
              ordinal: ['other'],
            },
          },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      assessIcuCldrUpgradeCoverage({
        ...input,
        previousCldrData: {
          version: '45.0.0',
          locales: {
            'ru-RU': {
              cardinal: ['one', 'bogus' as 'other'],
              ordinal: ['other'],
            },
          },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      assessIcuCldrUpgradeCoverage({
        ...input,
        target: [obs('dup'), obs('dup')],
      }),
    ).toThrow('duplicate message id');

    const sharedArg = { name: 'x', kind: 'argument' };
    expect(() =>
      assessIcuCldrUpgradeCoverage({
        ...input,
        target: [obs('shared', [sharedArg, sharedArg])],
      }),
    ).toThrow('invalid input');
  });

  it('sorts diagnostics deterministically by messageId', () => {
    const a = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('z', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
        obs('a', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
      ],
    });
    const b = assessIcuCldrUpgradeCoverage({
      targetLocale: 'ru-RU',
      previousCldrData: CLDR_V45,
      nextCldrData: CLDR_V46,
      target: [
        obs('a', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
        obs('z', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
      ],
    });
    expect(a).toEqual(b);
    expect(a.diagnostics.map((d) => d.messageId)).toEqual(['a', 'z']);
  });
});

import { describe, expect, it } from 'vitest';
import {
  findIcuEquivalentSelectorCollisions,
  ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS,
  ICU_EQUIVALENT_SELECTOR_COLLISIONS_VERSION,
  normalizeExactNumericSelector,
} from '../src/icu-equivalent-selector-collisions.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const loc = (line = 1, file = 'messages/en-US.json') => ({ file, line, column: 3 });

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

describe('ICU equivalent numeric selector normalization', () => {
  it('normalizes leading and trailing zeros without floating-point rounding', () => {
    expect(normalizeExactNumericSelector('=0')).toBe('=0');
    expect(normalizeExactNumericSelector('=00')).toBe('=0');
    expect(normalizeExactNumericSelector('=0.0')).toBe('=0');
    expect(normalizeExactNumericSelector('=000.000')).toBe('=0');
    expect(normalizeExactNumericSelector('=1')).toBe('=1');
    expect(normalizeExactNumericSelector('=01')).toBe('=1');
    expect(normalizeExactNumericSelector('=1.0')).toBe('=1');
    expect(normalizeExactNumericSelector('=001.000')).toBe('=1');
    expect(normalizeExactNumericSelector('=1.50')).toBe('=1.5');
    expect(normalizeExactNumericSelector('=01.500')).toBe('=1.5');
    expect(normalizeExactNumericSelector('=0.050')).toBe('=0.05');
  });

  it('preserves precision for large adjacent distinct integers', () => {
    expect(normalizeExactNumericSelector('=9007199254740992')).toBe('=9007199254740992');
    expect(normalizeExactNumericSelector('=9007199254740993')).toBe('=9007199254740993');
    expect(normalizeExactNumericSelector('=9007199254740992.00')).toBe('=9007199254740992');
    expect(normalizeExactNumericSelector('=009007199254740993.0')).toBe('=9007199254740993');
    expect(normalizeExactNumericSelector('=9007199254740992')).not.toBe(
      normalizeExactNumericSelector('=9007199254740993'),
    );
  });

  it('ignores non-matching selectors outside the accepted decimal grammar', () => {
    expect(normalizeExactNumericSelector('zero')).toBeUndefined();
    expect(normalizeExactNumericSelector('one')).toBeUndefined();
    expect(normalizeExactNumericSelector('other')).toBeUndefined();
    expect(normalizeExactNumericSelector('=-1')).toBeUndefined();
    expect(normalizeExactNumericSelector('=+1')).toBeUndefined();
    expect(normalizeExactNumericSelector('=1e2')).toBeUndefined();
    expect(normalizeExactNumericSelector('=.5')).toBeUndefined();
    expect(normalizeExactNumericSelector('=1.')).toBeUndefined();
    expect(normalizeExactNumericSelector('=1.2.3')).toBeUndefined();
    expect(normalizeExactNumericSelector('= 1')).toBeUndefined();
    expect(normalizeExactNumericSelector('=1 ')).toBeUndefined();
  });
});

describe('ICU equivalent numeric selector collisions', () => {
  it('detects =1 and =1.0 colliding within one plural branch set', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('cart.items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=1', arguments: [{ name: 'count', kind: 'number' }] },
              { selector: '=1.0', arguments: [{ name: 'count', kind: 'number' }] },
              { selector: 'other', arguments: [{ name: 'count', kind: 'number' }] },
            ],
          },
        ]),
      ],
    });

    expect(result).toEqual({
      locale: 'en-US',
      validatorVersion: ICU_EQUIVALENT_SELECTOR_COLLISIONS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'equivalent-numeric-selector-collision',
          messageId: 'cart.items',
          locale: 'en-US',
          location: loc(1, 'messages/en-US.json'),
          argument: 'count',
          argumentKind: 'plural',
          canonicalSelector: '=1',
          selectors: ['=1', '=1.0'],
          path: ['count'],
        },
      ],
    });
  });

  it('detects leading and trailing zero collisions and groups all distinct spellings', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'fr-FR',
      messages: [
        obs(
          'zero.forms',
          [
            {
              name: 'n',
              kind: 'plural',
              branches: [
                { selector: '=00.00', arguments: [] },
                { selector: '=0', arguments: [] },
                { selector: '=0.0', arguments: [] },
                { selector: '=01.50', arguments: [] },
                { selector: '=1.5', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(7, 'messages/fr-FR.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'zero.forms',
        locale: 'fr-FR',
        location: loc(7, 'messages/fr-FR.json'),
        argument: 'n',
        argumentKind: 'plural',
        canonicalSelector: '=0',
        selectors: ['=0', '=0.0', '=00.00'],
        path: ['n'],
      },
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'zero.forms',
        locale: 'fr-FR',
        location: loc(7, 'messages/fr-FR.json'),
        argument: 'n',
        argumentKind: 'plural',
        canonicalSelector: '=1.5',
        selectors: ['=01.50', '=1.5'],
        path: ['n'],
      },
    ]);
  });

  it('does not collide large adjacent distinct integers', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('big.ints', [
          {
            name: 'id',
            kind: 'plural',
            branches: [
              { selector: '=9007199254740992', arguments: [] },
              { selector: '=9007199254740993', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(result).toEqual({
      locale: 'en-US',
      validatorVersion: ICU_EQUIVALENT_SELECTOR_COLLISIONS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('detects collisions on large integers with equivalent spellings', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('big.int.dup', [
          {
            name: 'id',
            kind: 'plural',
            branches: [
              { selector: '=9007199254740993', arguments: [] },
              { selector: '=09007199254740993.00', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'big.int.dup',
        locale: 'en-US',
        location: loc(1, 'messages/en-US.json'),
        argument: 'id',
        argumentKind: 'plural',
        canonicalSelector: '=9007199254740993',
        selectors: ['=09007199254740993.00', '=9007199254740993'],
        path: ['id'],
      },
    ]);
  });

  it('keeps identical exact spellings out of equivalent-spelling collisions', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('same.spelling', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=1', arguments: [] },
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps separate plural occurrences and sibling selectors independent', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('siblings', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=1.0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
          {
            name: 'total',
            kind: 'plural',
            branches: [
              { selector: '=01', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps nested arguments independent and reports the exact branch path', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'de-DE',
      messages: [
        obs(
          'nested.msg',
          [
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
                        { selector: '=2', arguments: [] },
                        { selector: '=2.0', arguments: [] },
                        { selector: 'other', arguments: [] },
                      ],
                    },
                  ],
                },
                {
                  selector: 'male',
                  arguments: [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: [
                        { selector: '=2', arguments: [] },
                        { selector: 'other', arguments: [] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
          loc(12, 'messages/de-DE.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'nested.msg',
        locale: 'de-DE',
        location: loc(12, 'messages/de-DE.json'),
        argument: 'count',
        argumentKind: 'plural',
        canonicalSelector: '=2',
        selectors: ['=2', '=2.0'],
        path: ['gender', 'female', 'count'],
      },
    ]);
  });

  it('keeps checking nested plurals inside colliding branches independently', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('nested.in.collision', [
          {
            name: 'outer',
            kind: 'plural',
            branches: [
              {
                selector: '=1',
                arguments: [
                  {
                    name: 'inner',
                    kind: 'plural',
                    branches: [
                      { selector: '=0', arguments: [] },
                      { selector: '=0.0', arguments: [] },
                      { selector: 'other', arguments: [] },
                    ],
                  },
                ],
              },
              {
                selector: '=1.0',
                arguments: [
                  {
                    name: 'inner',
                    kind: 'plural',
                    branches: [
                      { selector: '=0', arguments: [] },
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
        code: 'equivalent-numeric-selector-collision',
        messageId: 'nested.in.collision',
        locale: 'en-US',
        location: loc(1, 'messages/en-US.json'),
        argument: 'outer',
        argumentKind: 'plural',
        canonicalSelector: '=1',
        selectors: ['=1', '=1.0'],
        path: ['outer'],
      },
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'nested.in.collision',
        locale: 'en-US',
        location: loc(1, 'messages/en-US.json'),
        argument: 'inner',
        argumentKind: 'plural',
        canonicalSelector: '=0',
        selectors: ['=0', '=0.0'],
        path: ['outer', '=1', 'inner'],
      },
    ]);
  });

  it('keeps cardinal plural and selectordinal distinct and reports selectordinal collisions', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [
        obs('rank.separate', [
          {
            name: 'n',
            kind: 'plural',
            branches: [
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
          {
            name: 'n',
            kind: 'selectordinal',
            branches: [
              { selector: '=1.0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'rank.collision',
          [
            {
              name: 'n',
              kind: 'selectordinal',
              branches: [
                { selector: '=1', arguments: [] },
                { selector: '=01', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(9),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'equivalent-numeric-selector-collision',
        messageId: 'rank.collision',
        locale: 'en-US',
        location: loc(9, 'messages/en-US.json'),
        argument: 'n',
        argumentKind: 'selectordinal',
        canonicalSelector: '=1',
        selectors: ['=01', '=1'],
        path: ['n'],
      },
    ]);
  });

  it('leaves CLDR plural category decisions untouched', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'ar-EG',
      messages: [
        obs(
          'cldr.untouched',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [
                { selector: 'zero', arguments: [] },
                { selector: '=0', arguments: [] },
                { selector: 'one', arguments: [] },
                { selector: '=1', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(1, 'messages/ar-EG.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports incomplete and unsupported observations as inconclusive without translation bodies', () => {
    const result = findIcuEquivalentSelectorCollisions({
      locale: 'es-ES',
      messages: [
        {
          id: 'unavail',
          location: loc(2, 'messages/es-ES.json'),
          status: 'unavailable',
          reason: 'parser-not-run',
        },
        {
          id: 'unsupp',
          location: loc(3, 'messages/es-ES.json'),
          status: 'unsupported',
          reason: 'custom-tag',
        },
        obs('missing-branches', [{ name: 'count', kind: 'plural' }], loc(4, 'messages/es-ES.json')),
        obs('bad-kind', [{ name: 'x', kind: 'custom-formatter' }], loc(5, 'messages/es-ES.json')),
        obs(
          'unexpected-branches',
          [{ name: 'x', kind: 'number', branches: [{ selector: '=1', arguments: [] }] }],
          loc(6, 'messages/es-ES.json'),
        ),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'bad-kind',
        locale: 'es-ES',
        location: loc(5, 'messages/es-ES.json'),
        reason: 'unsupported-argument-kind',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'missing-branches',
        locale: 'es-ES',
        location: loc(4, 'messages/es-ES.json'),
        reason: 'missing-branches',
      },
      {
        code: 'syntax-unavailable',
        messageId: 'unavail',
        locale: 'es-ES',
        location: loc(2, 'messages/es-ES.json'),
        reason: 'parser-not-run',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unexpected-branches',
        locale: 'es-ES',
        location: loc(6, 'messages/es-ES.json'),
        reason: 'unexpected-branches',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unsupp',
        locale: 'es-ES',
        location: loc(3, 'messages/es-ES.json'),
        reason: 'custom-tag',
      },
    ]);
  });

  it('enforces nesting depth limits, rejects invalid inputs, and does not mutate caller inputs', () => {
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

    const validInput = {
      locale: 'en-US',
      messages: [obs('at-limit', nest(ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxNestingDepth))],
    };
    const snapshot = structuredClone(validInput);
    expect(findIcuEquivalentSelectorCollisions(validInput).status).toBe('checked');
    expect(validInput).toEqual(snapshot);

    expect(() =>
      findIcuEquivalentSelectorCollisions({
        locale: 'en-US',
        messages: [
          obs('over-limit', nest(ICU_EQUIVALENT_SELECTOR_COLLISION_LIMITS.maxNestingDepth + 1)),
        ],
      }),
    ).toThrow('resource limit');

    expect(() =>
      findIcuEquivalentSelectorCollisions({
        locale: 'en-US',
        messages: [obs('dup', []), obs('dup', [], loc(2))],
      }),
    ).toThrow('duplicate message id');

    expect(() =>
      findIcuEquivalentSelectorCollisions({
        locale: '   ',
        messages: [],
      }),
    ).toThrow('invalid input');
  });

  it('produces deterministic output regardless of message and branch order', () => {
    const messages = [
      obs('z', [
        {
          name: 'n',
          kind: 'plural',
          branches: [
            { selector: '=2.0', arguments: [] },
            { selector: '=2', arguments: [] },
            { selector: 'other', arguments: [] },
          ],
        },
      ]),
      obs('a', [
        {
          name: 'n',
          kind: 'selectordinal',
          branches: [
            { selector: '=01', arguments: [] },
            { selector: '=1.0', arguments: [] },
            { selector: 'other', arguments: [] },
          ],
        },
      ]),
    ];

    const first = findIcuEquivalentSelectorCollisions({ locale: 'en-US', messages });
    const second = findIcuEquivalentSelectorCollisions({
      locale: 'en-US',
      messages: [...messages].reverse(),
    });

    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => `${d.messageId}:${d.canonicalSelector}`)).toEqual([
      'a:=1',
      'z:=2',
    ]);
  });
});

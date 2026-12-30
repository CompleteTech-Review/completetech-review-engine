import { describe, expect, it } from 'vitest';
import {
  compareIcuExactSelectors,
  ICU_EXACT_SELECTOR_PARITY_LIMITS,
  ICU_EXACT_SELECTOR_PARITY_VERSION,
} from '../src/icu-exact-selector-parity.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

const loc = (line = 1, file = 'messages/source.json') => ({ file, line, column: 3 });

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

describe('ICU exact selector parity', () => {
  it('flags a missing source exact selector even when target has a zero CLDR category', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'ar-EG',
      source: [
        obs('cart.items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: 'one', arguments: [{ name: 'count', kind: 'number' }] },
              { selector: 'other', arguments: [{ name: 'count', kind: 'number' }] },
            ],
          },
        ]),
      ],
      target: [
        obs(
          'cart.items',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [
                { selector: 'zero', arguments: [] },
                { selector: 'one', arguments: [{ name: 'count', kind: 'number' }] },
                { selector: 'other', arguments: [{ name: 'count', kind: 'number' }] },
              ],
            },
          ],
          loc(4, 'messages/ar-EG.json'),
        ),
      ],
    });

    expect(result).toEqual({
      targetLocale: 'ar-EG',
      validatorVersion: ICU_EXACT_SELECTOR_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'missing-exact-selector',
          messageId: 'cart.items',
          sourceLocation: loc(1, 'messages/source.json'),
          targetLocation: loc(4, 'messages/ar-EG.json'),
          argument: 'count',
          argumentKind: 'plural',
          selector: '=0',
          path: ['count'],
        },
      ],
    });
  });

  it('ignores reordered branches and allows additional target exact selectors', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'fr-FR',
      source: [
        obs('notifications', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
      target: [
        obs(
          'notifications',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [
                { selector: 'other', arguments: [] },
                { selector: '=2', arguments: [] },
                { selector: '=1', arguments: [] },
                { selector: '=0', arguments: [] },
                { selector: 'one', arguments: [] },
              ],
            },
          ],
          loc(2, 'messages/fr-FR.json'),
        ),
      ],
    });

    expect(result).toEqual({
      targetLocale: 'fr-FR',
      validatorVersion: ICU_EXACT_SELECTOR_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('does not canonicalize exact numeric selector strings', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'de-DE',
      source: [
        obs('exact.format', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
      target: [
        obs(
          'exact.format',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [
                { selector: '=0.0', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(1, 'messages/de-DE.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-exact-selector',
        messageId: 'exact.format',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(1, 'messages/de-DE.json'),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=0',
        path: ['count'],
      },
    ]);
  });

  it('respects cardinal versus ordinal identity', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'es-ES',
      source: [
        obs('rank.mismatch', [
          {
            name: 'n',
            kind: 'selectordinal',
            branches: [
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'rank.match',
          [
            {
              name: 'n',
              kind: 'selectordinal',
              branches: [
                { selector: '=1', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(10),
        ),
      ],
      target: [
        obs(
          'rank.mismatch',
          [
            {
              name: 'n',
              kind: 'plural',
              branches: [
                { selector: '=1', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(3, 'messages/es-ES.json'),
        ),
        obs(
          'rank.match',
          [
            {
              name: 'n',
              kind: 'selectordinal',
              branches: [
                { selector: '=1', arguments: [] },
                { selector: 'other', arguments: [] },
              ],
            },
          ],
          loc(12, 'messages/es-ES.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'plural-kind-mismatch',
        messageId: 'rank.mismatch',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(3, 'messages/es-ES.json'),
        argument: 'n',
        sourceKind: 'selectordinal',
        targetKind: 'plural',
        path: ['n'],
      },
    ]);
  });

  it('keeps repeated argument names in different branch contexts separate', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'fr-FR',
      source: [
        obs('invite', [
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
                      { selector: '=0', arguments: [] },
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
      target: [
        obs(
          'invite',
          [
            {
              name: 'gender',
              kind: 'select',
              branches: [
                {
                  selector: 'male',
                  arguments: [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: [
                        { selector: 'other', arguments: [] },
                        { selector: '=0', arguments: [] },
                      ],
                    },
                  ],
                },
                {
                  selector: 'female',
                  arguments: [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: [
                        { selector: 'zero', arguments: [] },
                        { selector: 'other', arguments: [] },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
          loc(5, 'messages/fr-FR.json'),
        ),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-exact-selector',
        messageId: 'invite',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(5, 'messages/fr-FR.json'),
        argument: 'count',
        argumentKind: 'plural',
        selector: '=0',
        path: ['gender', 'female', 'count'],
      },
    ]);
  });

  it('flags missing matching plural when source exact selector has no target plural at that context', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'de-DE',
      source: [
        obs('items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
      target: [obs('items', [{ name: 'count', kind: 'number' }], loc(2, 'messages/de-DE.json'))],
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-matching-plural',
        messageId: 'items',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(2, 'messages/de-DE.json'),
        argument: 'count',
        argumentKind: 'plural',
        path: ['count'],
      },
    ]);
  });

  it('treats duplicate plural contexts and duplicate enclosing branches as inconclusive ambiguous nesting', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'en-US',
      source: [
        obs('dup-plural', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=1', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        obs(
          'dup-branch',
          [
            {
              name: 'mode',
              kind: 'select',
              branches: [
                {
                  selector: 'short',
                  arguments: [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: [
                        { selector: '=0', arguments: [] },
                        { selector: 'other', arguments: [] },
                      ],
                    },
                  ],
                },
                {
                  selector: 'short',
                  arguments: [
                    {
                      name: 'count',
                      kind: 'plural',
                      branches: [{ selector: 'other', arguments: [] }],
                    },
                  ],
                },
              ],
            },
          ],
          loc(9),
        ),
      ],
      target: [
        obs(
          'dup-plural',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [{ selector: 'other', arguments: [] }],
            },
          ],
          loc(2, 'messages/target.json'),
        ),
        obs(
          'dup-branch',
          [
            {
              name: 'mode',
              kind: 'select',
              branches: [
                {
                  selector: 'short',
                  arguments: [
                    {
                      name: 'count',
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
          ],
          loc(11, 'messages/target.json'),
        ),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-nesting',
        messageId: 'dup-branch',
        sourceLocation: loc(9, 'messages/source.json'),
        targetLocation: loc(11, 'messages/target.json'),
        argument: 'mode',
        path: ['mode', 'short'],
        reason: 'source-duplicate-enclosing-branch',
      },
      {
        code: 'ambiguous-nesting',
        messageId: 'dup-plural',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(2, 'messages/target.json'),
        argument: 'count',
        path: ['count'],
        reason: 'source-duplicate-plural-context',
      },
    ]);
  });

  it('does not report a missing plural beneath an ambiguous target branch', () => {
    const nestedPlural = () => ({
      name: 'count',
      kind: 'plural' as const,
      branches: [
        { selector: '=0', arguments: [] },
        { selector: 'other', arguments: [] },
      ],
    });
    const result = compareIcuExactSelectors({
      targetLocale: 'fr-FR',
      source: [
        obs('invite', [
          {
            name: 'gender',
            kind: 'select',
            branches: [
              { selector: 'female', arguments: [nestedPlural()] },
              { selector: 'male', arguments: [] },
            ],
          },
        ]),
      ],
      target: [
        obs(
          'invite',
          [
            {
              name: 'gender',
              kind: 'select',
              branches: [
                { selector: 'female', arguments: [nestedPlural()] },
                { selector: 'female', arguments: [nestedPlural()] },
                { selector: 'male', arguments: [] },
              ],
            },
          ],
          loc(2, 'messages/fr-FR.json'),
        ),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-nesting',
        messageId: 'invite',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(2, 'messages/fr-FR.json'),
        argument: 'gender',
        path: ['gender', 'female'],
        reason: 'target-duplicate-enclosing-branch',
      },
    ]);
  });

  it('reports absent parse coverage as inconclusive without emitting raw translation bodies', () => {
    const result = compareIcuExactSelectors({
      targetLocale: 'de-DE',
      source: [
        obs('only-source', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: '=0', arguments: [] },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
        {
          id: 'unavail',
          location: loc(2),
          status: 'unavailable',
          reason: 'parser-not-run',
        },
        {
          id: 'unsupp',
          location: loc(3),
          status: 'unsupported',
          reason: 'custom-tag',
        },
        obs('missing-branches', [{ name: 'count', kind: 'plural' }], loc(4)),
      ],
      target: [
        obs('only-target', [], loc(1, 'messages/de-DE.json')),
        obs('unavail', [], loc(2, 'messages/de-DE.json')),
        obs('unsupp', [], loc(3, 'messages/de-DE.json')),
        obs(
          'missing-branches',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [{ selector: 'other', arguments: [] }],
            },
          ],
          loc(4, 'messages/de-DE.json'),
        ),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'missing-branches',
        sourceLocation: loc(4, 'messages/source.json'),
        targetLocation: loc(4, 'messages/de-DE.json'),
        reason: 'missing-branches',
      },
      {
        code: 'missing-target-message',
        messageId: 'only-source',
        sourceLocation: loc(1, 'messages/source.json'),
      },
      {
        code: 'missing-source-message',
        messageId: 'only-target',
        targetLocation: loc(1, 'messages/de-DE.json'),
      },
      {
        code: 'syntax-unavailable',
        messageId: 'unavail',
        sourceLocation: loc(2, 'messages/source.json'),
        targetLocation: loc(2, 'messages/de-DE.json'),
        reason: 'parser-not-run',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unsupp',
        sourceLocation: loc(3, 'messages/source.json'),
        targetLocation: loc(3, 'messages/de-DE.json'),
        reason: 'custom-tag',
      },
    ]);
  });

  it('skips parity comparisons when target branching nodes have no branches', () => {
    const exactPlural = () => ({
      name: 'count',
      kind: 'plural' as const,
      branches: [
        { selector: '=0', arguments: [] },
        { selector: 'other', arguments: [] },
      ],
    });
    const result = compareIcuExactSelectors({
      targetLocale: 'de-DE',
      source: [
        obs('plural', [exactPlural()]),
        obs('select', [
          {
            name: 'gender',
            kind: 'select',
            branches: [{ selector: 'female', arguments: [exactPlural()] }],
          },
        ]),
      ],
      target: [
        obs('plural', [{ name: 'count', kind: 'plural' }], loc(2, 'messages/de-DE.json')),
        obs('select', [{ name: 'gender', kind: 'select' }], loc(3, 'messages/de-DE.json')),
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'plural',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(2, 'messages/de-DE.json'),
        reason: 'missing-branches',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'select',
        sourceLocation: loc(1, 'messages/source.json'),
        targetLocation: loc(3, 'messages/de-DE.json'),
        reason: 'missing-branches',
      },
    ]);
  });

  it('enforces nesting depth limits and does not mutate caller inputs', () => {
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
      targetLocale: 'en-US',
      source: [obs('at-limit', nest(ICU_EXACT_SELECTOR_PARITY_LIMITS.maxNestingDepth))],
      target: [
        obs(
          'at-limit',
          nest(ICU_EXACT_SELECTOR_PARITY_LIMITS.maxNestingDepth),
          loc(1, 'messages/en-US.json'),
        ),
      ],
    };
    const snapshot = structuredClone(validInput);
    expect(compareIcuExactSelectors(validInput).status).toBe('checked');
    expect(validInput).toEqual(snapshot);

    expect(() =>
      compareIcuExactSelectors({
        targetLocale: 'en-US',
        source: [obs('over-limit', nest(ICU_EXACT_SELECTOR_PARITY_LIMITS.maxNestingDepth + 1))],
        target: [],
      }),
    ).toThrow('resource limit');
  });

  it('produces deterministic output regardless of message and branch order', () => {
    const sourceA = [
      obs('z', [
        {
          name: 'n',
          kind: 'plural',
          branches: [
            { selector: '=2', arguments: [] },
            { selector: '=0', arguments: [] },
            { selector: 'other', arguments: [] },
          ],
        },
      ]),
      obs('a', [
        {
          name: 'n',
          kind: 'plural',
          branches: [
            { selector: '=1', arguments: [] },
            { selector: 'other', arguments: [] },
          ],
        },
      ]),
    ];
    const targetA = [
      obs('z', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
      obs('a', [{ name: 'n', kind: 'plural', branches: [{ selector: 'other', arguments: [] }] }]),
    ];

    const first = compareIcuExactSelectors({
      targetLocale: 'en-US',
      source: sourceA,
      target: targetA,
    });
    const second = compareIcuExactSelectors({
      targetLocale: 'en-US',
      source: [...sourceA].reverse(),
      target: [...targetA].reverse(),
    });

    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => `${d.messageId}:${d.selector}`)).toEqual([
      'a:=1',
      'z:=0',
      'z:=2',
    ]);
  });
});

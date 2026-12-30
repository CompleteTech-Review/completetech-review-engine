import { describe, expect, it } from 'vitest';
import {
  compareFormatJsPlaceholders,
  FORMATJS_PARITY_LIMITS,
  FORMATJS_PLACEHOLDER_PARITY_VERSION,
  type FormatJsMessageObservation,
  type FormatJsParityInput,
} from '../src/formatjs-placeholder-parity.js';

const sourceLoc = (line = 1) => ({ file: 'messages/en.json', line, column: 3 });
const targetLoc = (line = 1) => ({ file: 'messages/fr.json', line, column: 3 });

const obs = (
  id: string,
  args: FormatJsMessageObservation['arguments'] = [],
  location = sourceLoc(),
): FormatJsMessageObservation => ({
  id,
  location,
  status: 'parsed',
  arguments: args,
});

const baseInput = (): FormatJsParityInput => ({
  targetLocale: 'fr-FR',
  source: [
    obs('greeting', [
      { name: 'name', kind: 'argument' },
      { name: 'count', kind: 'number' },
    ]),
  ],
  target: [
    obs(
      'greeting',
      [
        { name: 'count', kind: 'number' },
        { name: 'name', kind: 'argument' },
        { name: 'name', kind: 'argument' },
      ],
      targetLoc(),
    ),
  ],
  requiredMessageIds: ['greeting'],
  sourceComplete: true,
  targetComplete: true,
});

describe('FormatJS placeholder parity comparison', () => {
  it('returns static_tool evidence with zero diagnostics for reordered and repeated arguments', () => {
    const result = compareFormatJsPlaceholders(baseInput());
    expect(result).toEqual({
      targetLocale: 'fr-FR',
      validatorVersion: FORMATJS_PLACEHOLDER_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });
  });

  it('allows locale-specific plural categories without false diagnostics', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'ru-RU',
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
                { selector: 'one', arguments: [{ name: 'count', kind: 'number' }] },
                { selector: 'few', arguments: [{ name: 'count', kind: 'number' }] },
                { selector: 'many', arguments: [{ name: 'count', kind: 'number' }] },
                { selector: 'other', arguments: [{ name: 'count', kind: 'number' }] },
              ],
            },
          ],
          targetLoc(12),
        ),
      ],
      requiredMessageIds: ['cart.items'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([]);
  });

  it('detects missing and added variables used only inside nested select and plural branches', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'de-DE',
      source: [
        obs('activity.updated', [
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
                        selector: 'other',
                        arguments: [{ name: 'actor', kind: 'argument' }],
                      },
                    ],
                  },
                ],
              },
              { selector: 'other', arguments: [] },
            ],
          },
        ]),
      ],
      target: [
        obs(
          'activity.updated',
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
                        {
                          selector: 'other',
                          arguments: [{ name: 'extra', kind: 'argument' }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
          targetLoc(5),
        ),
      ],
      requiredMessageIds: ['activity.updated'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([
      {
        code: 'missing-argument',
        messageId: 'activity.updated',
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(5),
        argument: 'actor',
        sourceKinds: ['argument'],
      },
      {
        code: 'added-argument',
        messageId: 'activity.updated',
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(5),
        argument: 'extra',
        targetKinds: ['argument'],
      },
    ]);
  });

  it('reports number versus date formatting as argument-kind-changed', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'es-ES',
      source: [obs('invoice.due', [{ name: 'value', kind: 'number' }])],
      target: [obs('invoice.due', [{ name: 'value', kind: 'date' }], targetLoc(8))],
      requiredMessageIds: ['invoice.due'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([
      {
        code: 'argument-kind-changed',
        messageId: 'invoice.due',
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(8),
        argument: 'value',
        sourceKinds: ['number'],
        targetKinds: ['date'],
      },
    ]);
  });

  it('compares full kind sets when an argument is reused across plural and scalar formatting', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'fr-FR',
      source: [
        obs('items', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'other', arguments: [{ name: 'count', kind: 'number' }] }],
          },
        ]),
      ],
      target: [
        obs(
          'items',
          [
            {
              name: 'count',
              kind: 'plural',
              branches: [{ selector: 'other', arguments: [{ name: 'count', kind: 'date' }] }],
            },
          ],
          targetLoc(2),
        ),
      ],
      requiredMessageIds: ['items'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([
      {
        code: 'argument-kind-changed',
        messageId: 'items',
        sourceLocation: sourceLoc(),
        targetLocation: targetLoc(2),
        argument: 'count',
        sourceKinds: ['number', 'plural'],
        targetKinds: ['date', 'plural'],
      },
    ]);
  });

  it('treats argument names as case-sensitive and preserves Unicode without normalization', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'ja-JP',
      source: [
        obs('profile', [
          { name: '名字', kind: 'argument' },
          { name: 'User', kind: 'argument' },
        ]),
      ],
      target: [
        obs(
          'profile',
          [
            { name: '名字', kind: 'argument' },
            { name: 'user', kind: 'argument' },
          ],
          targetLoc(),
        ),
      ],
      requiredMessageIds: ['profile'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toMatchObject([
      { code: 'missing-argument', argument: 'User', sourceKinds: ['argument'] },
      { code: 'added-argument', argument: 'user', targetKinds: ['argument'] },
    ]);
  });

  it('distinguishes missing messages from unknown messages under partial inventories', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'fr-FR',
      source: [obs('a'), obs('b')],
      target: [obs('a', [], targetLoc())],
      requiredMessageIds: ['b', 'c'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([
      { code: 'missing-message', messageId: 'b', sourceLocation: sourceLoc() },
      { code: 'missing-source-message', messageId: 'c' },
    ]);
    expect(compareFormatJsPlaceholders({ ...input, targetComplete: false }).diagnostics).toEqual([
      { code: 'unknown-message', messageId: 'b', sourceLocation: sourceLoc() },
      { code: 'missing-source-message', messageId: 'c' },
    ]);
    expect(compareFormatJsPlaceholders({ ...input, sourceComplete: false }).diagnostics).toEqual([
      { code: 'missing-message', messageId: 'b', sourceLocation: sourceLoc() },
      { code: 'unknown-message', messageId: 'c' },
    ]);
  });

  it('distinguishes unavailable observations from unsupported syntax', () => {
    const input: FormatJsParityInput = {
      targetLocale: 'fr-FR',
      source: [
        {
          id: 'unavail',
          location: sourceLoc(1),
          status: 'unavailable',
          reason: 'parser-not-run',
        },
        {
          id: 'unsupp',
          location: sourceLoc(2),
          status: 'unsupported',
          reason: 'custom-tag',
        },
        obs('mixed-kind', [{ name: 'link', kind: 'tag' }], sourceLoc(3)),
        obs(
          'unexpected-branch',
          [{ name: 'x', kind: 'number', branches: [{ selector: 'other', arguments: [] }] }],
          sourceLoc(4),
        ),
        {
          id: 'both-bad',
          location: sourceLoc(5),
          status: 'unavailable',
          reason: 'ast-missing',
        },
      ],
      target: [
        obs('unavail', [], targetLoc(1)),
        obs('unsupp', [], targetLoc(2)),
        obs('mixed-kind', [{ name: 'link', kind: 'argument' }], targetLoc(3)),
        obs('unexpected-branch', [{ name: 'x', kind: 'number' }], targetLoc(4)),
        {
          id: 'both-bad',
          location: targetLoc(5),
          status: 'unsupported',
          reason: 'skeleton-syntax',
        },
      ],
      requiredMessageIds: ['both-bad', 'mixed-kind', 'unavail', 'unexpected-branch', 'unsupp'],
      sourceComplete: true,
      targetComplete: true,
    };
    expect(compareFormatJsPlaceholders(input).diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'both-bad',
        sourceLocation: sourceLoc(5),
        targetLocation: targetLoc(5),
        reason: 'ast-missing',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'both-bad',
        sourceLocation: sourceLoc(5),
        targetLocation: targetLoc(5),
        reason: 'skeleton-syntax',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'mixed-kind',
        sourceLocation: sourceLoc(3),
        targetLocation: targetLoc(3),
        reason: 'unsupported-argument-kind',
      },
      {
        code: 'syntax-unavailable',
        messageId: 'unavail',
        sourceLocation: sourceLoc(1),
        targetLocation: targetLoc(1),
        reason: 'parser-not-run',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unexpected-branch',
        sourceLocation: sourceLoc(4),
        targetLocation: targetLoc(4),
        reason: 'unexpected-branches',
      },
      {
        code: 'unsupported-syntax',
        messageId: 'unsupp',
        sourceLocation: sourceLoc(2),
        targetLocation: targetLoc(2),
        reason: 'custom-tag',
      },
    ]);
  });

  it('produces identical diagnostics regardless of inventory or requiredMessageIds ordering and deduplicates required IDs', () => {
    const a = compareFormatJsPlaceholders({
      targetLocale: 'fr-FR',
      source: [
        obs('z', [{ name: 'b', kind: 'argument' }]),
        obs('a', [{ name: 'x', kind: 'date' }]),
      ],
      target: [obs('a', [{ name: 'x', kind: 'time' }], targetLoc()), obs('z', [], targetLoc())],
      requiredMessageIds: ['z', 'a', 'z'],
      sourceComplete: true,
      targetComplete: true,
    });
    const b = compareFormatJsPlaceholders({
      targetLocale: 'fr-FR',
      source: [
        obs('a', [{ name: 'x', kind: 'date' }]),
        obs('z', [{ name: 'b', kind: 'argument' }]),
      ],
      target: [obs('z', [], targetLoc()), obs('a', [{ name: 'x', kind: 'time' }], targetLoc())],
      requiredMessageIds: ['a', 'z'],
      sourceComplete: true,
      targetComplete: true,
    });
    expect(a).toEqual(b);
    expect(a.diagnostics.map((d) => [d.messageId, d.code])).toEqual([
      ['a', 'argument-kind-changed'],
      ['z', 'missing-argument'],
    ]);
  });

  it('does not mutate caller inputs and rejects malformed structures', () => {
    const input = baseInput();
    const snapshot = structuredClone(input);
    compareFormatJsPlaceholders(input);
    expect(input).toEqual(snapshot);

    expect(() => compareFormatJsPlaceholders({ ...input, targetLocale: '   ' })).toThrow(
      'invalid input',
    );
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        source: [obs('dup'), obs('dup')],
      }),
    ).toThrow('duplicate message id');
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        requiredMessageIds: new Array<string>(1),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        source: [
          {
            id: 'bad-loc',
            location: { file: 'en.json', line: 0 },
            status: 'parsed',
            arguments: [],
          },
        ],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        source: [
          {
            id: 'missing-args',
            location: sourceLoc(),
            status: 'parsed',
          },
        ],
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        source: [
          {
            id: 'unavail-with-args',
            location: sourceLoc(),
            status: 'unavailable',
            arguments: [],
          },
        ],
      }),
    ).toThrow('invalid input');

    const sharedArg = { name: 'x', kind: 'argument' };
    expect(() =>
      compareFormatJsPlaceholders({
        ...input,
        source: [obs('shared', [sharedArg, sharedArg])],
      }),
    ).toThrow('invalid input');
  });

  it('enforces nesting depth, per-message argument, inventory size, and diagnostic limits', () => {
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
      compareFormatJsPlaceholders({
        targetLocale: 'fr-FR',
        source: [obs('deep', nest(FORMATJS_PARITY_LIMITS.maxNestingDepth))],
        target: [obs('deep', nest(FORMATJS_PARITY_LIMITS.maxNestingDepth), targetLoc())],
        requiredMessageIds: ['deep'],
        sourceComplete: true,
        targetComplete: true,
      }).diagnostics,
    ).toEqual([]);

    expect(() =>
      compareFormatJsPlaceholders({
        targetLocale: 'fr-FR',
        source: [obs('too-deep', nest(FORMATJS_PARITY_LIMITS.maxNestingDepth + 1))],
        target: [obs('too-deep', [], targetLoc())],
        requiredMessageIds: ['too-deep'],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('resource limit');

    expect(() =>
      compareFormatJsPlaceholders({
        ...baseInput(),
        requiredMessageIds: Array.from(
          { length: FORMATJS_PARITY_LIMITS.maxRequiredMessageIds + 1 },
          (_, i) => `m${i}`,
        ),
      }),
    ).toThrow('resource limit');

    expect(() =>
      compareFormatJsPlaceholders({
        ...baseInput(),
        source: [
          obs('long', [
            {
              name: 'x'.repeat(FORMATJS_PARITY_LIMITS.maxArgumentNameLength + 1),
              kind: 'argument',
            },
          ]),
        ],
      }),
    ).toThrow('resource limit');

    const manyArgs = (prefix: string) =>
      Array.from({ length: 5 }, (_, branchIndex) => ({
        name: `s${branchIndex}`,
        kind: 'select',
        branches: [
          {
            selector: 'other',
            arguments: Array.from({ length: 999 }, (_, argIndex) => ({
              name: `${prefix}_${branchIndex}_${argIndex}`,
              kind: 'argument',
            })),
          },
        ],
      }));

    expect(() =>
      compareFormatJsPlaceholders({
        targetLocale: 'fr-FR',
        source: [
          obs('a', manyArgs('a')),
          obs('b', manyArgs('b')),
          obs('c', manyArgs('c')),
          obs('d', manyArgs('d')),
          obs('e', [{ name: 'overflow', kind: 'argument' }]),
        ],
        target: [
          obs('a', [], targetLoc()),
          obs('b', [], targetLoc()),
          obs('c', [], targetLoc()),
          obs('d', [], targetLoc()),
          obs('e', [], targetLoc()),
        ],
        requiredMessageIds: ['a', 'b', 'c', 'd', 'e'],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('resource limit');
  });
});

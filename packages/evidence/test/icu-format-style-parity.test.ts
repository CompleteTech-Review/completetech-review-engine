import { describe, expect, it } from 'vitest';
import {
  compareIcuFormatStyleParity,
  type IcuFormatStyleArgument,
  type IcuFormatStyleObservation,
} from '../src/icu-format-style-parity.js';

const loc = (line: number) => ({ file: 'messages.json', line, column: 2 });
const obs = (
  id: string,
  args: readonly IcuFormatStyleArgument[],
  line = 1,
): IcuFormatStyleObservation => ({
  id,
  location: loc(line),
  status: 'parsed',
  arguments: args,
});
const run = (
  source: readonly IcuFormatStyleObservation[],
  target: readonly IcuFormatStyleObservation[],
) =>
  compareIcuFormatStyleParity({
    targetLocale: 'fr-FR',
    source,
    target,
    requiredMessageIds: ['price'],
    sourceComplete: true,
    targetComplete: true,
  });

describe('ICU format style parity', () => {
  it('reports currency skeleton changes with locations and no message bodies', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [
        obs(
          'price',
          [
            {
              name: 'amount',
              kind: 'number',
              formatting: { status: 'available', skeleton: 'currency/EUR' },
            },
          ],
          4,
        ),
      ],
    );
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'format-skeleton-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(4),
        argument: 'amount',
        argumentKind: 'number',
        path: [],
        sourceSkeleton: 'currency/USD',
        targetSkeleton: 'currency/EUR',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('amount in raw message');
  });

  it('ignores reordered arguments and differences outside a retained branch path', () => {
    const source = obs('price', [
      {
        name: 'currency',
        kind: 'select',
        branches: [
          {
            selector: 'cash',
            arguments: [
              {
                name: 'amount',
                kind: 'number',
                formatting: { status: 'available', style: 'currency' },
              },
            ],
          },
          {
            selector: 'card',
            arguments: [
              {
                name: 'amount',
                kind: 'number',
                formatting: { status: 'available', style: 'decimal' },
              },
            ],
          },
        ],
      },
      { name: 'when', kind: 'date' },
    ]);
    const target = obs('price', [
      { name: 'when', kind: 'date', formatting: { status: 'available', style: 'short' } },
      {
        name: 'currency',
        kind: 'select',
        branches: [
          {
            selector: 'card',
            arguments: [
              {
                name: 'amount',
                kind: 'number',
                formatting: { status: 'available', style: 'decimal' },
              },
            ],
          },
          {
            selector: 'cash',
            arguments: [
              {
                name: 'amount',
                kind: 'number',
                formatting: { status: 'available', style: 'accounting' },
              },
            ],
          },
        ],
      },
    ]);
    expect(run([source], [target]).diagnostics).toEqual([
      {
        code: 'format-style-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        argumentKind: 'number',
        path: ['currency', 'cash'],
        sourceStyle: 'currency',
        targetStyle: 'accounting',
        sourceDefault: false,
        targetDefault: false,
      },
      {
        code: 'format-style-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        targetStyle: 'short',
        sourceDefault: true,
        targetDefault: false,
      },
    ]);
  });

  it('compares repeated arguments at the same branch path by occurrence', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'percent' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'percent' },
          },
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'percent' },
          },
        ]),
      ],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'format-skeleton-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'n',
        argumentKind: 'number',
        path: [],
        sourceSkeleton: 'currency/USD',
        targetSkeleton: 'percent',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
  });

  it('ignores reordering repeated same-name formats and compares unmatched values', () => {
    const argument = (skeleton: string): IcuFormatStyleArgument => ({
      name: 'n',
      kind: 'number',
      formatting: { status: 'available', skeleton },
    });
    const reordered = run(
      [obs('price', [argument('percent'), argument('integer')])],
      [obs('price', [argument('integer'), argument('percent')])],
    );
    expect(reordered.diagnostics).toEqual([]);

    const changed = run(
      [obs('price', [argument('percent'), argument('integer')])],
      [obs('price', [argument('currency/USD'), argument('integer')])],
    );
    expect(changed.diagnostics).toEqual([
      {
        code: 'format-skeleton-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'n',
        argumentKind: 'number',
        path: [],
        sourceSkeleton: 'percent',
        targetSkeleton: 'currency/USD',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
  });

  it('marks defaults from normalized formatting state across styles and skeletons', () => {
    const explicitStyleToSkeleton = run(
      [
        obs('price', [
          { name: 'when', kind: 'date', formatting: { status: 'available', style: 'short' } },
        ]),
      ],
      [
        obs('price', [
          { name: 'when', kind: 'date', formatting: { status: 'available', skeleton: 'yyyyMMdd' } },
        ]),
      ],
    );
    expect(
      explicitStyleToSkeleton.diagnostics.map((d) => [d.code, d.sourceDefault, d.targetDefault]),
    ).toEqual([
      ['format-skeleton-changed', false, false],
      ['format-style-changed', false, false],
    ]);

    const defaultToSkeleton = run(
      [obs('price', [{ name: 'when', kind: 'date' }])],
      [
        obs('price', [
          { name: 'when', kind: 'date', formatting: { status: 'available', skeleton: 'yyyyMMdd' } },
        ]),
      ],
    );
    expect(
      defaultToSkeleton.diagnostics.map((d) => [d.code, d.sourceDefault, d.targetDefault]),
    ).toEqual([['format-skeleton-changed', true, false]]);
  });

  it('distinguishes defaults from unavailable formatting metadata', () => {
    const result = run(
      [
        obs('price', [
          { name: 'amount', kind: 'number' },
          {
            name: 'when',
            kind: 'date',
            formatting: { status: 'unavailable', reason: 'parser-omitted-style' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'percent' },
          },
          { name: 'when', kind: 'date' },
        ]),
      ],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'format-skeleton-changed',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'amount',
        argumentKind: 'number',
        path: [],
        targetSkeleton: 'percent',
        sourceDefault: true,
        targetDefault: false,
      },
      {
        code: 'format-metadata-unavailable',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        reason: 'source-format-metadata-unavailable',
      },
    ]);
  });

  it('does not compare translated identical styles, rejects duplicate IDs, and marks unsupported syntax', () => {
    const identical = run(
      [
        obs('price', [
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'n',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
    );
    expect(identical.diagnostics).toEqual([]);
    expect(() =>
      compareIcuFormatStyleParity({
        targetLocale: 'fr-FR',
        source: [obs('price', []), obs('price', [])],
        target: [],
        requiredMessageIds: ['price'],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('duplicate message id');
    const unsupported = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', style: 'currency' },
          },
        ]),
      ],
      [{ id: 'price', location: loc(2), status: 'unsupported', reason: 'custom-icu-syntax' }],
    );
    expect(unsupported.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'price',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        reason: 'custom-icu-syntax',
      },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  ICU_SKELETON_CURRENCY_BINDING_LIMITS,
  ICU_SKELETON_CURRENCY_BINDING_VERSION,
  checkIcuSkeletonCurrencyBinding,
  type IcuCurrencyCallSite,
  type IcuSkeletonCurrencyArgument,
  type IcuSkeletonCurrencyObservation,
} from '../src/icu-skeleton-currency-binding.js';

const loc = (file: string, line: number, column = 1) => ({ file, line, column });

const obs = (
  id: string,
  args: readonly IcuSkeletonCurrencyArgument[],
  file = 'messages.json',
  line = 1,
): IcuSkeletonCurrencyObservation => ({
  id,
  location: loc(file, line, 2),
  status: 'parsed',
  arguments: args,
});

const callSite = (
  id: string,
  messageId: string,
  argument: string,
  requirement: IcuCurrencyCallSite['requirement'],
  path: readonly string[] = [],
  line = 10,
): IcuCurrencyCallSite => ({
  id,
  messageId,
  argument,
  path,
  location: loc('checkout.ts', line, 4),
  requirement,
});

const run = (
  source: readonly IcuSkeletonCurrencyObservation[],
  target: readonly IcuSkeletonCurrencyObservation[],
  callSites: readonly IcuCurrencyCallSite[],
  overrides: {
    targetLocale?: string;
    requiredMessageIds?: readonly string[];
    sourceComplete?: boolean;
    targetComplete?: boolean;
  } = {},
) =>
  checkIcuSkeletonCurrencyBinding({
    targetLocale: overrides.targetLocale ?? 'fr-FR',
    source,
    target,
    callSites,
    requiredMessageIds: overrides.requiredMessageIds ?? ['price'],
    sourceComplete: overrides.sourceComplete ?? true,
    targetComplete: overrides.targetComplete ?? true,
  });

describe('ICU skeleton currency binding', () => {
  it('detects retained mismatch even when source and translation skeletons agree', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: '::currency/EUR' },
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
          'messages.fr.json',
          4,
        ),
      ],
      [callSite('cs-1', 'price', 'amount', { status: 'fixed', currency: 'usd' })],
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.validatorVersion).toBe(ICU_SKELETON_CURRENCY_BINDING_VERSION);
    expect(result.diagnostics).toEqual([
      {
        code: 'currency-binding-mismatch',
        messageId: 'price',
        side: 'source',
        argument: 'amount',
        path: [],
        sourceLocation: loc('messages.json', 1, 2),
        targetLocation: loc('messages.fr.json', 4, 2),
        callSiteId: 'cs-1',
        callSiteLocation: loc('checkout.ts', 10, 4),
        boundCurrency: 'EUR',
        requiredCurrency: 'USD',
        skeleton: 'currency/EUR',
      },
      {
        code: 'currency-binding-mismatch',
        messageId: 'price',
        side: 'target',
        argument: 'amount',
        path: [],
        sourceLocation: loc('messages.json', 1, 2),
        targetLocation: loc('messages.fr.json', 4, 2),
        callSiteId: 'cs-1',
        callSiteLocation: loc('checkout.ts', 10, 4),
        boundCurrency: 'EUR',
        requiredCurrency: 'USD',
        skeleton: 'currency/EUR',
      },
    ]);
  });

  it('accepts reordered skeleton tokens and changed display width when currency matches', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: {
              status: 'available',
              skeleton: 'unit-width-short .00 currency/USD',
            },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: {
              status: 'available',
              skeleton: '::currency/usd unit-width-narrow .00',
            },
          },
        ]),
      ],
      [callSite('cs-1', 'price', 'amount', { status: 'fixed', currency: 'USD' })],
      { targetLocale: 'ja-JP' },
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('matches branch-specific currencies using normalized branch paths', () => {
    const message = (euCurrency: string): IcuSkeletonCurrencyObservation =>
      obs('price', [
        {
          name: 'region',
          kind: 'select',
          branches: [
            {
              selector: '  eu  ',
              arguments: [
                {
                  name: 'amount',
                  kind: 'number',
                  formatting: { status: 'available', skeleton: `currency/${euCurrency}` },
                },
              ],
            },
            {
              selector: 'us',
              arguments: [
                {
                  name: 'amount',
                  kind: 'number',
                  formatting: { status: 'available', skeleton: 'currency/USD' },
                },
              ],
            },
          ],
        },
      ]);

    const result = run(
      [message('EUR')],
      [message('GBP')],
      [
        callSite(
          'cs-eu',
          'price',
          'amount',
          { status: 'fixed', currency: 'EUR' },
          ['region', 'eu'],
          12,
        ),
        callSite(
          'cs-us',
          'price',
          'amount',
          { status: 'fixed', currency: 'USD' },
          ['region', 'us'],
          16,
        ),
      ],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'currency-binding-mismatch',
        messageId: 'price',
        side: 'target',
        argument: 'amount',
        path: ['region', 'eu'],
        sourceLocation: loc('messages.json', 1, 2),
        targetLocation: loc('messages.json', 1, 2),
        callSiteId: 'cs-eu',
        callSiteLocation: loc('checkout.ts', 12, 4),
        boundCurrency: 'GBP',
        requiredCurrency: 'EUR',
        skeleton: 'currency/GBP',
      },
    ]);
  });

  it('preserves multiple call sites per message and reports contradictory requirements distinctly', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/EUR' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/EUR' },
          },
        ]),
      ],
      [
        callSite('cs-a', 'price', 'amount', { status: 'fixed', currency: 'USD' }, [], 10),
        callSite('cs-b', 'price', 'amount', { status: 'fixed', currency: 'GBP' }, [], 20),
      ],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'contradictory-call-site-requirements',
        messageId: 'price',
        argument: 'amount',
        path: [],
        sourceLocation: loc('messages.json', 1, 2),
        targetLocation: loc('messages.json', 1, 2),
        callSiteIds: ['cs-a', 'cs-b'],
        callSiteLocations: [loc('checkout.ts', 10, 4), loc('checkout.ts', 20, 4)],
        requiredCurrencies: ['GBP', 'USD'],
        reason: 'conflicting-call-site-currencies',
      },
    ]);
  });

  it('keeps dynamic currency and unsupported styles/skeletons distinct from confirmed mismatches', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'dyn',
            kind: 'number',
            formatting: { status: 'available', style: 'currency' },
          },
          {
            name: 'pct',
            kind: 'number',
            formatting: { status: 'available', style: 'percent' },
          },
          {
            name: 'bad',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD currency/EUR' },
          },
          {
            name: 'plain',
            kind: 'number',
          },
          {
            name: 'siteDyn',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'dyn',
            kind: 'number',
            formatting: { status: 'available', style: 'currency' },
          },
          {
            name: 'pct',
            kind: 'number',
            formatting: { status: 'available', style: 'percent' },
          },
          {
            name: 'bad',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD currency/EUR' },
          },
          {
            name: 'plain',
            kind: 'number',
          },
          {
            name: 'siteDyn',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [
        callSite('cs-dyn', 'price', 'dyn', { status: 'fixed', currency: 'USD' }, [], 1),
        callSite('cs-pct', 'price', 'pct', { status: 'fixed', currency: 'USD' }, [], 2),
        callSite('cs-bad', 'price', 'bad', { status: 'fixed', currency: 'USD' }, [], 3),
        callSite('cs-plain', 'price', 'plain', { status: 'fixed', currency: 'USD' }, [], 4),
        callSite(
          'cs-site-dyn',
          'price',
          'siteDyn',
          { status: 'dynamic', reason: 'runtime-selected-currency' },
          [],
          5,
        ),
      ],
    );

    expect(result.diagnostics.some((d) => d.code === 'currency-binding-mismatch')).toBe(false);
    expect(result.diagnostics.map((d) => [d.argument, d.side ?? 'site', d.code])).toEqual([
      ['bad', 'source', 'unsupported-skeleton'],
      ['bad', 'target', 'unsupported-skeleton'],
      ['dyn', 'source', 'dynamic-currency'],
      ['dyn', 'target', 'dynamic-currency'],
      ['pct', 'source', 'unsupported-style'],
      ['pct', 'target', 'unsupported-style'],
      ['plain', 'source', 'unsupported-style'],
      ['plain', 'target', 'unsupported-style'],
      ['siteDyn', 'site', 'dynamic-currency'],
    ]);
  });

  it('checks every occurrence of repeated arguments at the same branch path', () => {
    const result = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/JPY unit-width-iso-code' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [callSite('cs-1', 'price', 'amount', { status: 'fixed', currency: 'USD' })],
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'currency-binding-mismatch',
        messageId: 'price',
        side: 'source',
        argument: 'amount',
        path: [],
        sourceLocation: loc('messages.json', 1, 2),
        targetLocation: loc('messages.json', 1, 2),
        callSiteId: 'cs-1',
        callSiteLocation: loc('checkout.ts', 10, 4),
        boundCurrency: 'JPY',
        requiredCurrency: 'USD',
        skeleton: 'currency/JPY unit-width-iso-code',
        displayWidth: 'iso-code',
      },
    ]);
  });

  it('reports incomplete metadata without treating missing data as a mismatch', () => {
    const incomplete = run(
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'unavailable', reason: 'parser-omitted-skeleton' },
          },
        ]),
      ],
      [
        obs('price', [
          {
            name: 'amount',
            kind: 'number',
            formatting: { status: 'available', skeleton: 'currency/USD' },
          },
        ]),
      ],
      [callSite('cs-1', 'price', 'amount', { status: 'unavailable', reason: 'untracked-prop' })],
    );

    expect(incomplete.diagnostics.map((d) => [d.side ?? 'site', d.code, d.reason])).toEqual([
      ['site', 'call-site-currency-unavailable', 'untracked-prop'],
      ['source', 'format-metadata-unavailable', 'parser-omitted-skeleton'],
    ]);

    const unknownMsg = run(
      [],
      [],
      [callSite('cs-1', 'other', 'amount', { status: 'fixed', currency: 'USD' })],
      {
        requiredMessageIds: ['other'],
        sourceComplete: false,
        targetComplete: false,
      },
    );
    expect(unknownMsg.diagnostics).toEqual([{ code: 'unknown-message', messageId: 'other' }]);
  });

  it('reuses FormatJS bounds and rejects duplicate ids or malformed paths', () => {
    expect(ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxMessagesPerInventory).toBe(5000);
    expect(ICU_SKELETON_CURRENCY_BINDING_LIMITS.maxNodesPerInventory).toBe(50000);
    expect(() =>
      run(
        [obs('price', [])],
        [obs('price', [])],
        [callSite('cs-1', 'price', 'amount', { status: 'fixed', currency: 'USD' }, ['region'])],
      ),
    ).toThrow('invalid input');
    expect(() =>
      run(
        [obs('price', [])],
        [obs('price', [])],
        [
          callSite('cs-dup', 'price', 'amount', { status: 'fixed', currency: 'USD' }),
          callSite('cs-dup', 'price', 'amount', { status: 'fixed', currency: 'USD' }),
        ],
      ),
    ).toThrow('duplicate call site id');
    expect(() =>
      run(
        [obs('price', [])],
        [obs('price', [])],
        [callSite('cs-1', 'price', 'amount', { status: 'fixed', currency: 'US' })],
      ),
    ).toThrow('invalid input');
  });
});

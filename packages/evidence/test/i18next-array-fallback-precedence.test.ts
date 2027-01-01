import { describe, expect, it } from 'vitest';
import {
  checkI18nextArrayFallbackPrecedence,
  I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS,
  I18NEXT_ARRAY_FALLBACK_PRECEDENCE_VERSION,
  type I18nextFallbackCatalog,
  type I18nextFallbackCallSite,
} from '../src/i18next-array-fallback-precedence.js';

function site(
  overrides: Partial<I18nextFallbackCallSite> & Pick<I18nextFallbackCallSite, 'keys'>,
): I18nextFallbackCallSite {
  return {
    id: 'checkout-title',
    file: 'src/Checkout.tsx',
    line: 24,
    locale: 'en',
    namespace: 'common',
    emptyValuePolicy: 'skip-empty',
    ...overrides,
  };
}

function catalog(
  overrides: Partial<I18nextFallbackCatalog> & Pick<I18nextFallbackCatalog, 'entries'>,
): I18nextFallbackCatalog {
  return {
    locale: 'en',
    namespace: 'common',
    complete: true,
    ...overrides,
  };
}

describe('i18next array fallback precedence', () => {
  it('detects when an earlier generic key masks a previously selected specific key', () => {
    const callSite = site({ keys: ['errors.generic', 'errors.paymentDeclined'] });
    const result = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [{ key: 'errors.paymentDeclined', outcome: 'present' }],
          }),
        ],
      },
      head: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [
              { key: 'errors.generic', outcome: 'present' },
              { key: 'errors.paymentDeclined', outcome: 'present' },
            ],
          }),
        ],
      },
    });

    expect(result).toEqual({
      validatorVersion: I18NEXT_ARRAY_FALLBACK_PRECEDENCE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'earlier-key-masked-selection',
          callSiteId: 'checkout-title',
          file: 'src/Checkout.tsx',
          line: 24,
          previous: {
            locale: 'en',
            namespace: 'common',
            emptyValuePolicy: 'skip-empty',
            status: 'selected',
            key: 'errors.paymentDeclined',
            position: 1,
          },
          current: {
            locale: 'en',
            namespace: 'common',
            emptyValuePolicy: 'skip-empty',
            status: 'selected',
            key: 'errors.generic',
            position: 0,
          },
        },
      ],
    });
  });

  it('detects when a catalog edit forces a later fallback', () => {
    const callSite = site({ keys: ['errors.paymentDeclined', 'errors.generic', 'errors.default'] });
    const result = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [
              { key: 'errors.paymentDeclined', outcome: 'present' },
              { key: 'errors.default', outcome: 'present' },
            ],
          }),
        ],
      },
      head: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [
              { key: 'errors.paymentDeclined', outcome: 'missing' },
              { key: 'errors.default', outcome: 'present' },
            ],
          }),
        ],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'later-fallback-forced',
        callSiteId: 'checkout-title',
        file: 'src/Checkout.tsx',
        line: 24,
        previous: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'errors.paymentDeclined',
          position: 0,
        },
        current: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'errors.default',
          position: 2,
        },
      },
    ]);
  });

  it('respects skip-empty and accept-empty policies', () => {
    const baseCatalog = catalog({
      entries: [
        { key: 'a', outcome: 'empty' },
        { key: 'b', outcome: 'present' },
      ],
    });

    const skipped = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [site({ keys: ['a', 'b'], emptyValuePolicy: 'skip-empty' })],
        catalogs: [baseCatalog],
      },
      head: {
        callSites: [site({ keys: ['a', 'b'], emptyValuePolicy: 'accept-empty' })],
        catalogs: [baseCatalog],
      },
    });

    expect(skipped.status).toBe('checked');
    expect(skipped.diagnostics).toEqual([
      {
        code: 'earlier-key-masked-selection',
        callSiteId: 'checkout-title',
        file: 'src/Checkout.tsx',
        line: 24,
        previous: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'b',
          position: 1,
        },
        current: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'accept-empty',
          status: 'selected',
          key: 'a',
          position: 0,
        },
      },
    ]);

    const stayedEmpty = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [site({ keys: ['a', 'b'], emptyValuePolicy: 'accept-empty' })],
        catalogs: [baseCatalog],
      },
      head: {
        callSites: [site({ keys: ['a', 'b'], emptyValuePolicy: 'accept-empty' })],
        catalogs: [
          catalog({
            entries: [
              { key: 'a', outcome: 'present' },
              { key: 'b', outcome: 'present' },
            ],
          }),
        ],
      },
    });

    expect(stayedEmpty.status).toBe('checked');
    expect(stayedEmpty.diagnostics).toEqual([]);
  });

  it('reports inconclusive when an earlier candidate outcome is unknown', () => {
    const callSite = site({ keys: ['first', 'second'] });
    const result = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [{ key: 'second', outcome: 'present' }],
          }),
        ],
      },
      head: {
        callSites: [callSite],
        catalogs: [
          catalog({
            entries: [
              { key: 'first', outcome: 'unknown' },
              { key: 'second', outcome: 'present' },
            ],
          }),
        ],
      },
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive-fallback',
        callSiteId: 'checkout-title',
        file: 'src/Checkout.tsx',
        line: 24,
        previous: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'second',
          position: 1,
        },
        current: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'inconclusive',
          unknownCandidateKey: 'first',
          unknownCandidatePosition: 0,
        },
      },
    ]);
  });

  it('isolates identical keys across namespaces and locales', () => {
    const commonSite = site({ id: 'common-status', namespace: 'common', keys: ['a', 'b'] });
    const billingSite = site({ id: 'billing-status', namespace: 'billing', keys: ['a', 'b'] });
    const frenchSite = site({
      id: 'fr-status',
      locale: 'fr',
      namespace: 'common',
      keys: ['a', 'b'],
    });

    const result = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [commonSite, billingSite, frenchSite],
        catalogs: [
          catalog({ namespace: 'common', entries: [{ key: 'b', outcome: 'present' }] }),
          catalog({ namespace: 'billing', entries: [{ key: 'b', outcome: 'present' }] }),
          catalog({
            locale: 'fr',
            namespace: 'common',
            entries: [{ key: 'b', outcome: 'present' }],
          }),
        ],
      },
      head: {
        callSites: [commonSite, billingSite, frenchSite],
        catalogs: [
          catalog({
            namespace: 'common',
            entries: [
              { key: 'a', outcome: 'present' },
              { key: 'b', outcome: 'present' },
            ],
          }),
          catalog({ namespace: 'billing', entries: [{ key: 'b', outcome: 'present' }] }),
          catalog({
            locale: 'fr',
            namespace: 'common',
            entries: [{ key: 'b', outcome: 'present' }],
          }),
        ],
      },
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.callSiteId).toBe('common-status');
    expect(result.diagnostics[0]?.code).toBe('earlier-key-masked-selection');
  });

  it('detects key changes from reordered fallback lists', () => {
    const bothPresent = catalog({
      entries: [
        { key: 'specific', outcome: 'present' },
        { key: 'generic', outcome: 'present' },
      ],
    });

    const sameIndexSwap = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [site({ keys: ['specific', 'generic'] })],
        catalogs: [bothPresent],
      },
      head: {
        callSites: [site({ keys: ['generic', 'specific'] })],
        catalogs: [bothPresent],
      },
    });

    expect(sameIndexSwap.status).toBe('checked');
    expect(sameIndexSwap.diagnostics).toEqual([
      {
        code: 'selected-key-changed',
        callSiteId: 'checkout-title',
        file: 'src/Checkout.tsx',
        line: 24,
        previous: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'specific',
          position: 0,
        },
        current: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'generic',
          position: 0,
        },
      },
    ]);

    const shiftedPosition = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [site({ keys: ['missing', 'specific'] })],
        catalogs: [catalog({ entries: [{ key: 'specific', outcome: 'present' }] })],
      },
      head: {
        callSites: [site({ keys: ['specific', 'missing'] })],
        catalogs: [catalog({ entries: [{ key: 'specific', outcome: 'present' }] })],
      },
    });

    expect(shiftedPosition.diagnostics[0]?.code).toBe('earlier-key-masked-selection');
    expect(shiftedPosition.diagnostics[0]?.previous.position).toBe(1);
    expect(shiftedPosition.diagnostics[0]?.current.position).toBe(0);
  });

  it('treats unlisted keys in incomplete or absent catalogs as unknown', () => {
    const callSite = site({ keys: ['first', 'second'] });
    const incomplete = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [catalog({ complete: true, entries: [{ key: 'second', outcome: 'present' }] })],
      },
      head: {
        callSites: [callSite],
        catalogs: [catalog({ complete: false, entries: [{ key: 'second', outcome: 'present' }] })],
      },
    });

    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics[0]?.code).toBe('inconclusive-fallback');
    expect(incomplete.diagnostics[0]?.current).toEqual({
      locale: 'en',
      namespace: 'common',
      emptyValuePolicy: 'skip-empty',
      status: 'inconclusive',
      unknownCandidateKey: 'first',
      unknownCandidatePosition: 0,
    });

    const absent = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [catalog({ complete: true, entries: [{ key: 'second', outcome: 'present' }] })],
      },
      head: {
        callSites: [callSite],
        catalogs: [],
      },
    });

    expect(absent.status).toBe('inconclusive');
    expect(absent.diagnostics[0]?.current.unknownCandidateKey).toBe('first');
  });

  it('detects fallback recovery and exhaustion', () => {
    const callSite = site({ keys: ['a', 'b'] });
    const recovered = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [catalog({ entries: [] })],
      },
      head: {
        callSites: [callSite],
        catalogs: [catalog({ entries: [{ key: 'b', outcome: 'present' }] })],
      },
    });

    expect(recovered.status).toBe('checked');
    expect(recovered.diagnostics).toEqual([
      {
        code: 'fallback-recovered',
        callSiteId: 'checkout-title',
        file: 'src/Checkout.tsx',
        line: 24,
        previous: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'exhausted',
        },
        current: {
          locale: 'en',
          namespace: 'common',
          emptyValuePolicy: 'skip-empty',
          status: 'selected',
          key: 'b',
          position: 1,
        },
      },
    ]);

    const exhausted = checkI18nextArrayFallbackPrecedence({
      base: {
        callSites: [callSite],
        catalogs: [catalog({ entries: [{ key: 'b', outcome: 'present' }] })],
      },
      head: {
        callSites: [callSite],
        catalogs: [catalog({ entries: [{ key: 'b', outcome: 'empty' }] })],
      },
    });

    expect(exhausted.status).toBe('checked');
    expect(exhausted.diagnostics[0]?.code).toBe('fallback-exhausted');
    expect(exhausted.diagnostics[0]?.previous.key).toBe('b');
    expect(exhausted.diagnostics[0]?.current.status).toBe('exhausted');
  });

  it('returns no diagnostics when selection is unchanged and treats dots as literal', () => {
    const callSite = site({ keys: ['a.b', 'c.d'] });
    const rev = {
      callSites: [callSite],
      catalogs: [
        catalog({
          entries: [{ key: 'c.d', outcome: 'present' }],
        }),
      ],
    };

    const result = checkI18nextArrayFallbackPrecedence({ base: rev, head: rev });
    expect(result).toEqual({
      validatorVersion: I18NEXT_ARRAY_FALLBACK_PRECEDENCE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });
  });

  it('sorts diagnostics deterministically by call site id', () => {
    const makeRev = (outcome: 'present' | 'missing') => ({
      callSites: [
        site({ id: 'z-site', keys: ['a', 'b'] }),
        site({ id: 'a-site', keys: ['a', 'b'] }),
      ],
      catalogs: [
        catalog({
          entries: [
            { key: 'a', outcome },
            { key: 'b', outcome: 'present' },
          ],
        }),
      ],
    });

    const result = checkI18nextArrayFallbackPrecedence({
      base: makeRev('missing'),
      head: makeRev('present'),
    });

    expect(result.diagnostics.map((d) => d.callSiteId)).toEqual(['a-site', 'z-site']);
  });

  it('rejects malformed inputs, duplicates, and resource limit violations', () => {
    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: { callSites: [site({ keys: [] })], catalogs: [] },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('invalid input');

    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: {
          callSites: [site({ id: 'dup', keys: ['a'] }), site({ id: 'dup', keys: ['a'] })],
          catalogs: [],
        },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('duplicate call site');

    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: {
          callSites: [],
          catalogs: [catalog({ entries: [] }), catalog({ entries: [] })],
        },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('duplicate catalog');

    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: {
          callSites: [],
          catalogs: [
            catalog({
              entries: [
                { key: 'a', outcome: 'present' },
                { key: 'a', outcome: 'empty' },
              ],
            }),
          ],
        },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('duplicate catalog key');

    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: {
          callSites: [
            site({
              keys: Array.from(
                { length: I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxKeysPerCallSite + 1 },
                (_, i) => `k${i}`,
              ),
            }),
          ],
          catalogs: [],
        },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('resource limit');

    const sparse: string[] = [];
    sparse.length = 1;
    expect(() =>
      checkI18nextArrayFallbackPrecedence({
        base: { callSites: [site({ keys: sparse })], catalogs: [] },
        head: { callSites: [], catalogs: [] },
      }),
    ).toThrow('invalid input');
  });
});

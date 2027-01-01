import { describe, expect, it } from 'vitest';
import {
  compareI18nextContextFallbackLanguage,
  I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
} from '../src/i18next-context-fallback-language.js';

const candidate = (
  locale: string,
  context: string | undefined,
  before: 'available' | 'missing' | 'unresolved',
  after: 'available' | 'missing' | 'unresolved',
  namespace = 'common',
  key = 'greeting',
) => ({ locale, namespace, key, ...(context === undefined ? {} : { context }), before, after });

describe('i18next context fallback language selection', () => {
  it('attributes a new fallback-language selection to a missing contextual variant and reports a bypassed generic', () => {
    const result = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr-CA',
      candidates: [
        candidate('fr-CA', 'formal', 'available', 'missing'),
        candidate('fr', 'formal', 'available', 'available'),
        candidate('fr-CA', undefined, 'available', 'available'),
      ],
    });
    expect(result).toMatchObject({
      validatorVersion: I18NEXT_CONTEXT_FALLBACK_LANGUAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'changed',
      classification: 'fallback-language-selected',
      before: { locale: 'fr-CA', namespace: 'common', key: 'greeting', context: 'formal' },
      after: { locale: 'fr', namespace: 'common', key: 'greeting', context: 'formal' },
      cause: { locale: 'fr-CA', namespace: 'common', key: 'greeting', context: 'formal' },
      sameLanguageGenericBypassed: true,
    });
  });

  it('uses candidate order and does not claim a bypass when the generic candidate is absent', () => {
    const result = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', undefined, 'missing', 'missing'),
        candidate('fr', 'formal', 'missing', 'missing'),
        candidate('en', 'formal', 'available', 'available'),
      ],
    });
    expect(result.after).toMatchObject({ locale: 'en', context: 'formal' });
    expect(result.sameLanguageGenericBypassed).toBe(false);
  });

  it('recognizes namespace fallback in supplied order and preserves an available specific candidate', () => {
    const namespaceFallback = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', 'formal', 'missing', 'missing', 'common'),
        candidate('fr', 'formal', 'available', 'available', 'shared'),
        candidate('en', 'formal', 'available', 'available', 'common'),
      ],
    });
    expect(namespaceFallback.after).toMatchObject({ locale: 'fr', namespace: 'shared' });
    expect(namespaceFallback.classification).toBe('unchanged');

    const stillAvailable = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', 'formal', 'available', 'available'),
        candidate('fr', undefined, 'available', 'available'),
        candidate('en', 'formal', 'available', 'available'),
      ],
    });
    expect(stillAvailable.classification).toBe('unchanged');
    expect(stillAvailable.after).toMatchObject({ locale: 'fr', context: 'formal' });
  });

  it('deduplicates exact candidates, ignores later duplicates, and leaves dynamic keys unresolved', () => {
    const duplicate = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', 'formal', 'available', 'missing'),
        candidate('fr', 'formal', 'missing', 'available'),
        candidate('en', 'formal', 'available', 'available'),
        candidate('fr', undefined, 'available', 'available'),
      ],
    });
    expect(duplicate.after).toMatchObject({ locale: 'en', context: 'formal' });
    expect(duplicate.sameLanguageGenericBypassed).toBe(true);

    const unresolved = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', 'formal', 'unresolved', 'unresolved', 'common', '$dynamic'),
        candidate('en', 'formal', 'available', 'available'),
      ],
    });
    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.after).toBeNull();
  });

  it('validates bounded inputs and never returns translation values', () => {
    const result = compareI18nextContextFallbackLanguage({
      requestedLocale: 'fr',
      candidates: [
        candidate('fr', 'formal', 'available', 'missing'),
        candidate('en', 'formal', 'available', 'available'),
      ],
    });
    expect(JSON.stringify(result)).not.toContain('translation secret');
    expect(() =>
      compareI18nextContextFallbackLanguage({
        requestedLocale: 'fr',
        candidates: Array.from({ length: 20_001 }, () =>
          candidate('fr', 'formal', 'missing', 'missing'),
        ),
      }),
    ).toThrow('resource limit');
  });
});

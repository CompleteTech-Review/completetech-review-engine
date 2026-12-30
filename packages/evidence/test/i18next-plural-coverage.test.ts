import { describe, expect, it } from 'vitest';
import {
  checkI18nextPluralCoverage,
  I18NEXT_PLURAL_COVERAGE_LIMITS,
  I18NEXT_PLURAL_COVERAGE_VERSION,
} from '../src/i18next-plural-coverage.js';
import type { CldrPluralData } from '../src/icu-plural-selectors.js';

const CLDR_DATA: CldrPluralData = {
  version: '46.0.0',
  locales: {
    'en-US': {
      cardinal: ['one', 'other'],
      ordinal: ['one', 'two', 'few', 'other'],
    },
    'ja-JP': {
      cardinal: ['other'],
      ordinal: ['other'],
    },
    'ru-RU': {
      cardinal: ['other', 'many', 'few', 'one'],
      ordinal: ['other'],
    },
    ar: {
      cardinal: ['zero', 'one', 'two', 'few', 'many', 'other'],
      ordinal: ['other'],
    },
    'fr-FR': {
      cardinal: ['one', 'many', 'other'],
      ordinal: ['one', 'other'],
    },
  },
};

describe('i18next plural resource coverage', () => {
  it('checks a multi-category locale and reports missing required variants in complete resources', () => {
    const complete = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: '1 товар',
        items_few: '{{count}} товара',
        items_many: '{{count}} товаров',
        items_other: '{{count}} товара',
      },
    });

    expect(complete).toEqual({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      validatorVersion: I18NEXT_PLURAL_COVERAGE_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });

    const missing = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: '1 товар',
        items_other: '{{count}} товара',
      },
    });

    expect(missing.status).toBe('checked');
    expect(missing.evidenceLevel).toBe('static_tool');
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['items'],
        variantKey: 'items_few',
        category: 'few',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['items'],
        variantKey: 'items_many',
        category: 'many',
      },
    ]);
  });

  it('supports a single-category locale requiring only _other', () => {
    const ok = checkI18nextPluralCoverage({
      file: 'locales/ja-JP/common.json',
      targetLocale: 'ja-JP',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['message']],
      resource: {
        message_other: '{{count}}件のメッセージ',
      },
    });

    expect(ok).toEqual({
      file: 'locales/ja-JP/common.json',
      targetLocale: 'ja-JP',
      validatorVersion: I18NEXT_PLURAL_COVERAGE_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });

    const missing = checkI18nextPluralCoverage({
      file: 'locales/ja-JP/common.json',
      targetLocale: 'ja-JP',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['message']],
      resource: {
        message_one: 'should not satisfy other',
      },
    });

    expect(missing.status).toBe('checked');
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-plural-variant',
        file: 'locales/ja-JP/common.json',
        basePath: ['message'],
        variantKey: 'message_other',
        category: 'other',
      },
    ]);
  });

  it('allows the optional _zero override where zero is not required and requires it where CLDR includes zero', () => {
    const enWithZero = checkI18nextPluralCoverage({
      file: 'locales/en-US/cart.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_zero: 'No items',
        items_one: '1 item',
        items_other: '{{count}} items',
      },
    });

    expect(enWithZero.status).toBe('checked');
    expect(enWithZero.diagnostics).toEqual([]);

    const enWithoutZero = checkI18nextPluralCoverage({
      file: 'locales/en-US/cart.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: '1 item',
        items_other: '{{count}} items',
      },
    });

    expect(enWithoutZero.status).toBe('checked');
    expect(enWithoutZero.diagnostics).toEqual([]);

    const arMissingZero = checkI18nextPluralCoverage({
      file: 'locales/ar/cart.json',
      targetLocale: 'ar',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: 'عنصر واحد',
        items_two: 'عنصران',
        items_few: '{{count}} عناصر',
        items_many: '{{count}} عنصرًا',
        items_other: '{{count}} عنصر',
      },
    });

    expect(arMissingZero.status).toBe('checked');
    expect(arMissingZero.diagnostics).toEqual([
      {
        code: 'missing-plural-variant',
        file: 'locales/ar/cart.json',
        basePath: ['items'],
        variantKey: 'items_zero',
        category: 'zero',
      },
    ]);
  });

  it('never guesses ordinary underscore keys to be plural families', () => {
    const result = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [],
      resource: {
        user_name: 'Имя пользователя',
        error_code_one: 'Ошибка 1',
        nav: {
          item_other: 'Другой элемент',
        },
      },
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('supports nested base key paths and keeps literal periods distinct from nesting', () => {
    const result = checkI18nextPluralCoverage({
      file: 'locales/en-US/app.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['checkout', 'cart', 'items'], ['cart.items'], ['missing', 'parent']],
      resource: {
        checkout: {
          cart: {
            items_one: '1 item',
            items_other: '{{count}} items',
          },
        },
        'cart.items_one': '1 literal item',
      },
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-plural-variant',
        file: 'locales/en-US/app.json',
        basePath: ['cart.items'],
        variantKey: 'cart.items_other',
        category: 'other',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_one',
        category: 'one',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_other',
        category: 'other',
      },
    ]);
  });

  it('distinguishes unavailable locale data without falling back to base language tags', () => {
    const omitted = checkI18nextPluralCoverage({
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      pluralFamilies: [['items']],
      resource: {},
    });

    expect(omitted).toEqual({
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      validatorVersion: I18NEXT_PLURAL_COVERAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'missing-locale-data',
          file: 'locales/en-US/common.json',
          reason: 'cldr-data-missing',
        },
      ],
    });

    const missingLocale = checkI18nextPluralCoverage({
      file: 'locales/fr-CA/common.json',
      targetLocale: 'fr-CA',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {},
    });

    expect(missingLocale.status).toBe('inconclusive');
    expect(missingLocale.cldrVersion).toBe('46.0.0');
    expect(missingLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        file: 'locales/fr-CA/common.json',
        reason: 'target-locale-missing-in-cldr-data',
      },
    ]);

    const protoLocale = checkI18nextPluralCoverage({
      file: 'locales/toString/common.json',
      targetLocale: 'toString',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [],
      resource: {},
    });

    expect(protoLocale.status).toBe('inconclusive');
    expect(protoLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        file: 'locales/toString/common.json',
        reason: 'target-locale-missing-in-cldr-data',
      },
    ]);
  });

  it('distinguishes partial inventories from complete resources', () => {
    const partial = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: false,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: '1 товар',
      },
    });

    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics).toEqual([
      {
        code: 'unknown-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['items'],
        variantKey: 'items_few',
        category: 'few',
      },
      {
        code: 'unknown-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['items'],
        variantKey: 'items_many',
        category: 'many',
      },
      {
        code: 'unknown-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['items'],
        variantKey: 'items_other',
        category: 'other',
      },
    ]);
  });

  it('reports non-string variants and non-object parents as unsupported-syntax', () => {
    const result = checkI18nextPluralCoverage({
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items'], ['bad', 'child']],
      resource: {
        items_zero: { nested: 'not a string' },
        items_one: { nested: 'not a string' },
        items_other: '{{count}} items',
        bad: 'leaf string instead of object',
      },
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/common.json',
        basePath: ['bad', 'child'],
        reason: 'parent-not-object',
      },
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/common.json',
        basePath: ['items'],
        variantKey: 'items_zero',
        category: 'zero',
        reason: 'non-string-plural-variant',
      },
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/common.json',
        basePath: ['items'],
        variantKey: 'items_one',
        category: 'one',
        reason: 'non-string-plural-variant',
      },
    ]);
  });

  it('deduplicates repeated family declarations and orders diagnostics deterministically', () => {
    const first = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['z'], ['a', 'items'], ['z'], ['a', 'items']],
      resource: {},
    });

    const second = checkI18nextPluralCoverage({
      file: 'locales/ru-RU/common.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['a', 'items'], ['z']],
      resource: {},
    });

    expect(first).toEqual(second);
    expect(first.diagnostics).toEqual([
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['a', 'items'],
        variantKey: 'items_one',
        category: 'one',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['a', 'items'],
        variantKey: 'items_few',
        category: 'few',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['a', 'items'],
        variantKey: 'items_many',
        category: 'many',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['a', 'items'],
        variantKey: 'items_other',
        category: 'other',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['z'],
        variantKey: 'z_one',
        category: 'one',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['z'],
        variantKey: 'z_few',
        category: 'few',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['z'],
        variantKey: 'z_many',
        category: 'many',
      },
      {
        code: 'missing-plural-variant',
        file: 'locales/ru-RU/common.json',
        basePath: ['z'],
        variantKey: 'z_other',
        category: 'other',
      },
    ]);
  });

  it('never leaks translated content in diagnostics', () => {
    const secret = 'TOP_SECRET_TRANSLATION_TEXT';
    const result = checkI18nextPluralCoverage({
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: secret,
        items_zero: { nested: secret },
      },
    });

    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('does not mutate caller input and rejects malformed input or limit violations', () => {
    const input = {
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralFamilies: [['items']],
      resource: {
        items_one: '1 item',
        items_other: '{{count}} items',
      },
    };
    const snapshot = structuredClone(input);
    checkI18nextPluralCoverage(input);
    expect(input).toEqual(snapshot);

    expect(() => checkI18nextPluralCoverage({ ...input, file: '   ' })).toThrow('invalid input');
    expect(() => checkI18nextPluralCoverage({ ...input, targetLocale: '' })).toThrow(
      'invalid input',
    );
    expect(() => checkI18nextPluralCoverage({ ...input, pluralFamilies: [[]] })).toThrow(
      'invalid path',
    );
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: { 'en-US': { cardinal: ['one'], ordinal: ['other'] } },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: { 'en-US': { cardinal: ['bogus' as 'other'], ordinal: ['other'] } },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        resource: ['not', 'an', 'object'],
      }),
    ).toThrow('invalid resource tree');

    const shared = { a: '1' };
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        resource: { first: shared, second: shared },
      }),
    ).toThrow('invalid resource tree');

    const withGetter = Object.defineProperty({}, 'items_one', {
      enumerable: true,
      get() {
        return '1 item';
      },
    });
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        resource: withGetter,
      }),
    ).toThrow('invalid resource tree');

    const tooManyFamilies = Array.from(
      { length: I18NEXT_PLURAL_COVERAGE_LIMITS.maxFamilies + 1 },
      (_, i) => [`k${i}`],
    );
    expect(() =>
      checkI18nextPluralCoverage({
        ...input,
        pluralFamilies: tooManyFamilies,
      }),
    ).toThrow('resource limit');
  });
});

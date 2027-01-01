import { describe, expect, it } from 'vitest';
import {
  checkI18nextOrdinalCoverage,
  I18NEXT_ORDINAL_COVERAGE_LIMITS,
  I18NEXT_ORDINAL_COVERAGE_VERSION,
} from '../src/i18next-ordinal-coverage.js';
import type { CldrPluralData } from '../src/icu-plural-selectors.js';

const CLDR_DATA: CldrPluralData = {
  version: '46.0.0',
  locales: {
    'en-US': {
      cardinal: ['one', 'other'],
      ordinal: ['one', 'two', 'few', 'other'],
    },
    'ru-RU': {
      cardinal: ['one', 'few', 'many', 'other'],
      ordinal: ['other'],
    },
    'fr-FR': {
      cardinal: ['one', 'many', 'other'],
      ordinal: ['one', 'other'],
    },
    'cy-GB': {
      cardinal: ['zero', 'one', 'two', 'few', 'many', 'other'],
      ordinal: ['zero', 'one', 'two', 'few', 'many', 'other'],
    },
  },
};

describe('i18next ordinal resource coverage', () => {
  it('checks locales whose ordinal set is broader than their cardinal set (en-US)', () => {
    const complete = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '{{count}}st',
        place_ordinal_two: '{{count}}nd',
        place_ordinal_few: '{{count}}rd',
        place_ordinal_other: '{{count}}th',
      },
    });

    expect(complete).toEqual({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [],
    });

    const missing = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '{{count}}st',
        place_ordinal_two: '{{count}}nd',
        place_ordinal_other: '{{count}}th',
      },
    });

    expect(missing.status).toBe('checked');
    expect(missing.evidenceLevel).toBe('static_tool');
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_few',
        category: 'few',
      },
    ]);
  });

  it('uses ordinal categories rather than cardinal categories when cardinal set is broader (ru-RU)', () => {
    const ok = checkI18nextOrdinalCoverage({
      file: 'locales/ru-RU/ranking.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_other: '{{count}}-й',
      },
    });

    expect(ok.status).toBe('checked');
    expect(ok.diagnostics).toEqual([]);

    const missingOther = checkI18nextOrdinalCoverage({
      file: 'locales/ru-RU/ranking.json',
      targetLocale: 'ru-RU',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '1-й',
        place_ordinal_few: '{{count}}-й',
        place_ordinal_many: '{{count}}-й',
      },
    });

    expect(missingOther.status).toBe('checked');
    expect(missingOther.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/ru-RU/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_other',
        category: 'other',
      },
    ]);
  });

  it('enforces _ordinal_zero only when required and allows it as an optional override otherwise', () => {
    const enWithOptionalZero = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_zero: 'zeroth',
        place_ordinal_one: '{{count}}st',
        place_ordinal_two: '{{count}}nd',
        place_ordinal_few: '{{count}}rd',
        place_ordinal_other: '{{count}}th',
      },
    });

    expect(enWithOptionalZero.status).toBe('checked');
    expect(enWithOptionalZero.diagnostics).toEqual([]);

    const cyMissingZero = checkI18nextOrdinalCoverage({
      file: 'locales/cy-GB/ranking.json',
      targetLocale: 'cy-GB',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '{{count}}af',
        place_ordinal_two: '{{count}}il',
        place_ordinal_few: '{{count}}ydd',
        place_ordinal_many: '{{count}}fed',
        place_ordinal_other: '{{count}}fed',
      },
    });

    expect(cyMissingZero.status).toBe('checked');
    expect(cyMissingZero.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/cy-GB/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_zero',
        category: 'zero',
      },
    ]);
  });

  it('accounts for supported cardinal fallback only when caller explicitly enables it', () => {
    const resourceWithCardinalKeys = {
      place_one: '{{count}} item',
      place_two: '{{count}} item',
      place_other: '{{count}} items',
      place_ordinal_two: '{{count}}nd',
      place_ordinal_few: '{{count}}rd',
    };

    const withoutFallback = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: resourceWithCardinalKeys,
    });

    expect(withoutFallback.status).toBe('checked');
    expect(withoutFallback.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_one',
        category: 'one',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_other',
        category: 'other',
      },
    ]);

    const withFallback = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      cardinalFallback: true,
      ordinalFamilies: [['place']],
      resource: resourceWithCardinalKeys,
    });

    expect(withFallback.status).toBe('checked');
    expect(withFallback.diagnostics).toEqual([]);

    // Cardinal fallback only applies to categories present in the locale's CLDR cardinal set.
    const unsupportedFallbackCategory = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      cardinalFallback: true,
      ordinalFamilies: [['place']],
      resource: {
        place_one: '{{count}} item',
        place_two: 'ordinary key not in en-US cardinal set',
        place_other: '{{count}} items',
        place_ordinal_few: '{{count}}rd',
      },
    });

    expect(unsupportedFallbackCategory.status).toBe('checked');
    expect(unsupportedFallbackCategory.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_two',
        category: 'two',
      },
    ]);
  });

  it('never guesses ordinary underscore-containing keys to be ordinal families', () => {
    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/common.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [],
      resource: {
        user_ordinal_one: 'ordinary key',
        rank_ordinal_label: 'Rank',
        nested: {
          step_ordinal_few: 'Not declared',
        },
      },
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('supports nested families and preserves exact path segments including literal periods', () => {
    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/app.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['race', 'finish', 'place'], ['race.place'], ['missing', 'parent']],
      resource: {
        race: {
          finish: {
            place_ordinal_one: '{{count}}st',
            place_ordinal_two: '{{count}}nd',
            place_ordinal_few: '{{count}}rd',
            place_ordinal_other: '{{count}}th',
          },
        },
        'race.place_ordinal_one': '{{count}}st literal',
      },
    });

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_ordinal_one',
        category: 'one',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_ordinal_two',
        category: 'two',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_ordinal_few',
        category: 'few',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['missing', 'parent'],
        variantKey: 'parent_ordinal_other',
        category: 'other',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['race.place'],
        variantKey: 'race.place_ordinal_two',
        category: 'two',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['race.place'],
        variantKey: 'race.place_ordinal_few',
        category: 'few',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/en-US/app.json',
        basePath: ['race.place'],
        variantKey: 'race.place_ordinal_other',
        category: 'other',
      },
    ]);
  });

  it('keeps missing locale data inconclusive without falling back to base tags or prototype keys', () => {
    const omitted = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      ordinalFamilies: [['place']],
      resource: {},
    });

    expect(omitted).toEqual({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'missing-locale-data',
          file: 'locales/en-US/ranking.json',
          reason: 'cldr-data-missing',
        },
      ],
    });

    const missingLocale = checkI18nextOrdinalCoverage({
      file: 'locales/fr-CA/ranking.json',
      targetLocale: 'fr-CA',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {},
    });

    expect(missingLocale.status).toBe('inconclusive');
    expect(missingLocale.cldrVersion).toBe('46.0.0');
    expect(missingLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        file: 'locales/fr-CA/ranking.json',
        reason: 'target-locale-missing-in-cldr-data',
      },
    ]);

    const protoLocale = checkI18nextOrdinalCoverage({
      file: 'locales/toString/ranking.json',
      targetLocale: 'toString',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [],
      resource: {},
    });

    expect(protoLocale.status).toBe('inconclusive');
    expect(protoLocale.diagnostics).toEqual([
      {
        code: 'missing-locale-data',
        file: 'locales/toString/ranking.json',
        reason: 'target-locale-missing-in-cldr-data',
      },
    ]);
  });

  it('keeps unsupported separator modes inconclusive', () => {
    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      pluralSeparator: '-',
      ordinalFamilies: [['place']],
      resource: {
        'place-ordinal-one': '{{count}}st',
      },
    });

    expect(result).toEqual({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'unsupported-syntax',
          file: 'locales/en-US/ranking.json',
          reason: 'unsupported-plural-separator',
        },
      ],
    });
  });

  it('keeps partial trees inconclusive with unknown-ordinal-variant', () => {
    const partial = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: false,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '{{count}}st',
      },
    });

    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics).toEqual([
      {
        code: 'unknown-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_two',
        category: 'two',
      },
      {
        code: 'unknown-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_few',
        category: 'few',
      },
      {
        code: 'unknown-ordinal-variant',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_other',
        category: 'other',
      },
    ]);
  });

  it('reports conflicting category data for case-variant locale entries as inconclusive', () => {
    const conflictingCldr: CldrPluralData = {
      version: '46.0.0',
      locales: {
        'en-US': {
          cardinal: ['one', 'other'],
          ordinal: ['one', 'two', 'few', 'other'],
        },
        'en-us': {
          cardinal: ['one', 'other'],
          ordinal: ['other'],
        },
      },
    };

    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: conflictingCldr,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_other: '{{count}}th',
      },
    });

    expect(result).toEqual({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      validatorVersion: I18NEXT_ORDINAL_COVERAGE_VERSION,
      cldrVersion: '46.0.0',
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'conflicting-category-data',
          file: 'locales/en-US/ranking.json',
          reason: 'conflicting-locale-categories',
        },
      ],
    });
  });

  it('reports non-string variants and non-object parents as unsupported-syntax', () => {
    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      cardinalFallback: true,
      ordinalFamilies: [['place'], ['bad', 'child']],
      resource: {
        place_ordinal_zero: { nested: 'not a string' },
        place_ordinal_one: { nested: 'not a string' },
        place_ordinal_two: '{{count}}nd',
        place_ordinal_few: '{{count}}rd',
        place_other: { nested: 'fallback not a string' },
        bad: 'leaf string instead of object',
      },
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/ranking.json',
        basePath: ['bad', 'child'],
        reason: 'parent-not-object',
      },
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_zero',
        category: 'zero',
        reason: 'non-string-ordinal-variant',
      },
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_ordinal_one',
        category: 'one',
        reason: 'non-string-ordinal-variant',
      },
      {
        code: 'unsupported-syntax',
        file: 'locales/en-US/ranking.json',
        basePath: ['place'],
        variantKey: 'place_other',
        category: 'other',
        reason: 'non-string-cardinal-fallback-variant',
      },
    ]);
  });

  it('never leaks message text in static_tool diagnostics', () => {
    const secret = 'TOP_SECRET_ORDINAL_MESSAGE_TEXT';
    const result = checkI18nextOrdinalCoverage({
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: secret,
        place_ordinal_two: { nested: secret },
      },
    });

    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('deduplicates repeated family declarations and orders diagnostics deterministically', () => {
    const first = checkI18nextOrdinalCoverage({
      file: 'locales/fr-FR/ranking.json',
      targetLocale: 'fr-FR',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['z'], ['a', 'place'], ['z'], ['a', 'place']],
      resource: {},
    });

    const second = checkI18nextOrdinalCoverage({
      file: 'locales/fr-FR/ranking.json',
      targetLocale: 'fr-FR',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['a', 'place'], ['z']],
      resource: {},
    });

    expect(first).toEqual(second);
    expect(first.diagnostics).toEqual([
      {
        code: 'missing-ordinal-variant',
        file: 'locales/fr-FR/ranking.json',
        basePath: ['a', 'place'],
        variantKey: 'place_ordinal_one',
        category: 'one',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/fr-FR/ranking.json',
        basePath: ['a', 'place'],
        variantKey: 'place_ordinal_other',
        category: 'other',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/fr-FR/ranking.json',
        basePath: ['z'],
        variantKey: 'z_ordinal_one',
        category: 'one',
      },
      {
        code: 'missing-ordinal-variant',
        file: 'locales/fr-FR/ranking.json',
        basePath: ['z'],
        variantKey: 'z_ordinal_other',
        category: 'other',
      },
    ]);
  });

  it('does not mutate caller input and enforces traversal and input limits', () => {
    const input = {
      file: 'locales/en-US/ranking.json',
      targetLocale: 'en-US',
      resourceComplete: true,
      cldrData: CLDR_DATA,
      ordinalFamilies: [['place']],
      resource: {
        place_ordinal_one: '{{count}}st',
        place_ordinal_two: '{{count}}nd',
        place_ordinal_few: '{{count}}rd',
        place_ordinal_other: '{{count}}th',
      },
    };
    const snapshot = structuredClone(input);
    checkI18nextOrdinalCoverage(input);
    expect(input).toEqual(snapshot);

    expect(() => checkI18nextOrdinalCoverage({ ...input, file: '   ' })).toThrow('invalid input');
    expect(() => checkI18nextOrdinalCoverage({ ...input, targetLocale: '' })).toThrow(
      'invalid input',
    );
    expect(() => checkI18nextOrdinalCoverage({ ...input, ordinalFamilies: [[]] })).toThrow(
      'invalid path',
    );
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: { 'en-US': { cardinal: ['one', 'other'], ordinal: ['one'] } },
        },
      }),
    ).toThrow('invalid input');
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        cldrData: {
          version: '46.0.0',
          locales: { 'en-US': { cardinal: ['one', 'other'], ordinal: ['bogus' as 'other'] } },
        },
      }),
    ).toThrow('invalid input');

    // Deep nesting exceeding maxTreeDepth
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < I18NEXT_ORDINAL_COVERAGE_LIMITS.maxTreeDepth + 1; i++) {
      deep = { next: deep };
    }
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        resource: deep,
      }),
    ).toThrow('resource limit');

    // Excessive family count
    const tooManyFamilies = Array.from(
      { length: I18NEXT_ORDINAL_COVERAGE_LIMITS.maxFamilies + 1 },
      (_, i) => [`k${i}`],
    );
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        ordinalFamilies: tooManyFamilies,
      }),
    ).toThrow('resource limit');

    // Shared object references (DAG / cycle guard)
    const shared = { a: '1' };
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        resource: { first: shared, second: shared },
      }),
    ).toThrow('invalid resource tree');

    // Accessor property guard
    const withGetter = Object.defineProperty({}, 'place_ordinal_one', {
      enumerable: true,
      get() {
        return '{{count}}st';
      },
    });
    expect(() =>
      checkI18nextOrdinalCoverage({
        ...input,
        resource: withGetter,
      }),
    ).toThrow('invalid resource tree');
  });
});

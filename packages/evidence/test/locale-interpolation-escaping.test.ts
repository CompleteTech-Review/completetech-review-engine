import { describe, expect, it } from 'vitest';
import {
  compareLocaleInterpolationEscaping,
  type InterpolationObservation,
  type LocaleInterpolationEscapingInput,
} from '../src/locale-interpolation-escaping.js';

const loc = (file: string, line: number, column = 1) => ({ file, line, column });
const entry = (
  namespace: string,
  key: string,
  locale: string,
  occurrences: NonNullable<InterpolationObservation['occurrences']> = [],
  line = 1,
): InterpolationObservation => ({
  namespace,
  key,
  locale,
  status: 'parsed',
  location: loc(`${locale}/${namespace}.json`, line),
  occurrences,
});
const use = (variable: string, escaping: 'escaped' | 'unescaped', line: number) => ({
  variable,
  escaping,
  location: loc('resource.json', line, 4),
});
const base = (): LocaleInterpolationEscapingInput => ({
  sourceLocale: 'en',
  targetLocale: 'fr',
  source: [
    entry('common', 'greeting', 'en', [use('name', 'escaped', 2), use('count', 'unescaped', 3)]),
  ],
  target: [
    entry('common', 'greeting', 'fr', [use('count', 'unescaped', 9), use('name', 'escaped', 8)]),
  ],
  sourceComplete: true,
  targetComplete: true,
  sourceEscapeValue: true,
  targetEscapeValue: true,
});

describe('locale interpolation escaping observations', () => {
  it('treats reordered occurrences as the same multiset and binds locale, namespace, and key', () => {
    const result = compareLocaleInterpolationEscaping(base());
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports changed escaping for a repeated variable and preserves both occurrence locations', () => {
    const input = {
      ...base(),
      source: [
        entry('common', 'greeting', 'en', [use('name', 'escaped', 2), use('name', 'unescaped', 3)]),
      ],
      target: [
        entry('common', 'greeting', 'fr', [use('name', 'escaped', 8), use('name', 'escaped', 9)]),
      ],
    };
    expect(compareLocaleInterpolationEscaping(input).diagnostics).toContainEqual({
      code: 'changed-escaping',
      namespace: 'common',
      key: 'greeting',
      sourceLocale: 'en',
      targetLocale: 'fr',
      variable: 'name',
      sourceLocation: loc('resource.json', 3, 4),
      targetLocation: loc('resource.json', 9, 4),
      sourceEscaping: 'unescaped',
      targetEscaping: 'escaped',
    });
  });

  it('reports a missing occurrence separately from changed escaping', () => {
    const input = {
      ...base(),
      target: [entry('common', 'greeting', 'fr', [use('name', 'unescaped', 8)])],
    };
    expect(compareLocaleInterpolationEscaping(input).diagnostics).toEqual([
      {
        code: 'missing-variable',
        namespace: 'common',
        key: 'greeting',
        sourceLocale: 'en',
        targetLocale: 'fr',
        variable: 'count',
        sourceLocation: loc('resource.json', 3, 4),
        targetLocation: loc('fr/common.json', 1),
        sourceEscaping: 'unescaped',
      },
      {
        code: 'changed-escaping',
        namespace: 'common',
        key: 'greeting',
        sourceLocale: 'en',
        targetLocale: 'fr',
        variable: 'name',
        sourceLocation: loc('resource.json', 2, 4),
        targetLocation: loc('resource.json', 8, 4),
        sourceEscaping: 'escaped',
        targetEscaping: 'unescaped',
      },
    ]);
  });

  it('keeps identical keys in separate namespaces independent', () => {
    const input = {
      ...base(),
      source: [
        entry('common', 'title', 'en', [use('name', 'escaped', 2)]),
        entry('admin', 'title', 'en', [use('id', 'unescaped', 3)]),
      ],
      target: [
        entry('common', 'title', 'fr', [use('name', 'escaped', 8)]),
        entry('admin', 'title', 'fr', []),
      ],
    };
    expect(compareLocaleInterpolationEscaping(input).diagnostics).toMatchObject([
      { code: 'missing-variable', namespace: 'admin', key: 'title', variable: 'id' },
    ]);
  });

  it('marks unknown global settings without inferring runtime rendering', () => {
    const input = { ...base(), targetEscapeValue: 'unknown' as const };
    expect(compareLocaleInterpolationEscaping(input).diagnostics).toEqual([
      {
        code: 'global-setting-unknown',
        sourceLocale: 'en',
        targetLocale: 'fr',
        reason: 'source=true; target=unknown',
      },
    ]);
  });

  it('does not guess when caller parsing is incomplete or unsupported', () => {
    const input = {
      ...base(),
      target: [
        {
          namespace: 'common',
          key: 'greeting',
          locale: 'fr',
          status: 'unavailable' as const,
          location: loc('fr/common.json', 7),
          reason: 'partial parser input',
        },
      ],
    };
    expect(compareLocaleInterpolationEscaping(input).diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        namespace: 'common',
        key: 'greeting',
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceLocation: loc('en/common.json', 1),
        targetLocation: loc('fr/common.json', 7),
        reason: 'partial parser input',
      },
    ]);
  });

  it('distinguishes absent keys from keys unknown in an incomplete inventory', () => {
    const input = { ...base(), target: [], targetComplete: false };
    expect(compareLocaleInterpolationEscaping(input).diagnostics[0]).toMatchObject({
      code: 'unknown-key',
      namespace: 'common',
      key: 'greeting',
    });
  });
});

import { describe, expect, it } from 'vitest';
import {
  compareI18nextInterpolationCounts,
  I18NEXT_INTERPOLATION_COUNTS_VERSION,
} from '../src/i18next-interpolation-counts.js';

const base = () => ({
  file: 'locales/fr.json',
  source: [
    { namespace: 'common', message: 'welcome', branch: 'root', text: '{{name}} {{name}} {{date}}' },
  ],
  target: [{ namespace: 'common', message: 'welcome', branch: 'root', text: '{{date}} {{name}}' }],
  sourceComplete: true,
  targetComplete: true,
});

describe('i18next interpolation occurrence counts', () => {
  it('reports a repeated use lost after reordering, with variable and locations only', () => {
    const result = compareI18nextInterpolationCounts(base());
    expect(result).toMatchObject({
      file: 'locales/fr.json',
      validatorVersion: I18NEXT_INTERPOLATION_COUNTS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'count-changed',
          namespace: 'common',
          message: 'welcome',
          branch: 'root',
          variable: 'name',
          sourceCount: 2,
          targetCount: 1,
        },
      ],
    });
    expect(result.diagnostics[0]).toHaveProperty('sourceLocations');
    expect(result.diagnostics[0]).toHaveProperty('targetLocations');
    expect(JSON.stringify(result)).not.toContain('{{name}}');
  });

  it('compares identities rather than equal aggregate totals and keeps namespace isolation', () => {
    const result = compareI18nextInterpolationCounts({
      ...base(),
      source: [
        { namespace: 'common', message: 'welcome', branch: 'root', text: '{{first}} {{second}}' },
        { namespace: 'other', message: 'welcome', branch: 'root', text: '{{same}} {{same}}' },
      ],
      target: [
        { namespace: 'common', message: 'welcome', branch: 'root', text: '{{first}} {{first}}' },
        { namespace: 'other', message: 'welcome', branch: 'root', text: '{{same}}' },
      ],
    });
    expect(result.diagnostics.map(({ namespace, variable }) => [namespace, variable])).toEqual([
      ['common', 'first'],
      ['common', 'second'],
      ['other', 'same'],
    ]);
  });

  it('pairs only explicitly equal branch identities and reports unmatched branches', () => {
    const result = compareI18nextInterpolationCounts({
      ...base(),
      source: [
        { namespace: 'common', message: 'items', branch: 'plural:one', text: '{{count}} {{item}}' },
      ],
      target: [
        { namespace: 'common', message: 'items', branch: 'plural:other', text: '{{count}}' },
      ],
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'unpaired-branch',
      'unpaired-branch',
    ]);
    expect(result.diagnostics.map((item) => item.branch)).toEqual(['plural:one', 'plural:other']);
  });

  it('distinguishes a complete empty occurrence list from unresolved dynamic syntax', () => {
    const empty = compareI18nextInterpolationCounts({
      ...base(),
      source: [{ namespace: 'common', message: 'title', branch: 'root', text: 'Bonjour' }],
      target: [{ namespace: 'common', message: 'title', branch: 'root', text: 'Salut' }],
    });
    expect(empty.diagnostics).toEqual([]);
    const dynamic = compareI18nextInterpolationCounts({
      ...base(),
      source: [
        { namespace: 'common', message: 'title', branch: 'root', text: 'Hello {{user.name}}' },
      ],
      target: [
        {
          namespace: 'common',
          message: 'title',
          branch: 'root',
          text: 'Salut {{user.name || fallback}}',
        },
      ],
    });
    expect(dynamic).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unresolved-occurrences' }],
    });
  });

  it('treats i18next nesting as unresolved on either side of a paired message', () => {
    const nestedTarget = compareI18nextInterpolationCounts({
      ...base(),
      source: [
        { namespace: 'common', message: 'greeting', branch: 'root', text: 'Hello {{name}}' },
      ],
      target: [
        { namespace: 'common', message: 'greeting', branch: 'root', text: 'Salut $t(greet_user)' },
      ],
    });
    expect(nestedTarget).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unresolved-occurrences', message: 'greeting' }],
    });

    const nestedBothSides = compareI18nextInterpolationCounts({
      ...base(),
      source: [{ namespace: 'common', message: 'label', branch: 'root', text: '$t(a)' }],
      target: [{ namespace: 'common', message: 'label', branch: 'root', text: '$t(b)' }],
    });
    expect(nestedBothSides).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unresolved-occurrences', message: 'label' }],
    });
  });

  it('marks missing records inconclusive when either inventory is incomplete', () => {
    const result = compareI18nextInterpolationCounts({
      ...base(),
      target: [],
      targetComplete: false,
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toMatchObject([{ code: 'unpaired-branch', side: 'source' }]);
  });

  it('enforces size limits and rejects malformed inventory records', () => {
    expect(() =>
      compareI18nextInterpolationCounts({
        ...base(),
        source: Array.from({ length: 5001 }, (_, i) => ({
          namespace: 'n',
          message: String(i),
          branch: 'root',
          text: '',
        })),
      }),
    ).toThrow('resource limit');
    expect(() =>
      compareI18nextInterpolationCounts({
        ...base(),
        source: [{ namespace: 'common', message: 'x', branch: '', text: '' }],
      }),
    ).toThrow('invalid input');
  });
});

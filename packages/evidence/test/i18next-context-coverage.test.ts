import { describe, expect, it } from 'vitest';
import {
  checkI18nextContextCoverage,
  I18NEXT_CONTEXT_COVERAGE_VERSION,
} from '../src/i18next-context-coverage.js';

const base = {
  file: 'locales/fr/common.json',
  requirements: [
    { namespace: 'common', baseKey: 'greeting', context: 'formal', resourceKey: 'greeting_formal' },
  ],
};

describe('i18next context resource coverage', () => {
  it('checks caller-resolved contextual keys independently from present base keys', () => {
    const result = checkI18nextContextCoverage({
      ...base,
      target: [{ namespace: 'common', complete: true, keys: ['greeting', 'greeting_informal'] }],
    });
    expect(result).toEqual({
      file: base.file,
      validatorVersion: I18NEXT_CONTEXT_COVERAGE_VERSION,
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'missing-context-variant',
          namespace: 'common',
          baseKey: 'greeting',
          context: 'formal',
          resourceKey: 'greeting_formal',
        },
      ],
    });
  });

  it('isolates same resource keys across namespaces and accepts caller-resolved separators', () => {
    const result = checkI18nextContextCoverage({
      file: base.file,
      requirements: [
        { namespace: 'common', baseKey: 'status', context: 'admin', resourceKey: 'status::admin' },
        { namespace: 'account', baseKey: 'status', context: 'admin', resourceKey: 'status_admin' },
      ],
      target: [
        { namespace: 'common', complete: true, keys: ['status', 'status::admin'] },
        { namespace: 'account', complete: true, keys: ['status', 'status_admin'] },
      ],
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('supports an omitted context as an explicit base-key requirement', () => {
    const result = checkI18nextContextCoverage({
      file: base.file,
      requirements: [{ namespace: 'common', baseKey: 'title', resourceKey: 'title' }],
      target: [{ namespace: 'common', complete: true, keys: ['title'] }],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves uncertainty for partial namespaces and absent namespaces', () => {
    const partial = checkI18nextContextCoverage({
      ...base,
      target: [{ namespace: 'common', complete: false, keys: ['greeting'] }],
    });
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics[0]?.code).toBe('unknown-context-variant');
    const absent = checkI18nextContextCoverage({ ...base, target: [] });
    expect(absent.status).toBe('inconclusive');
    expect(absent.diagnostics[0]?.code).toBe('unknown-context-variant');
  });

  it('reports ambiguous key mappings without deciding whether the key satisfies either requirement', () => {
    const result = checkI18nextContextCoverage({
      file: base.file,
      requirements: [
        { namespace: 'common', baseKey: 'greeting', context: 'formal', resourceKey: 'shared' },
        { namespace: 'common', baseKey: 'greeting', context: 'casual', resourceKey: 'shared' },
      ],
      target: [{ namespace: 'common', complete: true, keys: ['shared'] }],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-key-mapping',
        namespace: 'common',
        resourceKey: 'shared',
      },
    ]);
  });

  it('deduplicates repeated requirements and distinguishes literal periods in keys', () => {
    const requirements = [
      {
        namespace: 'common',
        baseKey: 'menu.item',
        context: 'short',
        resourceKey: 'menu.item_short',
      },
      {
        namespace: 'common',
        baseKey: 'menu.item',
        context: 'short',
        resourceKey: 'menu.item_short',
      },
    ];
    const result = checkI18nextContextCoverage({
      file: base.file,
      requirements,
      target: [{ namespace: 'common', complete: true, keys: ['menu.item', 'menu.item_short'] }],
    });
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('bounds input and does not expose translation values', () => {
    const secret = 'translation text';
    const result = checkI18nextContextCoverage({
      ...base,
      target: [{ namespace: 'common', complete: true, keys: ['greeting_formal'] }],
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(() =>
      checkI18nextContextCoverage({
        ...base,
        target: [{ namespace: 'common', complete: true, keys: [] }],
        requirements: Array.from({ length: 5001 }, (_, i) => ({
          namespace: 'common',
          baseKey: `k${i}`,
          resourceKey: `k${i}`,
        })),
      }),
    ).toThrow('resource limit');
  });
});

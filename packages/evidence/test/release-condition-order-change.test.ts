import { describe, expect, it } from 'vitest';
import { compareReleaseConditionOrderChange } from '../src/release-condition-order-change.js';

const snapshot = (
  conditions: Array<{ condition: string; targetPath: string }>,
  overrides = {},
) => ({
  inventoryComplete: true,
  conditions,
  packedFiles: [...new Set(conditions.map((entry) => entry.targetPath))],
  ...overrides,
});

const compare = (before: unknown, after: unknown, consumers: unknown) =>
  compareReleaseConditionOrderChange({
    packageName: '@ctr/example',
    subpath: '.',
    before,
    after,
    consumers,
  } as never);

describe('release condition order change', () => {
  it('reports a default to named branch switch when order changes', () => {
    const result = compare(
      snapshot([
        { condition: 'default', targetPath: './dist/fallback.js' },
        { condition: 'browser', targetPath: './dist/browser.js' },
      ]),
      snapshot([
        { condition: 'browser', targetPath: './dist/browser.js' },
        { condition: 'default', targetPath: './dist/fallback.js' },
      ]),
      [{ name: 'browser-client', conditions: ['browser'] }],
    );
    expect(result.status).toBe('complete');
    expect(result.switches).toEqual([
      {
        profile: 'browser-client',
        before: { condition: 'default', targetPath: 'dist/fallback.js' },
        after: { condition: 'browser', targetPath: 'dist/browser.js' },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps disjoint consumer profiles separate and reports only the profile that switches', () => {
    const result = compare(
      snapshot([
        { condition: 'node', targetPath: './dist/node.js' },
        { condition: 'browser', targetPath: './dist/web.js' },
        { condition: 'default', targetPath: './dist/fallback.js' },
      ]),
      snapshot([
        { condition: 'browser', targetPath: './dist/web.js' },
        { condition: 'node', targetPath: './dist/node.js' },
        { condition: 'default', targetPath: './dist/fallback.js' },
      ]),
      [
        { name: 'node', conditions: ['node'] },
        { name: 'web', conditions: ['browser'] },
        { name: 'none', conditions: [] },
      ],
    );
    expect(result.switches).toEqual([]);
  });

  it('does not report a switch when distinct keys resolve to the same packed file', () => {
    const result = compare(
      snapshot([
        { condition: 'import', targetPath: './dist/shared.js' },
        { condition: 'default', targetPath: './dist/shared.js' },
      ]),
      snapshot([
        { condition: 'default', targetPath: './dist/shared.js' },
        { condition: 'import', targetPath: './dist/shared.js' },
      ]),
      [{ name: 'esm', conditions: ['import'] }],
    );
    expect(result.status).toBe('complete');
    expect(result.switches).toEqual([]);
  });

  it('keeps unchanged order clean for default, named, and disjoint profiles', () => {
    const conditions = [
      { condition: 'import', targetPath: './dist/import.js' },
      { condition: 'default', targetPath: './dist/fallback.js' },
    ];
    const result = compare(snapshot(conditions), snapshot(conditions), [
      { name: 'importer', conditions: ['import'] },
      { name: 'other', conditions: ['require'] },
      { name: 'default-only', conditions: [] },
    ]);
    expect(result).toMatchObject({ status: 'complete', diagnostics: [], switches: [] });
  });

  it('withholds selections when nested conditions remain unresolved', () => {
    const result = compare(
      snapshot([{ condition: 'browser', targetPath: './dist/web.js' }], {
        unresolvedNesting: true,
      }),
      snapshot([{ condition: 'default', targetPath: './dist/fallback.js' }]),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(result.status).toBe('inconclusive');
    expect(result.switches).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'unresolved-nesting',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  });

  it('withholds switches for incomplete inventories and missing packed targets', () => {
    const incomplete = compare(
      snapshot([{ condition: 'default', targetPath: './dist/a.js' }], { inventoryComplete: false }),
      snapshot([{ condition: 'browser', targetPath: './dist/b.js' }]),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.switches).toEqual([]);
    expect(incomplete.diagnostics).toContainEqual({
      code: 'incomplete-inventory',
      side: 'before',
      evidenceLevel: 'static_tool',
    });

    const missing = compare(
      snapshot([{ condition: 'default', targetPath: './dist/a.js' }]),
      snapshot([{ condition: 'browser', targetPath: './dist/b.js' }], { packedFiles: [] }),
      [{ name: 'web', conditions: ['browser'] }],
    );
    expect(missing.status).toBe('inconclusive');
    expect(missing.switches).toEqual([]);
    expect(missing.diagnostics).toContainEqual({
      code: 'missing-target',
      side: 'after',
      profile: 'web',
      condition: 'browser',
      targetPath: 'dist/b.js',
      evidenceLevel: 'static_tool',
    });
  });
});

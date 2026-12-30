import { describe, expect, it } from 'vitest';
import { checkBrowserFeatureFallbacks } from '../src/browser-feature-fallbacks.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});
const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const table = {
  revision: 'support-7',
  entries: [
    { feature: 'css.primary', ...alpha, support: 'unsupported' as const },
    { feature: 'css.primary', ...beta, support: 'supported' as const },
    { feature: 'css.base', ...alpha, support: 'supported' as const },
    { feature: 'css.extra', ...alpha, support: 'supported' as const },
    { feature: 'css.alt', ...alpha, support: 'supported' as const },
    { feature: 'css.flagged', ...alpha, support: 'supported' as const, flags: ['experimental'] },
    { feature: 'css.broken', ...alpha, support: 'unsupported' as const },
    { feature: 'css.broken', ...beta, support: 'unsupported' as const },
    { feature: 'css.other', ...alpha, support: 'unsupported' as const },
    { feature: 'css.other', ...beta, support: 'unsupported' as const },
  ],
};
const run = (value: unknown) => checkBrowserFeatureFallbacks(value as never);

describe('browser feature fallbacks', () => {
  it('checks every required feature on alternative paths and preserves primary findings', () => {
    const result = run({
      usages: [
        {
          feature: 'css.primary',
          source: source('src/main.css', 8),
          fallbackPaths: [
            {
              id: 'base-plus-extra',
              requirements: [
                { feature: 'css.base', source: source('src/fallback.css', 21) },
                { feature: 'css.extra', source: source('src/fallback.css', 22) },
              ],
            },
            {
              id: 'alternate',
              requirements: [{ feature: 'css.alt', source: source('src/alternate.css', 5) }],
            },
          ],
        },
      ],
      targets: [alpha],
      table,
    });

    expect(result.usages[0]?.primary).toMatchObject([
      { feature: 'css.primary', source: source('src/main.css', 8), status: 'unsupported' },
    ]);
    expect(result.usages[0]?.supportedPaths).toMatchObject([
      { id: 'base-plus-extra', status: 'supported' },
      { id: 'alternate', status: 'supported' },
    ]);
    expect(result.usages[0]?.supportedPaths[0]?.diagnostics).toMatchObject([
      { feature: 'css.base', source: source('src/fallback.css', 21), status: 'supported' },
      { feature: 'css.extra', source: source('src/fallback.css', 22), status: 'supported' },
    ]);
    expect(result.usages[0]?.everyPathIncompatible).toBe(false);
  });

  it('reports each path incompatible only when every alternative has a known unsupported requirement', () => {
    const result = run({
      usages: [
        {
          feature: 'css.primary',
          source: source('src/main.css', 8),
          fallbackPaths: [
            {
              id: 'broken-a',
              requirements: [{ feature: 'css.broken', source: source('src/a.css', 2) }],
            },
            {
              id: 'broken-b',
              requirements: [{ feature: 'css.other', source: source('src/b.css', 3) }],
            },
          ],
        },
      ],
      targets: [alpha, beta],
      table,
    });
    expect(result.usages[0]?.incompatiblePaths).toHaveLength(4);
    expect(result.usages[0]?.everyPathIncompatible).toBe(true);
  });

  it('leaves flagged or missing requirements unresolved and deduplicates repeated exact targets', () => {
    const result = run({
      usages: [
        {
          feature: 'css.primary',
          source: source('src/main.css', 8),
          fallbackPaths: [
            {
              id: 'flagged',
              requirements: [{ feature: 'css.flagged', source: source('src/f.css', 4) }],
            },
            {
              id: 'missing',
              requirements: [{ feature: 'css.missing', source: source('src/m.css', 9) }],
            },
          ],
        },
      ],
      targets: [alpha, alpha],
      table,
    });
    expect(result.usages[0]?.primary).toHaveLength(1);
    expect(result.usages[0]?.unresolvedPaths).toMatchObject([
      {
        id: 'flagged',
        target: alpha,
        diagnostics: [{ status: 'partial', reason: 'support-flags' }],
      },
      {
        id: 'missing',
        target: alpha,
        diagnostics: [{ status: 'unknown', reason: 'missing-entry' }],
      },
    ]);
    expect(result.usages[0]?.everyPathIncompatible).toBe(false);
  });

  it('keeps primary diagnostics with their usages when targets repeat', () => {
    const result = run({
      usages: [
        { feature: 'css.primary', source: source('src/a.css', 1), fallbackPaths: [] },
        { feature: 'css.base', source: source('src/b.css', 2), fallbackPaths: [] },
      ],
      targets: [alpha, alpha],
      table,
    });

    expect(result.usages.map((usage) => usage.primary)).toMatchObject([
      [{ feature: 'css.primary', source: source('src/a.css', 1), status: 'unsupported' }],
      [{ feature: 'css.base', source: source('src/b.css', 2), status: 'supported' }],
    ]);
  });

  it('preserves primary risk and marks fallback support unresolved for a stale table revision', () => {
    const result = run({
      usages: [
        {
          feature: 'css.primary',
          source: source('src/main.css', 8),
          fallbackPaths: [
            {
              id: 'fallback',
              requirements: [{ feature: 'css.alt', source: source('src/f.css', 4) }],
            },
          ],
        },
      ],
      targets: [alpha],
      table,
      expectedTableRevision: 'support-8',
    });
    expect(result.provenance).toMatchObject({
      tableRevision: 'support-7',
      tableRevisionMatches: false,
    });
    expect(result.usages[0]?.primary[0]).toMatchObject({
      status: 'unsupported',
      source: source('src/main.css', 8),
    });
    expect(result.usages[0]?.unresolvedPaths).toMatchObject([
      { id: 'fallback', status: 'unresolved', diagnostics: [{ status: 'supported' }] },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { findBrowserFallbackTargetGaps } from '../src/browser-fallback-target-gaps.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});
const alpha = { browser: 'alpha', version: '1' };
const beta = { browser: 'beta', version: '2' };
const gamma = { browser: 'gamma', version: '3' };
const usage = (fallbackPaths: readonly unknown[] = []) => ({
  feature: 'css.primary',
  source: source('src/main.css', 8),
  fallbackPaths,
});
const path = (id: string, ...features: string[]) => ({
  id,
  requirements: features.map((feature, index) => ({
    feature,
    source: source(`src/${feature}.css`, index + 1),
  })),
});
const run = (value: unknown) => findBrowserFallbackTargetGaps(value as never);

describe('browser fallback target gaps', () => {
  it('joins complementary fallback paths to their exact targets', () => {
    const result = run({
      usages: [usage([path('alpha-only', 'css.alpha'), path('beta-only', 'css.beta')])],
      targets: [alpha, beta],
      table: {
        revision: 'support-7',
        entries: [
          { feature: 'css.primary', ...alpha, support: 'unsupported' },
          { feature: 'css.primary', ...beta, support: 'unsupported' },
          { feature: 'css.alpha', ...alpha, support: 'supported' },
          { feature: 'css.alpha', ...beta, support: 'unsupported' },
          { feature: 'css.beta', ...alpha, support: 'unsupported' },
          { feature: 'css.beta', ...beta, support: 'supported' },
        ],
      },
    });

    expect(result.usages[0]?.targets).toMatchObject([
      { target: alpha, status: 'covered', workingFallbackPathIds: ['alpha-only'] },
      { target: beta, status: 'covered', workingFallbackPathIds: ['beta-only'] },
    ]);
    expect(result.provenance).toMatchObject({
      tableRevision: 'support-7',
      evidenceLevel: 'static_tool',
    });
  });

  it('requires every feature in a fallback path on the same browser', () => {
    const result = run({
      usages: [usage([path('combined', 'css.one', 'css.two')])],
      targets: [alpha, beta],
      table: {
        revision: 'support-8',
        entries: [
          { feature: 'css.primary', ...alpha, support: 'unsupported' },
          { feature: 'css.primary', ...beta, support: 'unsupported' },
          { feature: 'css.one', ...alpha, support: 'supported' },
          { feature: 'css.two', ...alpha, support: 'unsupported' },
          { feature: 'css.one', ...beta, support: 'unsupported' },
          { feature: 'css.two', ...beta, support: 'supported' },
        ],
      },
    });

    expect(result.usages[0]?.targets).toMatchObject([
      { target: alpha, status: 'incompatible' },
      { target: beta, status: 'incompatible' },
    ]);
  });

  it('returns only the uncovered target when primary support covers the others', () => {
    const result = run({
      usages: [usage()],
      targets: [alpha, beta, gamma],
      table: {
        revision: 'support-9',
        entries: [
          { feature: 'css.primary', ...alpha, support: 'supported' },
          { feature: 'css.primary', ...beta, support: 'supported' },
          { feature: 'css.primary', ...gamma, support: 'unsupported' },
        ],
      },
    });

    expect(result.usages[0]?.targets).toMatchObject([
      { target: alpha, status: 'covered', primaryStatus: 'supported' },
      { target: beta, status: 'covered', primaryStatus: 'supported' },
      { target: gamma, status: 'incompatible', primaryStatus: 'unsupported' },
    ]);
    expect(result.usages[0]?.gaps).toMatchObject([{ target: gamma, status: 'incompatible' }]);
  });

  it('marks a known unsupported primary with no alternatives incompatible', () => {
    const result = run({
      usages: [usage()],
      targets: [alpha],
      table: {
        revision: 'support-10',
        entries: [{ feature: 'css.primary', ...alpha, support: 'unsupported' }],
      },
    });
    expect(result.usages[0]?.gaps).toMatchObject([
      { target: alpha, status: 'incompatible', source: source('src/main.css', 8) },
    ]);
  });

  it('keeps absent support rows unresolved and retains primary location', () => {
    const result = run({
      usages: [usage([path('fallback', 'css.missing')])],
      targets: [alpha],
      table: {
        revision: 'support-11',
        entries: [{ feature: 'css.primary', ...alpha, support: 'unsupported' }],
      },
    });
    expect(result.usages[0]?.gaps).toMatchObject([
      {
        target: alpha,
        status: 'unresolved',
        source: source('src/main.css', 8),
        fallbackPathIds: ['fallback'],
      },
    ]);
  });

  it('preserves table revision and makes stale pins unresolved', () => {
    const result = run({
      usages: [usage([path('fallback', 'css.fallback')])],
      targets: [alpha],
      expectedTableRevision: 'support-13',
      table: {
        revision: 'support-12',
        entries: [
          { feature: 'css.primary', ...alpha, support: 'unsupported' },
          { feature: 'css.fallback', ...alpha, support: 'supported' },
        ],
      },
    });
    expect(result.provenance).toMatchObject({
      tableRevision: 'support-12',
      expectedTableRevision: 'support-13',
      tableRevisionMatches: false,
    });
    expect(result.usages[0]?.gaps).toMatchObject([{ target: alpha, status: 'unresolved' }]);
  });
});

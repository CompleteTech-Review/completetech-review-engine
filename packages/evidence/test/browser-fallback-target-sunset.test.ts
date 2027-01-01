import { describe, expect, it } from 'vitest';
import {
  BROWSER_FALLBACK_TARGET_SUNSET_VERSION,
  assessBrowserFallbackTargetSunset,
} from '../src/browser-fallback-target-sunset.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'head',
  path,
  line,
});

const legacy = { browser: 'legacy', version: '1' };
const oldAlt = { browser: 'old-alt', version: '2' };
const modern = { browser: 'modern', version: '10' };
const next = { browser: 'next', version: '11' };

const baseTable = {
  revision: 'caniuse-2026-01',
  entries: [
    // Primary supported on modern/next, unsupported on legacy
    { feature: 'css.has', ...legacy, support: 'unsupported' as const },
    { feature: 'css.has', ...oldAlt, support: 'supported' as const },
    { feature: 'css.has', ...modern, support: 'supported' as const },
    { feature: 'css.has', ...next, support: 'supported' as const },

    // Working fallback on legacy
    { feature: 'css.class-toggle', ...legacy, support: 'supported' as const },
    { feature: 'css.class-toggle', ...oldAlt, support: 'supported' as const },
    { feature: 'css.class-toggle', ...modern, support: 'supported' as const },
    { feature: 'css.class-toggle', ...next, support: 'supported' as const },

    // Broken fallback that never worked on legacy
    { feature: 'css.broken-fallback', ...legacy, support: 'unsupported' as const },
    { feature: 'css.broken-fallback', ...modern, support: 'unsupported' as const },
    { feature: 'css.broken-fallback', ...next, support: 'unsupported' as const },

    // Partial primary on modern
    { feature: 'css.subgrid', ...legacy, support: 'unsupported' as const },
    { feature: 'css.subgrid', ...modern, support: 'partial' as const },
    { feature: 'css.subgrid', ...next, support: 'supported' as const },

    // Flagged primary on modern (treated as partial by checkBrowserSupport)
    {
      feature: 'css.flagged',
      ...legacy,
      support: 'unsupported' as const,
    },
    {
      feature: 'css.flagged',
      ...modern,
      support: 'supported' as const,
      flags: ['experimental-web-platform-features'],
    },
    { feature: 'css.flagged', ...next, support: 'supported' as const },

    // Flagged fallback on legacy
    {
      feature: 'css.flagged-fallback',
      ...legacy,
      support: 'supported' as const,
      flags: ['legacy-flag'],
    },

    // Partial fallback on legacy
    {
      feature: 'css.partial-fallback',
      ...legacy,
      support: 'partial' as const,
    },
  ],
};

const run = (value: unknown) => assessBrowserFallbackTargetSunset(value as never);

describe('browser fallback target sunset', () => {
  it('identifies a fallback sunset candidate when a removed target witness exists and all remaining targets support primary', () => {
    const result = run({
      pairs: [
        {
          id: 'card-has-fallback',
          primary: { feature: 'css.has', source: source('src/card.css', 12) },
          fallback: { feature: 'css.class-toggle', source: source('src/card.css', 24) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, oldAlt, modern, next] },
      afterTargets: { complete: true, targets: [modern, next] },
      table: baseTable,
      expectedTableRevision: 'caniuse-2026-01',
    });

    expect(result.provenance).toMatchObject({
      validatorVersion: BROWSER_FALLBACK_TARGET_SUNSET_VERSION,
      tableRevision: 'caniuse-2026-01',
      tableRevisionMatches: true,
      evidenceLevel: 'static_tool',
    });
    expect(result.removedTargets).toEqual([legacy, oldAlt]);
    expect(result.retainedTargets).toEqual([modern, next]);
    expect(result.addedTargets).toEqual([]);
    expect(result.sunsetCandidates).toHaveLength(1);
    expect(result.retained).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);

    const pair = result.sunsetCandidates[0]!;
    expect(pair.id).toBe('card-has-fallback');
    expect(pair.status).toBe('sunset');
    expect(pair.reason).toBe('target-list-shrink-sunset');
    expect(pair.formerTargetWitnesses).toHaveLength(1);
    expect(pair.formerTargetWitnesses[0]).toMatchObject({
      target: legacy,
      primary: { feature: 'css.has', status: 'unsupported', reason: 'table-unsupported' },
      fallback: { feature: 'css.class-toggle', status: 'supported', reason: 'table-supported' },
    });
    expect(pair.survivingPrimaryGaps).toEqual([]);
    expect(pair.uncertainDiagnostics).toEqual([]);
  });

  it('retains the fallback when a remaining target still has a primary gap', () => {
    const result = run({
      pairs: [
        {
          id: 'still-needed',
          primary: { feature: 'css.has', source: source('src/nav.css', 4) },
          fallback: { feature: 'css.class-toggle', source: source('src/nav.css', 10) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, oldAlt, modern] },
      afterTargets: { complete: true, targets: [legacy, modern] },
      table: baseTable,
    });

    expect(result.sunsetCandidates).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
    expect(result.retained).toHaveLength(1);
    expect(result.retained[0]).toMatchObject({
      id: 'still-needed',
      status: 'retained',
      reason: 'surviving-primary-gap',
    });
    expect(result.retained[0]?.survivingPrimaryGaps).toMatchObject([
      { feature: 'css.has', target: legacy, status: 'unsupported' },
    ]);
  });

  it('retains the fallback when no removed target had a primary gap', () => {
    const result = run({
      pairs: [
        {
          id: 'no-witness',
          primary: { feature: 'css.has', source: source('src/box.css', 3) },
          fallback: { feature: 'css.class-toggle', source: source('src/box.css', 9) },
        },
      ],
      beforeTargets: { complete: true, targets: [oldAlt, modern, next] },
      afterTargets: { complete: true, targets: [modern, next] },
      table: baseTable,
    });

    expect(result.sunsetCandidates).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
    expect(result.retained[0]).toMatchObject({
      id: 'no-witness',
      status: 'retained',
      reason: 'no-removed-target-witness',
      formerTargetWitnesses: [],
    });
  });

  it('does not mark a fallback as sunset when the fallback never worked on removed gaps', () => {
    const result = run({
      pairs: [
        {
          id: 'broken-fallback-pair',
          primary: { feature: 'css.has', source: source('src/grid.css', 7) },
          fallback: { feature: 'css.broken-fallback', source: source('src/grid.css', 15) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
      table: baseTable,
    });

    expect(result.sunsetCandidates).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
    expect(result.retained[0]).toMatchObject({
      id: 'broken-fallback-pair',
      status: 'retained',
      reason: 'fallback-never-covered-gap',
      formerTargetWitnesses: [],
    });
  });

  it('keeps uncertain results separate for empty target lists and incomplete target lists', () => {
    const emptyAfter = run({
      pairs: [
        {
          id: 'empty-after',
          primary: { feature: 'css.has', source: source('src/a.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/a.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [] },
      table: baseTable,
    });
    expect(emptyAfter.sunsetCandidates).toHaveLength(0);
    expect(emptyAfter.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'empty-targets',
    });

    const emptyBefore = run({
      pairs: [
        {
          id: 'empty-before',
          primary: { feature: 'css.has', source: source('src/a.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/a.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [] },
      afterTargets: { complete: true, targets: [modern] },
      table: baseTable,
    });
    expect(emptyBefore.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'empty-targets',
    });

    const incomplete = run({
      pairs: [
        {
          id: 'incomplete-list',
          primary: { feature: 'css.has', source: source('src/a.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/a.css', 2) },
        },
      ],
      beforeTargets: { complete: false, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
      table: baseTable,
    });
    expect(incomplete.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'incomplete-target-list',
    });
  });

  it('keeps partial support and flagged entries separate as uncertain on remaining and removed targets', () => {
    const result = run({
      pairs: [
        {
          id: 'partial-primary',
          primary: { feature: 'css.subgrid', source: source('src/p.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/p.css', 2) },
        },
        {
          id: 'flagged-primary',
          primary: { feature: 'css.flagged', source: source('src/f.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/f.css', 2) },
        },
        {
          id: 'flagged-fallback',
          primary: { feature: 'css.has', source: source('src/ff.css', 1) },
          fallback: { feature: 'css.flagged-fallback', source: source('src/ff.css', 2) },
        },
        {
          id: 'partial-fallback',
          primary: { feature: 'css.has', source: source('src/pf.css', 1) },
          fallback: { feature: 'css.partial-fallback', source: source('src/pf.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern, next] },
      afterTargets: { complete: true, targets: [modern, next] },
      table: baseTable,
    });

    expect(result.sunsetCandidates).toHaveLength(0);
    expect(result.retained).toHaveLength(0);
    expect(result.uncertain).toHaveLength(4);
    expect(result.uncertain.map((item) => [item.id, item.reason])).toEqual([
      ['partial-primary', 'remaining-target-uncertain'],
      ['flagged-primary', 'remaining-target-uncertain'],
      ['flagged-fallback', 'removed-target-uncertain'],
      ['partial-fallback', 'removed-target-uncertain'],
    ]);
    expect(result.uncertain[1]?.uncertainDiagnostics[0]).toMatchObject({
      status: 'partial',
      reason: 'support-flags',
      flags: ['experimental-web-platform-features'],
    });
    expect(result.uncertain[2]?.uncertainDiagnostics[0]).toMatchObject({
      status: 'partial',
      reason: 'support-flags',
      flags: ['legacy-flag'],
    });
  });

  it('keeps missing table entries, missing table, and revision mismatches uncertain', () => {
    const missingEntry = run({
      pairs: [
        {
          id: 'missing-primary-entry',
          primary: { feature: 'css.unlisted', source: source('src/m.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/m.css', 2) },
        },
        {
          id: 'missing-fallback-entry',
          primary: { feature: 'css.has', source: source('src/m.css', 5) },
          fallback: { feature: 'css.unlisted-fallback', source: source('src/m.css', 6) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
      table: baseTable,
    });
    expect(missingEntry.sunsetCandidates).toHaveLength(0);
    expect(missingEntry.uncertain.map((item) => [item.id, item.reason])).toEqual([
      ['missing-primary-entry', 'remaining-target-uncertain'],
      ['missing-fallback-entry', 'removed-target-uncertain'],
    ]);

    const missingTable = run({
      pairs: [
        {
          id: 'no-table',
          primary: { feature: 'css.has', source: source('src/m.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/m.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
    });
    expect(missingTable.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'missing-table',
    });

    const missingRevision = run({
      pairs: [
        {
          id: 'no-revision',
          primary: { feature: 'css.has', source: source('src/m.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/m.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
      table: { entries: baseTable.entries },
    });
    expect(missingRevision.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'missing-table-revision',
    });

    const revisionMismatch = run({
      pairs: [
        {
          id: 'stale-revision',
          primary: { feature: 'css.has', source: source('src/m.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/m.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, modern] },
      afterTargets: { complete: true, targets: [modern] },
      table: baseTable,
      expectedTableRevision: 'caniuse-2026-02',
    });
    expect(revisionMismatch.provenance.tableRevisionMatches).toBe(false);
    expect(revisionMismatch.uncertain[0]).toMatchObject({
      status: 'uncertain',
      reason: 'table-revision-mismatch',
    });
  });

  it('deduplicates repeated targets and rejects invalid or unbounded inputs', () => {
    const deduped = run({
      pairs: [
        {
          id: 'deduped-pair',
          primary: { feature: 'css.has', source: source('src/d.css', 1) },
          fallback: { feature: 'css.class-toggle', source: source('src/d.css', 2) },
        },
      ],
      beforeTargets: { complete: true, targets: [legacy, legacy, modern] },
      afterTargets: { complete: true, targets: [modern, modern] },
      table: baseTable,
    });
    expect(deduped.removedTargets).toEqual([legacy]);
    expect(deduped.retainedTargets).toEqual([modern]);
    expect(deduped.sunsetCandidates[0]?.formerTargetWitnesses).toHaveLength(1);

    // Duplicate pair IDs
    expect(() =>
      run({
        pairs: [
          {
            id: 'dup',
            primary: { feature: 'css.has', source: source('src/d.css', 1) },
            fallback: { feature: 'css.class-toggle', source: source('src/d.css', 2) },
          },
          {
            id: 'dup',
            primary: { feature: 'css.has', source: source('src/d.css', 3) },
            fallback: { feature: 'css.class-toggle', source: source('src/d.css', 4) },
          },
        ],
        beforeTargets: { complete: true, targets: [legacy, modern] },
        afterTargets: { complete: true, targets: [modern] },
        table: baseTable,
      }),
    ).toThrow('invalid normalized input');

    // Sparse array
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() =>
      run({
        pairs: sparse,
        beforeTargets: { complete: true, targets: [modern] },
        afterTargets: { complete: true, targets: [modern] },
        table: baseTable,
      }),
    ).toThrow('invalid normalized input');

    // Exceeds combined union target limit
    const tooManyBefore = Array.from({ length: 600 }, (_, i) => ({
      browser: `b${i}`,
      version: '1',
    }));
    const tooManyAfter = Array.from({ length: 600 }, (_, i) => ({
      browser: `a${i}`,
      version: '1',
    }));
    expect(() =>
      run({
        pairs: [],
        beforeTargets: { complete: true, targets: tooManyBefore },
        afterTargets: { complete: true, targets: tooManyAfter },
        table: baseTable,
      }),
    ).toThrow('invalid normalized input');
  });
});

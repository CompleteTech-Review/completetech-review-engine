import { describe, expect, it } from 'vitest';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';
import {
  BROWSER_FEATURE_USAGE_DELTA_VERSION,
  compareBrowserFeatureUsageDelta,
} from '../src/browser-feature-usage-delta.js';

const targets = [
  { browser: 'alpha', version: '1.0' },
  { browser: 'beta', version: '2.0' },
  { browser: 'gamma', version: '3.0' },
];

const source = (path: string, line: number, revision = 'rev-1') => ({
  repository: 'example-repo',
  revision,
  path,
  line,
});

const table = {
  revision: 'caniuse-synth-1',
  entries: [
    // css.flex: supported everywhere
    { feature: 'css.flex', browser: 'alpha', version: '1.0', support: 'supported' as const },
    { feature: 'css.flex', browser: 'beta', version: '2.0', support: 'supported' as const },
    { feature: 'css.flex', browser: 'gamma', version: '3.0', support: 'supported' as const },
    // css.grid: supported on alpha, unsupported on beta, partial on gamma
    { feature: 'css.grid', browser: 'alpha', version: '1.0', support: 'supported' as const },
    { feature: 'css.grid', browser: 'beta', version: '2.0', support: 'unsupported' as const },
    { feature: 'css.grid', browser: 'gamma', version: '3.0', support: 'partial' as const },
    // css.has: unsupported on alpha & beta, flagged-supported (partial) on gamma
    { feature: 'css.has', browser: 'alpha', version: '1.0', support: 'unsupported' as const },
    { feature: 'css.has', browser: 'beta', version: '2.0', support: 'unsupported' as const },
    {
      feature: 'css.has',
      browser: 'gamma',
      version: '3.0',
      support: 'supported' as const,
      flags: ['experimental-flag'],
    },
    // css.subgrid: missing on gamma, unsupported on alpha, supported on beta
    { feature: 'css.subgrid', browser: 'alpha', version: '1.0', support: 'unsupported' as const },
    { feature: 'css.subgrid', browser: 'beta', version: '2.0', support: 'supported' as const },
  ],
};

const run = (value: unknown) => compareBrowserFeatureUsageDelta(value as never);

describe('compareBrowserFeatureUsageDelta', () => {
  it('identifies affected targets when a site switches to unsupported or partial features and for newly introduced sites', () => {
    const input = {
      sites: [
        {
          siteId: 'site-switch',
          before: { feature: 'css.flex', source: source('src/a.css', 10, 'base') },
          after: { feature: 'css.grid', source: source('src/a.css', 10, 'head') },
        },
        {
          siteId: 'site-new',
          before: null,
          after: { feature: 'css.has', source: source('src/b.css', 5, 'head') },
        },
      ],
      targets,
      beforeTable: table,
    };
    const snapshot = structuredClone(input);

    const result = run(input);

    expect(input).toEqual(snapshot);
    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FEATURE_USAGE_DELTA_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'caniuse-synth-1',
      beforeTableRevision: 'caniuse-synth-1',
      afterTableRevision: 'caniuse-synth-1',
      tableChanged: false,
      evidenceLevel: 'static_tool',
    });
    expect(result.attributionAllowed).toBe(true);
    expect(result.affectedTargets).toEqual(targets);

    expect(result.regressed.map((d) => [d.siteId, d.target, d.reason, d.affected])).toEqual([
      ['site-switch', targets[1], 'switched-to-unsupported', true],
      ['site-switch', targets[2], 'switched-to-partial', true],
    ]);

    expect(result.introduced.map((d) => [d.siteId, d.target, d.reason, d.affected])).toEqual([
      ['site-new', targets[0], 'new-site-unsupported', true],
      ['site-new', targets[1], 'new-site-unsupported', true],
      ['site-new', targets[2], 'new-site-flagged', true],
    ]);
    expect(result.introduced[2]?.after?.flags).toEqual(['experimental-flag']);
  });

  it('tracks repeated use of the same feature independently across distinct sites', () => {
    const result = run({
      sites: [
        {
          siteId: 'repeat-1',
          before: null,
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
        {
          siteId: 'repeat-2',
          before: null,
          after: { feature: 'css.grid', source: source('src/a.css', 42, 'head') },
        },
      ],
      targets: [targets[1]],
      beforeTable: table,
    });

    expect(result.introduced.map((d) => [d.siteId, d.after?.source.line])).toEqual([
      ['repeat-1', 1],
      ['repeat-2', 42],
    ]);
    expect(result.affectedTargets).toEqual([targets[1]]);
  });

  it('handles renamed files and unchanged incompatibilities using explicit site correspondence', () => {
    const result = run({
      sites: [
        {
          siteId: 'moved-same',
          before: { feature: 'css.grid', source: source('src/old.css', 8, 'base') },
          after: { feature: 'css.grid', source: source('src/renamed.css', 14, 'head') },
        },
        {
          siteId: 'renamed-still-unsupported',
          before: { feature: 'css.has', source: source('src/old-b.css', 3, 'base') },
          after: { feature: 'css.grid', source: source('src/new-b.css', 9, 'head') },
        },
      ],
      targets: [targets[1]],
      beforeTable: table,
    });

    expect(result.regressed).toEqual([]);
    expect(result.affectedTargets).toEqual([]);
    expect(
      result.unchanged.map((d) => [d.siteId, d.siteKind, d.moved, d.reason, d.affected]),
    ).toEqual([
      ['moved-same', 'moved', true, 'unchanged-unsupported', false],
      ['renamed-still-unsupported', 'modified', true, 'remains-unsupported', false],
    ]);
  });

  it('reports removed sites separately without marking targets affected', () => {
    const result = run({
      sites: [
        {
          siteId: 'gone-site',
          before: { feature: 'css.grid', source: source('src/removed.css', 12, 'base') },
          after: null,
        },
      ],
      targets,
      beforeTable: table,
    });

    expect(result.affectedTargets).toEqual([]);
    expect(result.regressed).toEqual([]);
    expect(result.introduced).toEqual([]);
    expect(result.removed.map((d) => [d.siteId, d.siteKind, d.reason, d.after])).toEqual([
      ['gone-site', 'removed', 'site-removed', null],
      ['gone-site', 'removed', 'site-removed', null],
      ['gone-site', 'removed', 'site-removed', null],
    ]);
  });

  it('distinguishes missing data and conflicting entries from unsupported features', () => {
    const conflictingTable = {
      revision: 'caniuse-conflict-1',
      entries: [
        {
          feature: 'css.conflict',
          browser: 'alpha',
          version: '1.0',
          support: 'supported' as const,
        },
        {
          feature: 'css.conflict',
          browser: 'alpha',
          version: '1.0',
          support: 'unsupported' as const,
        },
      ],
    };

    const missingResult = run({
      sites: [
        {
          siteId: 'missing-gamma',
          before: { feature: 'css.flex', source: source('src/m.css', 1, 'base') },
          after: { feature: 'css.subgrid', source: source('src/m.css', 1, 'head') },
        },
      ],
      targets,
      beforeTable: table,
    });

    expect(missingResult.regressed.map((d) => [d.target?.browser, d.reason])).toEqual([
      ['alpha', 'switched-to-unsupported'],
    ]);
    expect(missingResult.unknown.map((d) => [d.target?.browser, d.reason, d.affected])).toEqual([
      ['gamma', 'missing-entry', false],
    ]);

    const conflictResult = run({
      sites: [
        {
          siteId: 'conflict-site',
          before: null,
          after: { feature: 'css.conflict', source: source('src/c.css', 2, 'head') },
        },
      ],
      targets: [targets[0]],
      beforeTable: conflictingTable,
    });

    expect(conflictResult.introduced).toEqual([]);
    expect(conflictResult.affectedTargets).toEqual([]);
    expect(conflictResult.unknown.map((d) => [d.siteId, d.reason, d.affected])).toEqual([
      ['conflict-site', 'conflicting-entries', false],
    ]);
  });

  it('blocks attribution when the support table revision or entries change between before and after', () => {
    const changedRevisionTable = {
      ...table,
      revision: 'caniuse-synth-2',
    };
    const revResult = run({
      sites: [
        {
          siteId: 'site-1',
          before: { feature: 'css.flex', source: source('src/a.css', 1, 'base') },
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
      ],
      targets,
      beforeTable: table,
      afterTable: changedRevisionTable,
    });

    expect(revResult.provenance.tableChanged).toBe(true);
    expect(revResult.provenance.tableRevision).toBeNull();
    expect(revResult.provenance.beforeTableRevision).toBe('caniuse-synth-1');
    expect(revResult.provenance.afterTableRevision).toBe('caniuse-synth-2');
    expect(revResult.attributionAllowed).toBe(false);
    expect(revResult.affectedTargets).toEqual([]);
    expect(revResult.regressed).toEqual([]);
    expect(revResult.attributionBlocked).toHaveLength(3);
    expect(revResult.attributionBlocked.every((d) => d.reason === 'table-changed')).toBe(true);

    // Same revision string, mutated entries must still block attribution.
    const mutatedEntriesTable = {
      revision: table.revision,
      entries: table.entries.map((entry) =>
        entry.feature === 'css.grid' && entry.browser === 'beta'
          ? { ...entry, support: 'supported' as const }
          : entry,
      ),
    };
    const mutatedResult = run({
      sites: [
        {
          siteId: 'site-1',
          before: { feature: 'css.flex', source: source('src/a.css', 1, 'base') },
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
      ],
      targets,
      beforeTable: table,
      afterTable: mutatedEntriesTable,
    });

    expect(mutatedResult.provenance.tableChanged).toBe(true);
    expect(mutatedResult.attributionAllowed).toBe(false);
    expect(mutatedResult.attributionBlocked).toHaveLength(3);
  });

  it('produces deterministic diagnostics regardless of input ordering', () => {
    const first = run({
      sites: [
        {
          siteId: 'site-z',
          before: null,
          after: { feature: 'css.grid', source: source('src/z.css', 1, 'head') },
        },
        {
          siteId: 'site-a',
          before: { feature: 'css.flex', source: source('src/a.css', 1, 'base') },
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
      ],
      targets: [targets[2], targets[0], targets[1]],
      beforeTable: table,
    });

    const second = run({
      sites: [
        {
          siteId: 'site-a',
          before: { feature: 'css.flex', source: source('src/a.css', 1, 'base') },
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
        {
          siteId: 'site-z',
          before: null,
          after: { feature: 'css.grid', source: source('src/z.css', 1, 'head') },
        },
      ],
      targets: [targets[0], targets[1], targets[2]],
      beforeTable: table,
    });

    expect(first).toEqual(second);
  });

  it('rejects missing tables/revisions safely as unknown and rejects malformed or excessive inputs', () => {
    const missingTable = run({
      sites: [
        {
          siteId: 's1',
          before: null,
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
      ],
      targets: [targets[0]],
    });
    expect(missingTable.attributionAllowed).toBe(false);
    expect(missingTable.unknown[0]?.reason).toBe('missing-table');

    const missingTargets = run({
      sites: [
        {
          siteId: 's1',
          before: null,
          after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
        },
      ],
      targets: [],
      beforeTable: table,
    });
    expect(missingTargets.attributionAllowed).toBe(false);
    expect(missingTargets.unknown[0]?.reason).toBe('missing-targets');

    const emptySite = { siteId: 'empty', before: null, after: null };
    const dupSite = {
      siteId: 'dup',
      before: null,
      after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
    };

    for (const invalid of [
      null,
      { sites: 'not-array', targets, beforeTable: table },
      { sites: new Array(1), targets, beforeTable: table },
      { sites: [emptySite], targets, beforeTable: table },
      { sites: [dupSite, dupSite], targets, beforeTable: table },
      {
        sites: [
          {
            siteId: 'bad path',
            before: null,
            after: { feature: 'css.grid', source: source('src/a.css', 1, 'head') },
          },
        ],
        targets,
        beforeTable: table,
      },
      {
        sites: Array.from({ length: 1001 }, (_, i) => ({
          siteId: `s-${i}`,
          before: null,
          after: { feature: 'css.grid', source: source('src/a.css', i + 1, 'head') },
        })),
        targets: [targets[0]],
        beforeTable: table,
      },
    ]) {
      expect(() => run(invalid)).toThrow('invalid normalized input');
    }

    const withExtra = run({
      sites: [
        {
          siteId: 's-extra',
          extra: 'should-not-leak',
          before: null,
          after: {
            feature: 'css.grid',
            extra: 'secret-value',
            source: { ...source('src/a.css', 1, 'head'), note: 'private' },
          },
        },
      ],
      targets: [targets[0]],
      beforeTable: table,
    });
    const serialized = JSON.stringify(withExtra);
    expect(serialized).not.toContain('should-not-leak');
    expect(serialized).not.toContain('secret-value');
    expect(serialized).not.toContain('private');
  });
});

import { describe, expect, it } from 'vitest';
import {
  BROWSER_FALLBACK_PRIMARY_OVERLAP_VERSION,
  detectBrowserFallbackPrimaryOverlap,
  type BrowserFallbackPrimaryOverlapInput,
} from '../src/browser-fallback-primary-overlap.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';

const source = (path: string, line: number, revision = 'head') => ({
  repository: 'repo',
  revision,
  path,
  line,
});

const chrome120 = { browser: 'chrome', version: '120' };
const safari16 = { browser: 'safari', version: '16' };

const baseTable = {
  revision: 'support-rev-1',
  entries: [
    { feature: 'css.grid', ...chrome120, support: 'supported' as const },
    { feature: 'css.float-fallback', ...chrome120, support: 'supported' as const },
    { feature: 'css.grid', ...safari16, support: 'supported' as const },
    { feature: 'css.float-fallback', ...safari16, support: 'supported' as const },
    {
      feature: 'css.flagged',
      ...chrome120,
      support: 'supported' as const,
      flags: ['experimental-layout'],
    },
    { feature: 'css.unsupported', ...chrome120, support: 'unsupported' as const },
    { feature: 'css.partial', ...chrome120, support: 'partial' as const },
  ],
};

function makeUsage(
  id: string,
  activations: {
    browser: string;
    version: string;
    primary: 'active' | 'inactive' | 'unknown';
    fallback: 'active' | 'inactive' | 'unknown';
  }[],
  primaryFeature = 'css.grid',
  fallbackFeature = 'css.float-fallback',
  primaryLine = 10,
  fallbackLine = 25,
) {
  return {
    id,
    primary: {
      id: `${id}.primary`,
      requirements: [{ feature: primaryFeature, source: source('src/layout.css', primaryLine) }],
    },
    fallback: {
      id: `${id}.fallback`,
      requirements: [
        { feature: fallbackFeature, source: source('src/fallback.css', fallbackLine) },
      ],
    },
    activations,
  };
}

describe('browser-fallback-primary-overlap', () => {
  it('detects a newly overlapping target and retains source locations and provenance', () => {
    const input: BrowserFallbackPrimaryOverlapInput = {
      before: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage('layout-1', [{ ...chrome120, primary: 'active', fallback: 'inactive' }]),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [makeUsage('layout-1', [{ ...chrome120, primary: 'active', fallback: 'active' }])],
      },
    };

    const result = detectBrowserFallbackPrimaryOverlap(input);

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FALLBACK_PRIMARY_OVERLAP_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeTableRevision: 'support-rev-1',
      afterTableRevision: 'support-rev-1',
      evidenceLevel: 'static_tool',
    });
    expect(result.newOverlaps).toHaveLength(1);
    expect(result.newOverlaps[0]).toMatchObject({
      id: 'layout-1',
      primaryPathId: 'layout-1.primary',
      fallbackPathId: 'layout-1.fallback',
      target: chrome120,
      matchStatus: 'matched',
      beforeStatus: 'exclusive',
      afterStatus: 'overlap',
      reason: 'both-active-and-supported',
      activation: { primary: 'active', fallback: 'active' },
    });
    expect(result.newOverlaps[0]?.primaryDiagnostics).toMatchObject([
      { feature: 'css.grid', source: source('src/layout.css', 10), status: 'supported' },
    ]);
    expect(result.newOverlaps[0]?.fallbackDiagnostics).toMatchObject([
      {
        feature: 'css.float-fallback',
        source: source('src/fallback.css', 25),
        status: 'supported',
      },
    ]);
    expect(result.unchangedOverlaps).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
  });

  it('classifies a mutually exclusive switch as non-overlapping and resolves prior overlaps', () => {
    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage('layout-switch', [{ ...chrome120, primary: 'active', fallback: 'active' }]),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage('layout-switch', [{ ...chrome120, primary: 'inactive', fallback: 'active' }]),
        ],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.unchangedOverlaps).toHaveLength(0);
    expect(result.resolvedOverlaps).toHaveLength(1);
    expect(result.resolvedOverlaps[0]).toMatchObject({
      id: 'layout-switch',
      beforeStatus: 'overlap',
      afterStatus: 'exclusive',
      reason: 'mutually-exclusive',
    });
  });

  it('reports an unchanged overlap when both paths remain active and supported', () => {
    const snapshot = {
      complete: true,
      targets: [chrome120],
      table: baseTable,
      usages: [makeUsage('layout-same', [{ ...chrome120, primary: 'active', fallback: 'active' }])],
    };

    const result = detectBrowserFallbackPrimaryOverlap({ before: snapshot, after: snapshot });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.unchangedOverlaps).toHaveLength(1);
    expect(result.unchangedOverlaps[0]).toMatchObject({
      id: 'layout-same',
      beforeStatus: 'overlap',
      afterStatus: 'overlap',
      reason: 'both-active-and-supported',
    });
  });

  it('handles complementary browser versions without reporting an overlap', () => {
    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [
          makeUsage('layout-comp', [
            { ...chrome120, primary: 'active', fallback: 'inactive' },
            { ...safari16, primary: 'inactive', fallback: 'active' },
          ]),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [
          makeUsage('layout-comp', [
            { ...chrome120, primary: 'active', fallback: 'inactive' },
            { ...safari16, primary: 'inactive', fallback: 'active' },
          ]),
        ],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.unchangedOverlaps).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
    expect(result.nonOverlapping).toHaveLength(2);
    expect(result.nonOverlapping.map((e) => [e.target, e.afterStatus])).toEqual([
      [chrome120, 'exclusive'],
      [safari16, 'exclusive'],
    ]);
  });

  it('produces identical output across duplicate targets, duplicate activations, and reordered inputs', () => {
    const usageA = makeUsage('usage-a', [
      { ...chrome120, primary: 'active', fallback: 'active' },
      { ...safari16, primary: 'active', fallback: 'inactive' },
    ]);
    const usageB = makeUsage('usage-b', [
      { ...chrome120, primary: 'inactive', fallback: 'active' },
      { ...safari16, primary: 'active', fallback: 'active' },
    ]);

    const ordered = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [
          makeUsage('usage-a', [
            { ...chrome120, primary: 'active', fallback: 'inactive' },
            { ...safari16, primary: 'active', fallback: 'inactive' },
          ]),
          makeUsage('usage-b', [
            { ...chrome120, primary: 'inactive', fallback: 'active' },
            { ...safari16, primary: 'active', fallback: 'inactive' },
          ]),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [usageA, usageB],
      },
    });

    const reorderedAndDuplicated = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [safari16, chrome120, chrome120],
        table: { ...baseTable, entries: [...baseTable.entries].reverse() },
        usages: [
          makeUsage('usage-b', [
            { ...safari16, primary: 'active', fallback: 'inactive' },
            { ...chrome120, primary: 'inactive', fallback: 'active' },
            { ...chrome120, primary: 'inactive', fallback: 'active' },
          ]),
          makeUsage('usage-a', [
            { ...safari16, primary: 'active', fallback: 'inactive' },
            { ...chrome120, primary: 'active', fallback: 'inactive' },
          ]),
        ],
      },
      after: {
        complete: true,
        targets: [safari16, chrome120, safari16],
        table: { ...baseTable, entries: [...baseTable.entries].reverse() },
        usages: [
          {
            ...usageB,
            activations: [...usageB.activations, usageB.activations[0]!].reverse(),
          },
          {
            ...usageA,
            activations: [...usageA.activations, usageA.activations[1]!].reverse(),
          },
        ],
      },
    });

    expect(reorderedAndDuplicated).toEqual(ordered);
  });

  it('keeps missing and unknown activation facts uncertain without inferring from feature support', () => {
    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [makeUsage('missing-act', []), makeUsage('unknown-act', [])],
      },
      after: {
        complete: true,
        targets: [chrome120, safari16],
        table: baseTable,
        usages: [
          makeUsage('missing-act', [{ ...chrome120, primary: 'active', fallback: 'inactive' }]),
          makeUsage('unknown-act', [
            { ...chrome120, primary: 'active', fallback: 'unknown' },
            { ...safari16, primary: 'unknown', fallback: 'active' },
          ]),
        ],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.uncertain.map((e) => [e.id, e.target, e.reason])).toEqual([
      ['missing-act', safari16, 'missing-activation'],
      ['unknown-act', chrome120, 'unknown-activation'],
      ['unknown-act', safari16, 'unknown-activation'],
    ]);
  });

  it('keeps conflicting support rows and unresolved flag requirements uncertain', () => {
    const conflictingTable = {
      revision: 'support-rev-2',
      entries: [
        ...baseTable.entries,
        { feature: 'css.grid', ...chrome120, support: 'unsupported' as const },
      ],
    };

    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage('conflict', [{ ...chrome120, primary: 'active', fallback: 'inactive' }]),
          makeUsage(
            'flagged',
            [{ ...chrome120, primary: 'active', fallback: 'inactive' }],
            'css.flagged',
          ),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120],
        table: conflictingTable,
        usages: [
          makeUsage('conflict', [{ ...chrome120, primary: 'active', fallback: 'active' }]),
          makeUsage(
            'flagged',
            [{ ...chrome120, primary: 'active', fallback: 'active' }],
            'css.flagged',
          ),
        ],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.uncertain.map((e) => [e.id, e.reason])).toEqual([
      ['conflict', 'conflicting-entries'],
      ['flagged', 'unresolved-flags'],
    ]);
  });

  it('requires supported prerequisites and keeps unsupported prerequisites non-overlapping', () => {
    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage(
            'unsup',
            [{ ...chrome120, primary: 'active', fallback: 'inactive' }],
            'css.unsupported',
          ),
        ],
      },
      after: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        usages: [
          makeUsage(
            'unsup',
            [{ ...chrome120, primary: 'active', fallback: 'active' }],
            'css.unsupported',
          ),
        ],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.uncertain).toHaveLength(0);
    expect(result.nonOverlapping).toHaveLength(1);
    expect(result.nonOverlapping[0]).toMatchObject({
      id: 'unsup',
      afterStatus: 'no-overlap',
      reason: 'unsupported-prerequisite',
    });
  });

  it('marks table revision mismatches and incomplete before inventories as uncertain', () => {
    const result = detectBrowserFallbackPrimaryOverlap({
      before: {
        complete: false,
        targets: [chrome120],
        table: baseTable,
        usages: [],
      },
      after: {
        complete: true,
        targets: [chrome120],
        table: baseTable,
        expectedTableRevision: 'support-rev-99',
        usages: [makeUsage('mismatch', [{ ...chrome120, primary: 'active', fallback: 'active' }])],
      },
    });

    expect(result.newOverlaps).toHaveLength(0);
    expect(result.uncertain).toHaveLength(1);
    expect(result.uncertain[0]).toMatchObject({
      id: 'mismatch',
      reason: 'table-revision-mismatch',
    });
  });

  it('rejects duplicate usage ids, identical path ids, conflicting duplicate activations, and sparse arrays', () => {
    const base = {
      complete: true,
      targets: [chrome120],
      table: baseTable,
    };

    expect(() =>
      detectBrowserFallbackPrimaryOverlap({
        before: { ...base, usages: [] },
        after: {
          ...base,
          usages: [
            makeUsage('dup', [{ ...chrome120, primary: 'active', fallback: 'active' }]),
            makeUsage('dup', [{ ...chrome120, primary: 'active', fallback: 'active' }]),
          ],
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectBrowserFallbackPrimaryOverlap({
        before: { ...base, usages: [] },
        after: {
          ...base,
          usages: [
            {
              id: 'bad-path',
              primary: {
                id: 'same',
                requirements: [{ feature: 'css.grid', source: source('src/a.css', 1) }],
              },
              fallback: {
                id: 'same',
                requirements: [{ feature: 'css.float-fallback', source: source('src/b.css', 2) }],
              },
              activations: [{ ...chrome120, primary: 'active', fallback: 'active' }],
            },
          ],
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectBrowserFallbackPrimaryOverlap({
        before: { ...base, usages: [] },
        after: {
          ...base,
          usages: [
            makeUsage('conflict-act', [
              { ...chrome120, primary: 'active', fallback: 'inactive' },
              { ...chrome120, primary: 'active', fallback: 'active' },
            ]),
          ],
        },
      }),
    ).toThrow('invalid normalized input');

    const sparse: BrowserFallbackPrimaryOverlapInput['after']['usages'][number][] = [];
    sparse.length = 1;
    expect(() =>
      detectBrowserFallbackPrimaryOverlap({
        before: { ...base, usages: [] },
        after: { ...base, usages: sparse },
      }),
    ).toThrow('invalid normalized input');
  });
});

import { describe, expect, it } from 'vitest';
import {
  BROWSER_FLAG_DEPENDENCY_VERSION,
  findBrowserFlagDependencies,
  type BrowserFlagDependencyInput,
  type BrowserFlagDependencySnapshot,
  type FlagAwareBrowserTarget,
  type IdentifiedFeatureUsage,
} from '../src/browser-flag-dependency.js';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportSource,
} from '../src/browser-support-check.js';

const baseSource = {
  repository: 'org_repo',
  revision: 'rev-base',
  path: 'src/app.ts',
  line: 10,
} as const;

const headSource = {
  repository: 'org_repo',
  revision: 'rev-head',
  path: 'src/app.ts',
  line: 24,
} as const;

function usage(
  id: string,
  feature: string,
  source: BrowserSupportSource = headSource,
): IdentifiedFeatureUsage {
  return { id, feature, source };
}

function target(
  browser: string,
  version: string,
  enabledFlags?: readonly string[],
): FlagAwareBrowserTarget {
  return enabledFlags === undefined ? { browser, version } : { browser, version, enabledFlags };
}

function makeSnapshot(
  overrides: Partial<BrowserFlagDependencySnapshot> = {},
): BrowserFlagDependencySnapshot {
  return {
    complete: true,
    usages: [usage('u1', 'css-grid', baseSource)],
    targets: [target('chrome', '120')],
    table: {
      revision: 'caniuse-rev-1',
      entries: [
        {
          feature: 'css-grid',
          browser: 'chrome',
          version: '120',
          support: 'supported',
          flags: [],
        },
      ],
    },
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<BrowserFlagDependencyInput> = {},
): BrowserFlagDependencyInput {
  return {
    before: makeSnapshot(),
    after: makeSnapshot({
      usages: [usage('u1', 'css-grid', headSource)],
    }),
    ...overrides,
  };
}

describe('findBrowserFlagDependencies', () => {
  it('detects flag introduction when both snapshots carry a positive supported label', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'caniuse-rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['experimental-grid-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_FLAG_DEPENDENCY_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeTableRevision: 'caniuse-rev-1',
      afterTableRevision: 'caniuse-rev-2',
      evidenceLevel: 'static_tool',
    });
    expect(result.newDependencies).toHaveLength(1);
    expect(result.newDependencies[0]).toMatchObject({
      id: 'u1',
      feature: 'css-grid',
      source: headSource,
      beforeSource: baseSource,
      target: { browser: 'chrome', version: '120' },
      beforeState: 'unconditional',
      afterState: 'flag-gated',
      beforeSupport: 'supported',
      afterSupport: 'supported',
      requiredFlags: ['experimental-grid-flag'],
      addedFlags: ['experimental-grid-flag'],
      removedFlags: [],
      missingFlags: ['experimental-grid-flag'],
      matchStatus: 'matched',
    });
    expect(result.changedFlags).toEqual([]);
    expect(result.removedFlagDependencies).toEqual([]);
    expect(result.satisfiedByEnabledFlags).toEqual([]);
    expect(result.unchangedDependencies).toEqual([]);
    expect(result.indeterminate).toEqual([]);
  });

  it('detects removal of a flag when support becomes unconditional', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          usages: [usage('u1', 'css-grid', baseSource)],
          table: {
            revision: 'caniuse-rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['grid-flag'],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'caniuse-rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
            ],
          },
        }),
      }),
    );

    expect(result.removedFlagDependencies).toHaveLength(1);
    expect(result.removedFlagDependencies[0]).toMatchObject({
      id: 'u1',
      beforeState: 'flag-gated',
      afterState: 'unconditional',
      requiredFlags: [],
      addedFlags: [],
      removedFlags: ['grid-flag'],
      missingFlags: [],
      matchStatus: 'matched',
    });
    expect(result.newDependencies).toEqual([]);
  });

  it('detects changed flag identity across snapshots', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          usages: [usage('u1', 'css-grid', baseSource)],
          table: {
            revision: 'caniuse-rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['old-grid-flag'],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'caniuse-rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['new-grid-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.changedFlags).toHaveLength(1);
    expect(result.changedFlags[0]).toMatchObject({
      id: 'u1',
      beforeState: 'flag-gated',
      afterState: 'flag-gated',
      requiredFlags: ['new-grid-flag'],
      addedFlags: ['new-grid-flag'],
      removedFlags: ['old-grid-flag'],
      missingFlags: ['new-grid-flag'],
      matchStatus: 'matched',
    });
    expect(result.newDependencies).toEqual([]);
    expect(result.unchangedDependencies).toEqual([]);
  });

  it('tracks a target with an explicitly enabled flag separately from gated support', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          usages: [usage('u1', 'css-grid', baseSource)],
          targets: [target('chrome', '120', [])],
          table: {
            revision: 'caniuse-rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          targets: [target('chrome', '120', ['experimental-grid-flag'])],
          table: {
            revision: 'caniuse-rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['experimental-grid-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.newDependencies).toEqual([]);
    expect(result.satisfiedByEnabledFlags).toHaveLength(1);
    expect(result.satisfiedByEnabledFlags[0]).toMatchObject({
      id: 'u1',
      beforeState: 'unconditional',
      afterState: 'flag-enabled',
      requiredFlags: ['experimental-grid-flag'],
      enabledFlags: ['experimental-grid-flag'],
      missingFlags: [],
      addedFlags: ['experimental-grid-flag'],
    });
  });

  it('reports changed flag as unenabled when target only enables the old flag', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          usages: [usage('u1', 'css-grid', baseSource)],
          targets: [target('chrome', '120', ['old-flag'])],
          table: {
            revision: 'caniuse-rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['old-flag'],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          targets: [target('chrome', '120', ['old-flag'])],
          table: {
            revision: 'caniuse-rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['new-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.changedFlags).toHaveLength(1);
    expect(result.changedFlags[0]).toMatchObject({
      beforeState: 'flag-enabled',
      afterState: 'flag-gated',
      requiredFlags: ['new-flag'],
      enabledFlags: ['old-flag'],
      missingFlags: ['new-flag'],
      addedFlags: ['new-flag'],
      removedFlags: ['old-flag'],
    });
    expect(result.satisfiedByEnabledFlags).toEqual([]);
  });

  it('reports unchanged gated dependencies when required flags match across snapshots', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          table: {
            revision: 'rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['flag-b', 'flag-a', 'flag-a'],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['flag-a', 'flag-b'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.unchangedDependencies).toHaveLength(1);
    expect(result.unchangedDependencies[0]?.requiredFlags).toEqual(['flag-a', 'flag-b']);
    expect(result.changedFlags).toEqual([]);
  });

  it('treats conflicting rows as indeterminate with conflicting-entries reason', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['exp-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]).toMatchObject({
      id: 'u1',
      afterState: 'unknown',
      reason: 'conflicting-entries',
    });
    expect(result.newDependencies).toEqual([]);
  });

  it('treats omitted flags as missing flag information rather than unconditional support', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
              },
            ],
          },
        }),
      }),
    );

    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]).toMatchObject({
      id: 'u1',
      afterState: 'unknown',
      reason: 'missing-flags',
    });
  });

  it('treats missing table, missing table revision, and revision mismatch as indeterminate', () => {
    const missingTable = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({ table: undefined }),
      }),
    );
    expect(missingTable.indeterminate[0]?.reason).toBe('missing-table');

    const missingRevision = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          table: {
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
            ],
          },
        }),
      }),
    );
    expect(missingRevision.indeterminate[0]?.reason).toBe('missing-table-revision');

    const mismatch = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          expectedTableRevision: 'pinned-rev-9',
        }),
      }),
    );
    expect(mismatch.indeterminate[0]?.reason).toBe('table-revision-mismatch');
  });

  it('does not infer prefix handling, case folding, or numeric version coercion', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          usages: [usage('u1', 'css-grid', baseSource)],
          targets: [target('chrome', '120.0')],
          table: {
            revision: 'rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
              {
                feature: 'webkit-css-grid',
                browser: 'chrome',
                version: '120.0',
                support: 'supported',
                flags: ['prefix-flag'],
              },
            ],
          },
        }),
        after: makeSnapshot({
          usages: [usage('u1', 'css-grid', headSource)],
          targets: [target('chrome', '120.0')],
          table: {
            revision: 'rev-1',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: [],
              },
              {
                feature: 'webkit-css-grid',
                browser: 'chrome',
                version: '120.0',
                support: 'supported',
                flags: ['prefix-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]?.reason).toBe('missing-entry');
    expect(result.newDependencies).toEqual([]);
  });

  it('handles incomplete before snapshot without claiming an unmatched gated usage is new', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          complete: false,
          usages: [],
        }),
        after: makeSnapshot({
          usages: [usage('u2', 'css-grid', headSource)],
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['exp-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.newDependencies).toEqual([]);
    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]).toMatchObject({
      id: 'u2',
      afterState: 'flag-gated',
      matchStatus: 'unmatched-indeterminate',
      reason: 'unmatched-before',
    });
  });

  it('classifies an unmatched gated usage as new when before snapshot is complete', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          complete: true,
          usages: [],
        }),
        after: makeSnapshot({
          usages: [usage('u2', 'css-grid', headSource)],
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['exp-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.newDependencies).toHaveLength(1);
    expect(result.newDependencies[0]).toMatchObject({
      id: 'u2',
      afterState: 'flag-gated',
      matchStatus: 'unmatched-new',
      beforeState: null,
      beforeSource: null,
    });
  });

  it('keeps unmatched gated usages indeterminate when before evaluated no targets', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({ complete: true, targets: [] }),
        after: makeSnapshot({
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['exp-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.newDependencies).toEqual([]);
    expect(result.indeterminate).toMatchObject([
      {
        id: 'u1',
        target: { browser: 'chrome', version: '120' },
        afterState: 'flag-gated',
        matchStatus: 'unmatched-indeterminate',
        reason: 'missing-targets',
      },
    ]);
  });

  it('keeps unmatched gated usages indeterminate for targets only listed after', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        before: makeSnapshot({
          targets: [target('firefox', '115')],
        }),
        after: makeSnapshot({
          table: {
            revision: 'rev-2',
            entries: [
              {
                feature: 'css-grid',
                browser: 'chrome',
                version: '120',
                support: 'supported',
                flags: ['exp-flag'],
              },
            ],
          },
        }),
      }),
    );

    expect(result.newDependencies).toEqual([]);
    expect(result.indeterminate).toMatchObject([
      {
        id: 'u1',
        target: { browser: 'chrome', version: '120' },
        afterState: 'flag-gated',
        matchStatus: 'unmatched-indeterminate',
        reason: 'missing-targets',
      },
    ]);
  });

  it('produces deterministic output regardless of input ordering and drops extra fields', () => {
    const extraUsage = {
      ...usage('u2', 'feat-b', { ...headSource, line: 5 }),
      extraField: 'should-not-copy',
    } as IdentifiedFeatureUsage;
    const usageA = usage('u1', 'feat-a', { ...headSource, line: 2 });

    const tableEntries = [
      {
        feature: 'feat-b',
        browser: 'firefox',
        version: '121',
        support: 'supported' as const,
        flags: ['z-flag', 'a-flag'],
      },
      {
        feature: 'feat-a',
        browser: 'chrome',
        version: '120',
        support: 'supported' as const,
        flags: ['m-flag'],
      },
    ];

    const first = findBrowserFlagDependencies({
      before: makeSnapshot({
        usages: [],
        targets: [target('firefox', '121'), target('chrome', '120')],
      }),
      after: makeSnapshot({
        usages: [extraUsage, usageA],
        targets: [target('firefox', '121'), target('chrome', '120')],
        table: { revision: 'rev-1', entries: tableEntries },
      }),
    });

    const second = findBrowserFlagDependencies({
      before: makeSnapshot({
        usages: [],
        targets: [target('chrome', '120'), target('firefox', '121')],
      }),
      after: makeSnapshot({
        usages: [usageA, extraUsage],
        targets: [target('chrome', '120'), target('firefox', '121')],
        table: { revision: 'rev-1', entries: [...tableEntries].reverse() },
      }),
    });

    expect(first).toEqual(second);
    expect('extraField' in first.newDependencies[0]!).toBe(false);
    expect(first.newDependencies.map((entry) => entry.id)).toEqual(['u1', 'u2']);
    expect(first.newDependencies[1]?.requiredFlags).toEqual(['a-flag', 'z-flag']);
  });

  it('rejects malformed, sparse, duplicate, conflicting-target, and oversized inputs', () => {
    const expectInvalid = (value: unknown) => {
      expect(() => findBrowserFlagDependencies(value as BrowserFlagDependencyInput)).toThrow(
        'invalid normalized input',
      );
    };

    expectInvalid(null);
    expectInvalid({});
    expectInvalid({ before: makeSnapshot(), after: { ...makeSnapshot(), complete: 'yes' } });
    expectInvalid({
      before: makeSnapshot({ usages: [usage('u1', 'css-grid'), usage('u1', 'css-grid')] }),
      after: makeSnapshot(),
    });
    expectInvalid({
      before: makeSnapshot({
        targets: [target('chrome', '120', ['flag-a']), target('chrome', '120', ['flag-b'])],
      }),
      after: makeSnapshot(),
    });
    expectInvalid({
      before: makeSnapshot({
        usages: [usage('u1', 'css-grid', { ...baseSource, path: '../escape.ts' })],
      }),
      after: makeSnapshot(),
    });
    expectInvalid({
      before: makeSnapshot({
        usages: [usage('u1', 'css-grid', { ...baseSource, line: 0 })],
      }),
      after: makeSnapshot(),
    });
    expectInvalid({
      before: makeSnapshot({
        targets: [
          target(
            'chrome',
            '120',
            Array.from({ length: 33 }, (_, i) => `flag-${i}`),
          ),
        ],
      }),
      after: makeSnapshot(),
    });
    expectInvalid({
      before: makeSnapshot({
        expectedTableRevision: 'invalid revision with spaces',
      }),
      after: makeSnapshot(),
    });

    const sparse: IdentifiedFeatureUsage[] = [];
    sparse[1] = usage('u1', 'css-grid');
    expectInvalid({ before: makeSnapshot({ usages: sparse }), after: makeSnapshot() });

    const tooManyUsages = Array.from({ length: 1001 }, (_, i) => usage(`u${i}`, 'css-grid'));
    expectInvalid({ before: makeSnapshot({ usages: tooManyUsages }), after: makeSnapshot() });

    const tooManyPairs = Array.from({ length: 200 }, (_, i) => usage(`u${i}`, 'css-grid'));
    const fiftyOneTargets = Array.from({ length: 51 }, (_, i) => target('chrome', `v${i}`));
    expectInvalid({
      before: makeSnapshot({ usages: tooManyPairs, targets: fiftyOneTargets }),
      after: makeSnapshot(),
    });
  });

  it('rejects empty target arrays only as indeterminate missing-targets when usages exist', () => {
    const result = findBrowserFlagDependencies(
      makeInput({
        after: makeSnapshot({
          targets: [],
        }),
      }),
    );

    expect(result.indeterminate).toHaveLength(1);
    expect(result.indeterminate[0]).toMatchObject({
      id: 'u1',
      target: null,
      afterState: 'unknown',
      reason: 'missing-targets',
    });
  });
});

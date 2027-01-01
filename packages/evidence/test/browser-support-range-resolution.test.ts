import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_RANGE_RESOLUTION_VERSION,
  resolveBrowserSupportRanges,
} from '../src/browser-support-range-resolution.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';

const source = { repository: 'repo', revision: 'rev-1', path: 'src/app.css', line: 42 };
const usage = { feature: 'css.grid', source };

const run = (value: unknown) => resolveBrowserSupportRanges(value as never);

describe('browser support range resolution', () => {
  it('matches a target inside a grouped release range and preserves both inclusive boundaries', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'safari', version: '15.1' },
        { browser: 'safari', version: '15.2' },
        { browser: 'safari', version: '15.3' },
        { browser: 'safari', version: '15.4' },
        { browser: 'safari', version: '15.5' },
      ],
      table: {
        revision: 'caniuse-lite-1',
        entries: [
          {
            feature: 'css.grid',
            browser: 'safari',
            versionRange: '15.2-15.4',
            support: 'supported',
          },
        ],
      },
    });

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_SUPPORT_RANGE_RESOLUTION_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'caniuse-lite-1',
      evidenceLevel: 'static_tool',
    });

    expect(result.diagnostics).toEqual([
      {
        feature: 'css.grid',
        source,
        target: { browser: 'safari', version: '15.1' },
        status: 'unknown',
        reason: 'missing-entry',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'safari', version: '15.2' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'safari', version: '15.3' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'safari', version: '15.4' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'safari', version: '15.5' },
        status: 'unknown',
        reason: 'missing-entry',
        flags: [],
      },
    ]);
  });

  it('compares dotted numeric minor versions 9 and 10 numerically rather than lexicographically', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'ios_saf', version: '16.8' },
        { browser: 'ios_saf', version: '16.9' },
        { browser: 'ios_saf', version: '16.10' },
        { browser: 'ios_saf', version: '16.11' },
      ],
      table: {
        revision: 'caniuse-lite-2',
        entries: [
          {
            feature: 'css.grid',
            browser: 'ios_saf',
            versionRange: '16.9',
            support: 'unsupported',
          },
          {
            feature: 'css.grid',
            browser: 'ios_saf',
            versionRange: '16.10-16.11',
            support: 'supported',
          },
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        feature: 'css.grid',
        source,
        target: { browser: 'ios_saf', version: '16.8' },
        status: 'unknown',
        reason: 'missing-entry',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'ios_saf', version: '16.9' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'ios_saf', version: '16.10' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'ios_saf', version: '16.11' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
    ]);
  });

  it('matches minor versions 9 and 10 inside an inclusive dotted range without approximating outside rows', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'and_chr', version: '1.9' },
        { browser: 'and_chr', version: '1.10' },
        { browser: 'and_chr', version: '1.10.0' },
        { browser: 'and_chr', version: '1.11' },
      ],
      table: {
        revision: 'caniuse-lite-3',
        entries: [
          {
            feature: 'css.grid',
            browser: 'and_chr',
            versionRange: '1.9-1.10',
            support: 'partial',
          },
        ],
      },
    });

    expect(result.diagnostics).toMatchObject([
      {
        target: { browser: 'and_chr', version: '1.9' },
        status: 'partial',
        reason: 'table-partial',
      },
      {
        target: { browser: 'and_chr', version: '1.10' },
        status: 'partial',
        reason: 'table-partial',
      },
      {
        target: { browser: 'and_chr', version: '1.10.0' },
        status: 'partial',
        reason: 'table-partial',
      },
      {
        target: { browser: 'and_chr', version: '1.11' },
        status: 'unknown',
        reason: 'missing-entry',
      },
    ]);
  });

  it('returns uncertainty for overlapping conflicting ranges and keeps equivalent overlapping ranges', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'chrome', version: '120' },
        { browser: 'chrome', version: '121' },
        { browser: 'chrome', version: '122' },
        { browser: 'chrome', version: '123' },
      ],
      table: {
        revision: 'caniuse-lite-4',
        entries: [
          {
            feature: 'css.grid',
            browser: 'chrome',
            versionRange: '120-121',
            support: 'supported',
          },
          {
            feature: 'css.grid',
            browser: 'chrome',
            versionRange: '121-122',
            support: 'partial',
          },
          {
            feature: 'css.grid',
            browser: 'chrome',
            versionRange: '123',
            support: 'supported',
          },
          {
            feature: 'css.grid',
            browser: 'chrome',
            versionRange: '122-123',
            support: 'partial',
          },
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        feature: 'css.grid',
        source,
        target: { browser: 'chrome', version: '120' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'chrome', version: '121' },
        status: 'unknown',
        reason: 'conflicting-entries',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'chrome', version: '122' },
        status: 'partial',
        reason: 'table-partial',
        flags: [],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'chrome', version: '123' },
        status: 'unknown',
        reason: 'conflicting-entries',
        flags: [],
      },
    ]);
  });

  it('preserves source flags and promotes flagged supported rows to partial support', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'firefox', version: '115' },
        { browser: 'firefox', version: '116' },
      ],
      table: {
        revision: 'caniuse-lite-5',
        entries: [
          {
            feature: 'css.grid',
            browser: 'firefox',
            versionRange: '114-115',
            support: 'supported',
            flags: ['prefix-moz', 'flag-layout'],
          },
          {
            feature: 'css.grid',
            browser: 'firefox',
            versionRange: '116',
            support: 'partial',
            flags: ['prefix-moz'],
          },
        ],
      },
    });

    expect(result.diagnostics).toEqual([
      {
        feature: 'css.grid',
        source,
        target: { browser: 'firefox', version: '115' },
        status: 'partial',
        reason: 'support-flags',
        flags: ['flag-layout', 'prefix-moz'],
      },
      {
        feature: 'css.grid',
        source,
        target: { browser: 'firefox', version: '116' },
        status: 'partial',
        reason: 'table-partial',
        flags: ['prefix-moz'],
      },
    ]);
  });

  it('returns uncertainty for preview labels, mismatched browser identities, and missing data', () => {
    const result = run({
      usages: [usage],
      targets: [
        { browser: 'safari', version: 'TP' },
        { browser: 'Safari', version: '15.2' },
        { browser: 'safari', version: '15.2-beta' },
      ],
      table: {
        revision: 'caniuse-lite-6',
        entries: [
          {
            feature: 'css.grid',
            browser: 'safari',
            versionRange: 'TP',
            support: 'supported',
          },
          {
            feature: 'css.grid',
            browser: 'safari',
            versionRange: '15.2-15.4',
            support: 'supported',
          },
        ],
      },
    });

    expect(result.diagnostics).toMatchObject([
      { target: { browser: 'safari', version: 'TP' }, status: 'unknown', reason: 'missing-entry' },
      {
        target: { browser: 'Safari', version: '15.2' },
        status: 'unknown',
        reason: 'missing-entry',
      },
      {
        target: { browser: 'safari', version: '15.2-beta' },
        status: 'unknown',
        reason: 'missing-entry',
      },
    ]);

    const noTable = run({
      usages: [usage],
      targets: [{ browser: 'safari', version: '15.2' }],
    });
    expect(noTable.provenance.tableRevision).toBeNull();
    expect(noTable.diagnostics).toMatchObject([
      {
        target: { browser: 'safari', version: '15.2' },
        status: 'unknown',
        reason: 'missing-table',
      },
    ]);

    const noRevision = run({
      usages: [usage],
      targets: [{ browser: 'safari', version: '15.2' }],
      table: {
        entries: [
          {
            feature: 'css.grid',
            browser: 'safari',
            versionRange: '15.2',
            support: 'supported',
          },
        ],
      },
    });
    expect(noRevision.provenance.tableRevision).toBeNull();
    expect(noRevision.diagnostics).toMatchObject([
      {
        target: { browser: 'safari', version: '15.2' },
        status: 'unknown',
        reason: 'missing-table-revision',
      },
    ]);
  });

  it('rejects malformed, inverted, and oversized inventories without approximations', () => {
    expect(() =>
      run({
        usages: [usage],
        targets: [{ browser: 'safari', version: '15.2' }],
        table: {
          revision: 'caniuse-lite-7',
          entries: [
            {
              feature: 'css.grid',
              browser: 'safari',
              versionRange: '15.4-15.2',
              support: 'supported',
            },
          ],
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        usages: Array(1001).fill(usage),
        targets: [{ browser: 'safari', version: '15.2' }],
        table: { revision: 'r1', entries: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        usages: [usage],
        targets: Array(1001).fill({ browser: 'safari', version: '15.2' }),
        table: { revision: 'r1', entries: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        usages: [usage],
        targets: [{ browser: 'safari', version: '15.2' }],
        table: {
          revision: 'r1',
          entries: Array(1001).fill({
            feature: 'css.grid',
            browser: 'safari',
            versionRange: '15.2',
            support: 'supported',
          }),
        },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        usages: Array(101).fill(usage),
        targets: Array(100).fill({ browser: 'safari', version: '15.2' }),
        table: { revision: 'r1', entries: [] },
      }),
    ).toThrow('invalid normalized input');
  });

  it('keeps diagnostics tied to distinct feature usage locations with static_tool evidence', () => {
    const secondSource = { repository: 'repo', revision: 'rev-1', path: 'src/modal.css', line: 88 };
    const result = run({
      usages: [
        { feature: 'css.grid', source },
        { feature: 'css.grid', source: secondSource },
      ],
      targets: [{ browser: 'edge', version: '120' }],
      table: {
        revision: 'caniuse-lite-8',
        entries: [
          {
            feature: 'css.grid',
            browser: 'edge',
            versionRange: '119-121',
            support: 'supported',
          },
        ],
      },
    });

    expect(result.provenance.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        feature: 'css.grid',
        source,
        target: { browser: 'edge', version: '120' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
      {
        feature: 'css.grid',
        source: secondSource,
        target: { browser: 'edge', version: '120' },
        status: 'supported',
        reason: 'table-supported',
        flags: [],
      },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import {
  BROWSER_SUPPORT_REGRESSIONS_VERSION,
  findBrowserSupportRegressions,
} from '../src/browser-support-regressions.js';
import { BROWSER_SUPPORT_CHECK_VERSION } from '../src/browser-support-check.js';

const baseSource = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'rev-base',
  path,
  line,
});

const headSource = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'rev-head',
  path,
  line,
});

const targets = [
  { browser: 'alpha', version: '1.0' },
  { browser: 'beta', version: '2' },
  { browser: 'gamma', version: '3' },
  { browser: 'delta', version: '4' },
];

const table = {
  revision: 'caniuse-pin-1',
  entries: [
    { feature: 'css.grid', ...targets[0]!, support: 'supported' as const },
    { feature: 'css.grid', ...targets[1]!, support: 'unsupported' as const },
    { feature: 'css.grid', ...targets[2]!, support: 'partial' as const },
    { feature: 'css.subgrid', ...targets[0]!, support: 'unsupported' as const },
    {
      feature: 'css.has',
      ...targets[0]!,
      support: 'supported' as const,
      flags: ['experimental-flag'],
    },
  ],
};

const run = (value: unknown) => findBrowserSupportRegressions(value as never);

describe('browser support regressions', () => {
  it('separates moved unchanged incompatibilities from newly used incompatible features and preserves head locations', () => {
    const input = {
      before: {
        complete: true,
        usages: [
          { id: 'occ-grid', feature: 'css.grid', source: baseSource('src/layout.css', 10) },
          { id: 'occ-has', feature: 'css.has', source: baseSource('src/card.css', 5) },
        ],
      },
      after: {
        complete: true,
        usages: [
          { id: 'occ-grid', feature: 'css.grid', source: headSource('src/layout.css', 42) },
          { id: 'occ-subgrid', feature: 'css.subgrid', source: headSource('src/grid.css', 7) },
          { id: 'occ-has', feature: 'css.has', source: headSource('src/card.css', 19) },
        ],
      },
      targets,
      table,
    };
    const snapshot = structuredClone(input);

    const result = run(input);

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_SUPPORT_REGRESSIONS_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: 'caniuse-pin-1',
      evidenceLevel: 'static_tool',
    });
    expect(result.inventoryComplete).toEqual({ before: true, after: true });
    expect(result.absenceClaimAllowed).toBe(false);

    expect(result.unchangedIncompatibilities).toEqual([
      {
        id: 'occ-grid',
        feature: 'css.grid',
        source: headSource('src/layout.css', 42),
        target: { browser: 'beta', version: '2' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
        change: 'unchanged',
      },
    ]);

    expect(result.newIncompatibilities).toEqual([
      {
        id: 'occ-subgrid',
        feature: 'css.subgrid',
        source: headSource('src/grid.css', 7),
        target: { browser: 'alpha', version: '1.0' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
        change: 'new',
      },
    ]);

    expect(result.indeterminateIncompatibilities).toEqual([]);

    expect(result.partial).toEqual([
      {
        id: 'occ-grid',
        feature: 'css.grid',
        source: headSource('src/layout.css', 42),
        target: { browser: 'gamma', version: '3' },
        status: 'partial',
        reason: 'table-partial',
        flags: [],
        change: 'unchanged',
      },
      {
        id: 'occ-has',
        feature: 'css.has',
        source: headSource('src/card.css', 19),
        target: { browser: 'alpha', version: '1.0' },
        status: 'partial',
        reason: 'support-flags',
        flags: ['experimental-flag'],
        change: 'unchanged',
      },
    ]);

    expect(result.unknown).toHaveLength(7);
    expect(result.unknown.every((entry) => entry.reason === 'missing-entry')).toBe(true);
    expect(input).toEqual(snapshot);
  });

  it('treats same caller ID with a different feature as a newly used feature', () => {
    const result = run({
      before: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: baseSource('src/a.css', 1) }],
      },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.subgrid', source: headSource('src/a.css', 1) }],
      },
      targets: [targets[0]],
      table,
    });

    expect(result.unchangedIncompatibilities).toEqual([]);
    expect(result.newIncompatibilities).toEqual([
      {
        id: 'occ-1',
        feature: 'css.subgrid',
        source: headSource('src/a.css', 1),
        target: { browser: 'alpha', version: '1.0' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
        change: 'new',
      },
    ]);
  });

  it('matches browser versions exactly without numeric coercion', () => {
    const result = run({
      before: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: baseSource('src/a.css', 1) }],
      },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: headSource('src/a.css', 2) }],
      },
      targets: [{ browser: 'alpha', version: '1' }],
      table,
    });

    expect(result.newIncompatibilities).toEqual([]);
    expect(result.unchangedIncompatibilities).toEqual([]);
    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.unknown).toEqual([
      {
        id: 'occ-1',
        feature: 'css.grid',
        source: headSource('src/a.css', 2),
        target: { browser: 'alpha', version: '1' },
        status: 'unknown',
        reason: 'missing-entry',
        flags: [],
        change: 'unchanged',
      },
    ]);
  });

  it('keeps conflicting table entries visible as unknown and disallows absence claims', () => {
    const conflictingTable = {
      revision: 'conflict-1',
      entries: [
        { feature: 'css.grid', ...targets[0]!, support: 'supported' as const },
        { feature: 'css.grid', ...targets[0]!, support: 'unsupported' as const },
      ],
    };

    const result = run({
      before: { complete: true, usages: [] },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: headSource('src/a.css', 3) }],
      },
      targets: [targets[0]],
      table: conflictingTable,
    });

    expect(result.newIncompatibilities).toEqual([]);
    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.unknown).toEqual([
      {
        id: 'occ-1',
        feature: 'css.grid',
        source: headSource('src/a.css', 3),
        target: { browser: 'alpha', version: '1.0' },
        status: 'unknown',
        reason: 'conflicting-entries',
        flags: [],
        change: 'new',
      },
    ]);
  });

  it('keeps missing table and missing table revision visible as unknown', () => {
    const missingRevision = run({
      before: { complete: true, usages: [] },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: headSource('src/a.css', 1) }],
      },
      targets: [targets[0]],
      table: { entries: table.entries },
    });

    expect(missingRevision.provenance).toEqual({
      validatorVersion: BROWSER_SUPPORT_REGRESSIONS_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: null,
      evidenceLevel: 'static_tool',
    });
    expect(missingRevision.absenceClaimAllowed).toBe(false);
    expect(missingRevision.unknown).toHaveLength(1);
    expect(missingRevision.unknown[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-table-revision',
      change: 'new',
    });

    const missingTable = run({
      before: { complete: true, usages: [] },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: headSource('src/a.css', 1) }],
      },
      targets: [targets[0]],
      table: undefined,
    });

    expect(missingTable.absenceClaimAllowed).toBe(false);
    expect(missingTable.unknown[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-table',
      change: 'new',
    });
  });

  it('requires explicit inventory completeness for absence claims and new classifications', () => {
    const incompleteBefore = run({
      before: { complete: false, usages: [] },
      after: {
        complete: true,
        usages: [{ id: 'occ-subgrid', feature: 'css.subgrid', source: headSource('src/a.css', 4) }],
      },
      targets: [targets[0]],
      table,
    });

    expect(incompleteBefore.inventoryComplete).toEqual({ before: false, after: true });
    expect(incompleteBefore.absenceClaimAllowed).toBe(false);
    expect(incompleteBefore.newIncompatibilities).toEqual([]);
    expect(incompleteBefore.indeterminateIncompatibilities).toEqual([
      {
        id: 'occ-subgrid',
        feature: 'css.subgrid',
        source: headSource('src/a.css', 4),
        target: { browser: 'alpha', version: '1.0' },
        status: 'unsupported',
        reason: 'table-unsupported',
        flags: [],
        change: 'indeterminate',
      },
    ]);

    const incompleteAfter = run({
      before: { complete: true, usages: [] },
      after: { complete: false, usages: [] },
      targets: [targets[0]],
      table,
    });

    expect(incompleteAfter.inventoryComplete).toEqual({ before: true, after: false });
    expect(incompleteAfter.absenceClaimAllowed).toBe(false);

    const completeClean = run({
      before: {
        complete: true,
        usages: [{ id: 'occ-grid', feature: 'css.grid', source: baseSource('src/a.css', 1) }],
      },
      after: {
        complete: true,
        usages: [{ id: 'occ-grid', feature: 'css.grid', source: headSource('src/a.css', 2) }],
      },
      targets: [targets[0]],
      table,
    });

    expect(completeClean.absenceClaimAllowed).toBe(true);
    expect(completeClean.newIncompatibilities).toEqual([]);
    expect(completeClean.unchangedIncompatibilities).toEqual([]);
    expect(completeClean.partial).toEqual([]);
    expect(completeClean.unknown).toEqual([]);
  });

  it('keeps missing targets visible as unknown and disallows absence claims', () => {
    const result = run({
      before: { complete: true, usages: [] },
      after: {
        complete: true,
        usages: [{ id: 'occ-1', feature: 'css.grid', source: headSource('src/a.css', 1) }],
      },
      targets: [],
      table,
    });

    expect(result.absenceClaimAllowed).toBe(false);
    expect(result.unknown).toEqual([
      {
        id: 'occ-1',
        feature: 'css.grid',
        source: headSource('src/a.css', 1),
        target: null,
        status: 'unknown',
        reason: 'missing-targets',
        flags: [],
        change: 'new',
      },
    ]);
  });

  it('rejects duplicate occurrence IDs within a revision and malformed inputs', () => {
    expect(() =>
      run({
        before: {
          complete: true,
          usages: [
            { id: 'dup-id', feature: 'css.grid', source: baseSource('src/a.css', 1) },
            { id: 'dup-id', feature: 'css.subgrid', source: baseSource('src/b.css', 2) },
          ],
        },
        after: { complete: true, usages: [] },
        targets: [targets[0]],
        table,
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        before: { complete: true, usages: [] },
        after: {
          complete: true,
          usages: [
            { id: 'dup-id', feature: 'css.grid', source: headSource('src/a.css', 1) },
            { id: 'dup-id', feature: 'css.grid', source: headSource('src/a.css', 2) },
          ],
        },
        targets: [targets[0]],
        table,
      }),
    ).toThrow('invalid normalized input');

    for (const invalid of [
      null,
      {},
      { before: { usages: [] }, after: { complete: true, usages: [] }, targets, table },
      {
        before: { complete: 'yes', usages: [] },
        after: { complete: true, usages: [] },
        targets,
        table,
      },
      {
        before: { complete: true, usages: new Array(1) },
        after: { complete: true, usages: [] },
        targets,
        table,
      },
      {
        before: {
          complete: true,
          usages: [{ id: '../bad', feature: 'css.grid', source: baseSource('src/a.css', 1) }],
        },
        after: { complete: true, usages: [] },
        targets,
        table,
      },
    ]) {
      expect(() => run(invalid)).toThrow('invalid normalized input');
    }
  });

  it('does not echo extra fields from caller input', () => {
    const result = run({
      before: { complete: true, usages: [] },
      after: {
        complete: true,
        usages: [
          {
            id: 'occ-1',
            feature: 'css.subgrid',
            extra: 'secret-value',
            source: { ...headSource('src/a.css', 1), note: 'private-note' },
          },
        ],
      },
      targets: [targets[0]],
      table,
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-value');
    expect(serialized).not.toContain('private-note');
  });
});

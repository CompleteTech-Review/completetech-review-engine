import { describe, expect, it } from 'vitest';
import {
  compareLockHoldSuspensions,
  LOCK_HOLD_SUSPENSION_VERSION,
  type LockDescriptor,
  type LockHoldSuspensionSite,
} from '../src/lock-hold-suspension.js';

const location = (file: string, line: number, column = 1) => ({ file, line, column });

const lock = (
  lockId: string,
  shared = true,
  semantics: LockDescriptor['semantics'] = 'blocking',
): LockDescriptor => ({ lockId, shared, semantics });

const site = (
  criticalSectionId: string,
  siteId: string,
  heldLocks: string[],
  overrides: Partial<LockHoldSuspensionSite> = {},
): LockHoldSuspensionSite => ({
  criticalSectionId,
  siteId,
  heldLocks,
  lockSetComplete: true,
  location: location(`${siteId}.ts`, 10),
  ...overrides,
});

const compare = (
  beforeLocks: LockDescriptor[],
  beforeSuspensions: LockHoldSuspensionSite[],
  afterLocks: LockDescriptor[],
  afterSuspensions: LockHoldSuspensionSite[],
) =>
  compareLockHoldSuspensions({
    before: { complete: true, locks: beforeLocks, suspensions: beforeSuspensions },
    after: { complete: true, locks: afterLocks, suspensions: afterSuspensions },
  });

describe('offline lock-hold suspension comparison', () => {
  it('reports a newly introduced suspension while holding a shared blocking lock', () => {
    const result = compare(
      [lock('mutex-a')],
      [],
      [lock('mutex-a')],
      [site('cs-1', 'await-io', ['mutex-a'], { location: location('src/worker.ts', 42, 5) })],
    );

    expect(result.checkerVersion).toBe(LOCK_HOLD_SUSPENSION_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        criticalSectionId: 'cs-1',
        siteId: 'await-io',
        lockId: 'mutex-a',
        location: location('src/worker.ts', 42, 5),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores a lock released before awaiting', () => {
    const result = compare(
      [lock('mutex-a')],
      [site('cs-1', 'await-io', ['mutex-a'])],
      [lock('mutex-a')],
      [site('cs-1', 'await-io', [])],
    );

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores unrelated non-shared and async-aware locks', () => {
    const result = compare(
      [lock('local-lock', false, 'blocking'), lock('async-lock', true, 'async-aware')],
      [],
      [lock('local-lock', false, 'blocking'), lock('async-lock', true, 'async-aware')],
      [site('cs-1', 'await-io', ['local-lock', 'async-lock'])],
    );

    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores a retained existing suspension under the same shared blocking lock', () => {
    const result = compare(
      [lock('mutex-a'), lock('mutex-b')],
      [site('cs-1', 'await-io', ['mutex-a'])],
      [lock('mutex-a'), lock('mutex-b')],
      [site('cs-1', 'await-io', ['mutex-a', 'mutex-b'])],
    );

    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        criticalSectionId: 'cs-1',
        siteId: 'await-io',
        lockId: 'mutex-b',
        location: location('await-io.ts', 10),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('tracks repeated suspension sites across different critical sections independently', () => {
    const result = compare(
      [lock('mutex-a')],
      [site('cs-1', 'shared-helper-await', ['mutex-a'])],
      [lock('mutex-a')],
      [
        site('cs-1', 'shared-helper-await', ['mutex-a']),
        site('cs-2', 'shared-helper-await', ['mutex-a']),
      ],
    );

    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toEqual([
      {
        criticalSectionId: 'cs-2',
        siteId: 'shared-helper-await',
        lockId: 'mutex-a',
        location: location('shared-helper-await.ts', 10),
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces identical output regardless of observation order', () => {
    const first = compare(
      [lock('lock-b'), lock('lock-a')],
      [site('cs-2', 's-1', ['lock-b'])],
      [lock('lock-b'), lock('lock-a')],
      [site('cs-2', 's-2', ['lock-b', 'lock-a']), site('cs-1', 's-1', ['lock-b', 'lock-a'])],
    );
    const second = compare(
      [lock('lock-a'), lock('lock-b')],
      [site('cs-2', 's-1', ['lock-b'])],
      [lock('lock-a'), lock('lock-b')],
      [site('cs-1', 's-1', ['lock-a', 'lock-b']), site('cs-2', 's-2', ['lock-a', 'lock-b'])],
    );

    expect(first).toEqual(second);
    expect(first.findings.map((f) => [f.criticalSectionId, f.siteId, f.lockId])).toEqual([
      ['cs-1', 's-1', 'lock-a'],
      ['cs-1', 's-1', 'lock-b'],
      ['cs-2', 's-2', 'lock-a'],
      ['cs-2', 's-2', 'lock-b'],
    ]);
  });

  it('keeps incomplete snapshots, incomplete lock sets, and unknown semantics inconclusive', () => {
    const incomplete = compareLockHoldSuspensions({
      before: { complete: false, locks: [lock('mutex-a')], suspensions: [] },
      after: {
        complete: true,
        locks: [lock('mutex-a')],
        suspensions: [site('cs-1', 'await-io', ['mutex-a'])],
      },
    });
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.inconclusive).toEqual([{ reason: 'incomplete-snapshot' }]);

    const unknownCoverage = compare(
      [lock('mutex-a')],
      [],
      [lock('mutex-a')],
      [site('cs-1', 'await-io', ['mutex-a'], { lockSetComplete: false })],
    );
    expect(unknownCoverage.findings).toEqual([]);
    expect(unknownCoverage.inconclusive).toEqual([
      { criticalSectionId: 'cs-1', siteId: 'await-io', reason: 'unknown-lock-coverage' },
    ]);

    const unknownBeforeCoverage = compare(
      [lock('mutex-a')],
      [site('cs-1', 'await-io', [], { lockSetComplete: false })],
      [lock('mutex-a')],
      [site('cs-1', 'await-io', ['mutex-a'])],
    );
    expect(unknownBeforeCoverage.findings).toEqual([]);
    expect(unknownBeforeCoverage.inconclusive).toEqual([
      { criticalSectionId: 'cs-1', siteId: 'await-io', reason: 'unknown-lock-coverage' },
    ]);

    const unknownSemantics = compare(
      [lock('mutex-a', true, 'unknown')],
      [],
      [lock('mutex-a', true, 'unknown')],
      [site('cs-1', 'await-io', ['mutex-a'])],
    );
    expect(unknownSemantics.findings).toEqual([]);
    expect(unknownSemantics.inconclusive).toEqual([
      {
        criticalSectionId: 'cs-1',
        siteId: 'await-io',
        lockId: 'mutex-a',
        reason: 'unknown-lock-semantics',
      },
    ]);

    const missingDescriptor = compare([], [], [], [site('cs-1', 'await-io', ['mutex-a'])]);
    expect(missingDescriptor.findings).toEqual([]);
    expect(missingDescriptor.inconclusive).toEqual([
      {
        criticalSectionId: 'cs-1',
        siteId: 'await-io',
        lockId: 'mutex-a',
        reason: 'missing-lock-descriptor',
      },
    ]);

    const changedSemantics = compare(
      [lock('mutex-a', true, 'async-aware')],
      [site('cs-1', 'await-io', ['mutex-a'])],
      [lock('mutex-a', true, 'blocking')],
      [site('cs-1', 'await-io', ['mutex-a'])],
    );
    expect(changedSemantics.findings).toEqual([]);
    expect(changedSemantics.inconclusive).toEqual([
      {
        criticalSectionId: 'cs-1',
        siteId: 'await-io',
        lockId: 'mutex-a',
        reason: 'changed-lock-semantics',
      },
    ]);
  });

  it('rejects duplicate sites in the same critical section and enforces bounded pair expansion', () => {
    expect(() =>
      compare(
        [lock('mutex-a')],
        [],
        [lock('mutex-a')],
        [site('cs-1', 'dup', ['mutex-a']), site('cs-1', 'dup', ['mutex-a'])],
      ),
    ).toThrow('invalid normalized input');

    const lockNames = Array.from({ length: 50 }, (_, index) => `lock-${index}`);
    const locks = lockNames.map((name) => lock(name));
    const suspensions = Array.from({ length: 401 }, (_, index) =>
      site(`cs-${index}`, `site-${index}`, lockNames),
    );
    expect(() => compare(locks, [], locks, suspensions)).toThrow('invalid normalized input');
  });
});

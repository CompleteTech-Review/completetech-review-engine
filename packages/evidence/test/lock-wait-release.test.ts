import { describe, expect, it } from 'vitest';
import { compareLockWaitRelease, type LockWaitSite } from '../src/lock-wait-release.js';

const wait = (overrides: Partial<LockWaitSite> = {}): LockWaitSite => ({
  siteId: 'wait-1',
  conditionId: 'condition:ready',
  requiredLock: 'lock:queue',
  actor: 'worker-a',
  heldLocks: ['lock:queue'],
  heldLocksComplete: true,
  location: { path: 'src/worker.ts', line: 12 },
  ...overrides,
});
const compare = (before: LockWaitSite[], after: LockWaitSite[]) =>
  compareLockWaitRelease({
    before: { complete: true, sites: before },
    after: { complete: true, sites: after },
  });

describe('RaceWatch condition wait lock release', () => {
  it('reports a stable wait site that loses its associated lock', () => {
    expect(
      compare([wait()], [wait({ heldLocks: [], location: { path: 'src/worker.ts', line: 14 } })]),
    ).toMatchObject({
      evidenceLevel: 'model_inferred',
      findings: [
        {
          siteId: 'wait-1',
          conditionId: 'condition:ready',
          requiredLock: 'lock:queue',
          actor: 'worker-a',
          location: { path: 'src/worker.ts', line: 14 },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not report a different held lock or an unchanged guarded wait', () => {
    expect(compare([wait()], [wait({ heldLocks: ['lock:other'] })]).findings).toHaveLength(1);
    expect(compare([wait()], [wait({ heldLocks: ['lock:queue', 'lock:other'] })]).findings).toEqual(
      [],
    );
  });

  it('matches aliases already resolved to the same canonical lock identity', () => {
    expect(
      compare(
        [wait({ requiredLock: 'canonical:mutex', heldLocks: ['canonical:mutex'] })],
        [wait({ requiredLock: 'canonical:mutex', heldLocks: [] })],
      ),
    ).toMatchObject({ findings: [{ requiredLock: 'canonical:mutex' }] });
  });

  it('keeps a changed binding distinct from lost acquisition', () => {
    expect(
      compare([wait()], [wait({ requiredLock: 'lock:other', heldLocks: ['lock:other'] })]),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'changed-binding', siteId: 'wait-1' }],
    });
  });

  it('does not pair unrelated actors or newly introduced sites', () => {
    expect(
      compare([wait({ actor: 'actor-before' })], [wait({ actor: 'actor-after', heldLocks: [] })]),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'changed-actor', siteId: 'wait-1' }],
    });
    expect(
      compare([wait()], [wait({ siteId: 'different-site', actor: 'actor-after', heldLocks: [] })]),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'new-site', siteId: 'different-site' }],
    });
  });

  it('suppresses conflicting duplicate site records', () => {
    expect(
      compare([wait()], [wait({ heldLocks: [] }), wait({ heldLocks: ['lock:elsewhere'] })]),
    ).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'conflicting-site-records', siteId: 'wait-1' }],
    });
  });

  it('deduplicates identical records and reports incomplete snapshots as inconclusive', () => {
    expect(
      compare([wait(), wait()], [wait({ heldLocks: [] }), wait({ heldLocks: [] })]).findings,
    ).toHaveLength(1);
    expect(
      compareLockWaitRelease({
        before: { complete: true, sites: [wait()] },
        after: { complete: false, sites: [wait({ heldLocks: [] })] },
      }),
    ).toMatchObject({ findings: [], diagnostics: [{ code: 'incomplete-snapshot' }] });
  });

  it('requires known held-lock sets and validates bounded normalized input', () => {
    expect(compare([wait()], [wait({ heldLocks: [], heldLocksComplete: false })])).toMatchObject({
      findings: [],
      diagnostics: [{ code: 'unknown-held-locks', siteId: 'wait-1' }],
    });
    expect(() => compare([wait({ location: { path: '../worker.ts', line: 1 } })], [])).toThrow();
    expect(() =>
      compare(
        Array.from({ length: 2001 }, (_, index) => wait({ siteId: `site-${index}` })),
        [],
      ),
    ).toThrow();
  });
});

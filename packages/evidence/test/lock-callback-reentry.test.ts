import { describe, expect, it } from 'vitest';
import { findLockCallbackReentry } from '../src/lock-callback-reentry.js';

const dispatch = (overrides: Record<string, unknown> = {}) => ({
  callbackCallSiteId: 'call:one',
  callbackName: 'onUpdate',
  targetResolution: 'resolved' as const,
  targetId: 'impl:handler',
  dispatch: 'synchronous' as const,
  lockId: 'lock:canonical-7',
  lockReentrant: false,
  releasedBeforeDispatch: false,
  location: { path: 'src/caller.ts', line: 12, column: 5 },
  ...overrides,
});

const acquisition = (overrides: Record<string, unknown> = {}) => ({
  callbackCallSiteId: 'call:one',
  targetId: 'impl:handler',
  lockId: 'lock:canonical-7',
  mode: 'blocking' as const,
  location: { path: 'src/callback.ts', line: 28, column: 9 },
  ...overrides,
});

describe('RaceWatch lock callback reentry', () => {
  it('reports bounded model inferred caller and callback locations for a same-lock blocking acquisition', () => {
    expect(
      findLockCallbackReentry({
        complete: true,
        dispatches: [dispatch()],
        acquisitions: [acquisition()],
      }),
    ).toMatchObject({
      evidenceLevel: 'model_inferred',
      findings: [
        {
          callbackCallSiteId: 'call:one',
          callbackName: 'onUpdate',
          targetId: 'impl:handler',
          lockId: 'lock:canonical-7',
          evidenceLevel: 'model_inferred',
          callerLocation: { path: 'src/caller.ts', line: 12, column: 5 },
          callbackLocation: { path: 'src/callback.ts', line: 28, column: 9 },
        },
      ],
    });
  });

  it('uses call-site identities when callbacks share a name', () => {
    const result = findLockCallbackReentry({
      complete: true,
      dispatches: [
        dispatch(),
        dispatch({
          callbackCallSiteId: 'call:two',
          location: { path: 'src/other.ts', line: 4, column: 1 },
        }),
      ],
      acquisitions: [
        acquisition({
          callbackCallSiteId: 'call:two',
          location: { path: 'src/other-handler.ts', line: 31, column: 2 },
        }),
      ],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      callbackCallSiteId: 'call:two',
      callbackName: 'onUpdate',
    });
  });

  it('excludes deferred dispatch, release before dispatch, try acquisition and reentrant locks', () => {
    for (const candidate of [
      { dispatch: dispatch({ dispatch: 'deferred' }), acquisition: acquisition() },
      { dispatch: dispatch({ releasedBeforeDispatch: true }), acquisition: acquisition() },
      { dispatch: dispatch({ lockReentrant: true }), acquisition: acquisition() },
      { dispatch: dispatch(), acquisition: acquisition({ mode: 'try' }) },
    ]) {
      expect(
        findLockCallbackReentry({
          complete: true,
          dispatches: [candidate.dispatch as ReturnType<typeof dispatch>],
          acquisitions: [candidate.acquisition as ReturnType<typeof acquisition>],
        }).findings,
      ).toEqual([]);
    }
  });

  it('marks unresolved and ambiguous targets inconclusive and does not correlate them', () => {
    const result = findLockCallbackReentry({
      complete: true,
      dispatches: [
        dispatch({
          callbackCallSiteId: 'call:unknown',
          targetResolution: 'unresolved',
          targetId: undefined,
        }),
        dispatch({
          callbackCallSiteId: 'call:many',
          targetResolution: 'ambiguous',
          targetId: undefined,
        }),
      ],
      acquisitions: [
        acquisition({ callbackCallSiteId: 'call:unknown' }),
        acquisition({ callbackCallSiteId: 'call:many' }),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([
      { callbackCallSiteId: 'call:many', reason: 'ambiguous-target' },
      { callbackCallSiteId: 'call:unknown', reason: 'unresolved-target' },
    ]);
  });

  it('deduplicates repeated observations and preserves an unchanged baseline', () => {
    const once = findLockCallbackReentry({
      complete: true,
      dispatches: [dispatch()],
      acquisitions: [acquisition()],
    });
    const repeated = findLockCallbackReentry({
      complete: true,
      dispatches: [dispatch(), dispatch()],
      acquisitions: [acquisition(), acquisition()],
    });
    expect(repeated).toEqual(once);
    expect(
      findLockCallbackReentry({ complete: true, dispatches: [], acquisitions: [] }),
    ).toMatchObject({
      findings: [],
      summary: 'Complete lock callback inventory contains no observed blocking reentry witness.',
    });
  });

  it('rejects malformed locations and oversized input', () => {
    expect(() =>
      findLockCallbackReentry({
        complete: true,
        dispatches: [dispatch({ location: { path: '../caller.ts', line: 1, column: 1 } })],
        acquisitions: [],
      }),
    ).toThrow();
    expect(() =>
      findLockCallbackReentry({
        complete: true,
        dispatches: Array.from({ length: 2001 }, () => dispatch()),
        acquisitions: [],
      }),
    ).toThrow();
  });
});

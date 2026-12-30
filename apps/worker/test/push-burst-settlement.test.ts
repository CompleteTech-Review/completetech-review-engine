import { describe, expect, it, vi } from 'vitest';
import type { SupersededReservationResult } from '@ctr/db';
import {
  DEFAULT_SYNCHRONIZE_QUIET_MS,
  observeSynchronize,
  releaseSynchronize,
  type SynchronizeObservation,
  type SynchronizeState,
} from '../src/synchronize-window.js';
import {
  createSupersessionSettlement,
  type SupersessionConfirmation,
} from '../src/supersession-settlement.js';
import type { ModelCallRun } from '../src/supersede-model-calls.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function toRun(obs: SynchronizeObservation, runId: string): ModelCallRun {
  return {
    tenantId: obs.tenant,
    repositoryId: obs.repository,
    pullNumber: obs.pullRequest,
    runId,
    headSha: obs.head,
  };
}

function fakeAdapter(initialReservation: SupersededReservationResult) {
  const verify = vi.fn(async (binding: ModelCallRun): Promise<SupersessionConfirmation> => ({
    ...binding,
    outcome: 'cancelled',
    stale: true,
    usageComplete: true,
  }));
  const settle = vi.fn(async (): Promise<SupersededReservationResult[]> => [initialReservation]);
  return {
    verify,
    settle,
    coordinator: createSupersessionSettlement({ verify, settle }),
  };
}

describe('push burst across quiet window and supersession settlement', () => {
  it('releases only the latest head, drains the superseded run, retries inconclusive verification, and leaves an unrelated PR unaffected', async () => {
    const pr1Scope = { tenant: 'tenant-a', repository: 'repo-a', pullRequest: 1 };
    const pr2Scope = { tenant: 'tenant-a', repository: 'repo-a', pullRequest: 2 };
    const reservation: SupersededReservationResult = {
      reservationId: 'res-run-1',
      status: 'settled',
      settlementId: 'settle-run-1',
      action: 'settled',
    };
    const { verify, settle, coordinator } = fakeAdapter(reservation);

    const obs = (scope: typeof pr1Scope, order: number, head: string): SynchronizeObservation => ({
      ...scope,
      order,
      head,
    });

    const oldRun = toRun(obs(pr1Scope, 1, 'sha-1'), 'run-1');
    const unrelatedRun = toRun(obs(pr2Scope, 1, 'sha-other'), 'run-other');

    const oldCallDone = deferred<string>();
    const unrelatedCallDone = deferred<string>();
    let oldSignal!: AbortSignal;
    let unrelatedSignal!: AbortSignal;

    const oldCall = coordinator.execute(oldRun, (signal) => {
      oldSignal = signal;
      return oldCallDone.promise;
    });
    const unrelatedCall = coordinator.execute(unrelatedRun, (signal) => {
      unrelatedSignal = signal;
      return unrelatedCallDone.promise;
    });

    // Build a burst of synchronize events for PR #1 with explicit logical times.
    const t0 = 0;
    const pr1Initial = observeSynchronize(undefined, obs(pr1Scope, 1, 'sha-1'), t0);
    expect(pr1Initial.deadline).toBe(DEFAULT_SYNCHRONIZE_QUIET_MS);

    // Interleave an unrelated PR #2 observation.
    const pr2Initial = observeSynchronize(undefined, obs(pr2Scope, 1, 'sha-other'), 10_000);
    expect(pr2Initial.deadline).toBe(100_000);

    // Newer push on PR #1 moves the quiet-window deadline.
    const pr1Second = observeSynchronize(pr1Initial, obs(pr1Scope, 2, 'sha-2'), 20_000);
    expect(pr1Second.deadline).toBe(110_000);

    // Duplicate and out-of-order observations leave state and deadline unchanged.
    let pr1State: SynchronizeState = observeSynchronize(
      pr1Second,
      obs(pr1Scope, 2, 'sha-2'),
      30_000,
    );
    pr1State = observeSynchronize(pr1State, obs(pr1Scope, 1, 'sha-1'), 40_000);
    expect(pr1State).toBe(pr1Second);

    // Latest push extends the quiet window again.
    const pr1Latest = observeSynchronize(pr1State, obs(pr1Scope, 3, 'sha-3'), 50_000);
    expect(pr1Latest.deadline).toBe(140_000);

    // Additional duplicate and out-of-order observations keep the latest timer authoritative.
    pr1State = observeSynchronize(pr1Latest, obs(pr1Scope, 3, 'sha-3'), 60_000);
    pr1State = observeSynchronize(pr1State, obs(pr1Scope, 2, 'sha-2'), 60_000);
    expect(pr1State).toBe(pr1Latest);
    expect(() => observeSynchronize(pr1State, obs(pr1Scope, 3, 'sha-conflict'), 60_000)).toThrow(
      'Conflicting synchronize observation',
    );

    // Cross-scope isolation between PR #1 and PR #2.
    expect(() => observeSynchronize(pr2Initial, obs(pr1Scope, 4, 'sha-4'), 65_000)).toThrow(
      'Synchronize scope mismatch',
    );
    expect(releaseSynchronize(pr1State, pr2Initial, 140_000).run).toBeUndefined();

    // Older call is still pending and no verification or settlement has occurred during the burst.
    expect(oldSignal.aborted).toBe(false);
    expect(unrelatedSignal.aborted).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    // Collect every head released when stale, early, latest, and duplicate timers fire.
    const releasedHeads: SynchronizeObservation[] = [];
    for (const [timer, now] of [
      [pr1Initial, 90_000],
      [pr1Second, 110_000],
      [pr1Latest, 139_999],
      [pr1Latest, 140_000],
      [pr1Second, 140_001],
      [pr1Latest, 140_001],
    ] as const) {
      const result = releaseSynchronize(pr1State, timer, now);
      pr1State = result.state;
      if (result.run) releasedHeads.push(result.run);
    }

    expect(releasedHeads).toEqual([obs(pr1Scope, 3, 'sha-3')]);
    const latestRun = toRun(releasedHeads[0]!, 'run-3');

    // First verification attempt after drain is inconclusive.
    verify.mockResolvedValueOnce({
      ...oldRun,
      outcome: 'unknown',
      stale: true,
      usageComplete: true,
    });

    // Trigger supersession for the stale run and start the newly released latest run.
    const supersedeFirst = coordinator.supersede(oldRun);
    const supersedeDuplicate = coordinator.supersede(oldRun);
    const latestCallDone = deferred<string>();
    let latestSignal!: AbortSignal;
    const latestCall = coordinator.execute(latestRun, (signal) => {
      latestSignal = signal;
      return latestCallDone.promise;
    });

    // Cancellation signal is raised immediately, but settlement waits for the actual call to drain.
    expect(oldSignal.aborted).toBe(true);
    expect(latestSignal.aborted).toBe(false);
    expect(unrelatedSignal.aborted).toBe(false);
    expect(verify).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    // Drain the superseded provider call; its late value is discarded.
    oldCallDone.resolve('late-from-sha-1');
    await expect(oldCall).resolves.toEqual({ kind: 'discarded' });

    // Inconclusive verification leaves settlement pending without calling settle.
    expect(await supersedeFirst).toEqual({ kind: 'pending' });
    expect(await supersedeDuplicate).toEqual({ kind: 'pending' });
    expect(verify).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();

    // Concurrent retries revalidate once and settle exactly once for the superseded reservation.
    const [retryOne, retryTwo] = await Promise.all([
      coordinator.retry(oldRun),
      coordinator.retry(oldRun),
    ]);
    expect(retryOne).toEqual({ kind: 'settled', reservations: [reservation] });
    expect(retryTwo).toEqual({ kind: 'settled', reservations: [reservation] });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith({
      tenantId: oldRun.tenantId,
      runId: oldRun.runId,
      headSha: oldRun.headSha,
      usageComplete: true,
    });

    // Both the released latest head on PR #1 and the unrelated PR #2 complete unaffected.
    latestCallDone.resolve('result-sha-3');
    unrelatedCallDone.resolve('result-pr-2');
    await expect(latestCall).resolves.toEqual({ kind: 'accepted', value: 'result-sha-3' });
    await expect(unrelatedCall).resolves.toEqual({ kind: 'accepted', value: 'result-pr-2' });
    expect(coordinator.complete(latestRun)).toBe('completed');
    expect(coordinator.complete(unrelatedRun)).toBe('completed');
    expect(await coordinator.supersede(latestRun)).toEqual({ kind: 'completed' });
    expect(await coordinator.supersede(unrelatedRun)).toEqual({ kind: 'completed' });
    expect(settle).toHaveBeenCalledOnce();
  });

  it('keeps an unrelated PR releasable on its own schedule and waits for complete usage before settling', async () => {
    const pr1Scope = { tenant: 'tenant-a', repository: 'repo-a', pullRequest: 10 };
    const pr2Scope = { tenant: 'tenant-a', repository: 'repo-a', pullRequest: 11 };
    const reservation: SupersededReservationResult = {
      reservationId: 'res-run-10',
      status: 'settled',
      settlementId: 'settle-run-10',
      action: 'settled',
    };
    const { verify, settle, coordinator } = fakeAdapter(reservation);

    const pr1Obs1: SynchronizeObservation = { ...pr1Scope, order: 1, head: 'sha-10a' };
    const pr1Obs2: SynchronizeObservation = { ...pr1Scope, order: 2, head: 'sha-10b' };
    const pr2Obs1: SynchronizeObservation = { ...pr2Scope, order: 1, head: 'sha-11a' };

    const pr1Run1 = toRun(pr1Obs1, 'run-10a');
    const pr2Run1 = toRun(pr2Obs1, 'run-11a');

    const pr1CallDone = deferred<string>();
    const pr2CallDone = deferred<string>();
    const pr1Call = coordinator.execute(pr1Run1, () => pr1CallDone.promise);
    const pr2Call = coordinator.execute(pr2Run1, () => pr2CallDone.promise);

    // PR #2 reaches its quiet-window deadline before PR #1's burst settles.
    let pr1State = observeSynchronize(undefined, pr1Obs1, 0);
    const pr2State = observeSynchronize(undefined, pr2Obs1, 5_000);
    pr1State = observeSynchronize(pr1State, pr1Obs2, 40_000);

    const pr2Release = releaseSynchronize(pr2State, pr2State, 95_000);
    expect(pr2Release.run).toEqual(pr2Obs1);
    expect(releaseSynchronize(pr1State, pr1State, 95_000).run).toBeUndefined();

    // Release PR #1 after its own deadline.
    const pr1Release = releaseSynchronize(pr1State, pr1State, 130_000);
    expect(pr1Release.run).toEqual(pr1Obs2);

    // First verification sees incomplete usage; retry confirms complete usage and settles once.
    verify.mockResolvedValueOnce({
      ...pr1Run1,
      outcome: 'cancelled',
      stale: true,
      usageComplete: false,
    });

    const pendingSupersession = coordinator.supersede(pr1Run1);
    expect(verify).not.toHaveBeenCalled();

    pr1CallDone.resolve('late-10a');
    await expect(pr1Call).resolves.toEqual({ kind: 'discarded' });
    expect(await pendingSupersession).toEqual({ kind: 'pending' });
    expect(settle).not.toHaveBeenCalled();

    expect(await coordinator.retry(pr1Run1)).toEqual({
      kind: 'settled',
      reservations: [reservation],
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(settle).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith({
      tenantId: pr1Run1.tenantId,
      runId: pr1Run1.runId,
      headSha: pr1Run1.headSha,
      usageComplete: true,
    });

    // PR #2 finishes normally with no settlement call for its reservation.
    pr2CallDone.resolve('ok-11a');
    await expect(pr2Call).resolves.toEqual({ kind: 'accepted', value: 'ok-11a' });
    expect(coordinator.complete(pr2Run1)).toBe('completed');
    expect(settle).toHaveBeenCalledOnce();
  });
});

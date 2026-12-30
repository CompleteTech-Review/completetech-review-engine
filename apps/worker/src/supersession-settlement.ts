import {
  settleSupersededReservations,
  type SupersededReservationResult,
  type SupersededSettlementRequest,
  type TenantDatabase,
} from '@ctr/db';
import { createSupersedeModelCalls, type ModelCallRun } from './supersede-model-calls.js';

/** The trusted verifier must establish all fields from authoritative state after drain. */
export type SupersessionConfirmation = ModelCallRun & {
  outcome: 'cancelled' | 'completed' | 'unknown';
  stale: boolean;
  usageComplete: boolean;
};
export type SettlementResult =
  | { kind: 'completed' }
  | { kind: 'pending' }
  | { kind: 'settled'; reservations: SupersededReservationResult[] };
export type SupersessionSettlementAdapter = {
  verify(binding: ModelCallRun): Promise<SupersessionConfirmation>;
  settle(request: SupersededSettlementRequest): Promise<SupersededReservationResult[]>;
};

function copyResult(result: SettlementResult): SettlementResult {
  return result.kind === 'settled'
    ? {
        kind: 'settled',
        reservations: result.reservations.map((reservation) => ({ ...reservation })),
      }
    : { ...result };
}

function completeReceipt(value: unknown): value is SupersededReservationResult[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) return false;
    const row: unknown = value[index];
    if (row === null || typeof row !== 'object') return false;
    const reservation = row as Partial<SupersededReservationResult>;
    if (
      typeof reservation.reservationId !== 'string' ||
      reservation.reservationId.trim().length === 0 ||
      seen.has(reservation.reservationId) ||
      typeof reservation.settlementId !== 'string' ||
      reservation.settlementId.trim().length === 0
    ) {
      return false;
    }
    if (
      (reservation.action === 'settled' && reservation.status !== 'settled') ||
      (reservation.action === 'already_closed' &&
        (typeof reservation.status !== 'string' || reservation.status === 'reserved')) ||
      (reservation.action !== 'settled' && reservation.action !== 'already_closed')
    ) {
      return false;
    }
    seen.add(reservation.reservationId);
  }
  return true;
}

/** Bind the narrow tenant operation to a server-owned tenant database. */
export function tenantSupersessionSettlement(
  db: TenantDatabase,
  verify: SupersessionSettlementAdapter['verify'],
): SupersessionSettlementAdapter {
  return { verify, settle: (request) => settleSupersededReservations(db, request) };
}

/** Process-local orchestration; callers must authenticate every supplied binding. */
export function createSupersessionSettlement(adapter: SupersessionSettlementAdapter) {
  type State = { result?: SettlementResult; attempt?: Promise<SettlementResult> };
  const states = new Map<string, State>();
  const key = (b: ModelCallRun) =>
    JSON.stringify([b.tenantId, b.repositoryId, b.pullNumber, b.runId, b.headSha]);
  function state(b: ModelCallRun): State {
    const k = key(b);
    let s = states.get(k);
    if (!s) {
      s = {};
      states.set(k, s);
    }
    return s;
  }
  function attempt(b: ModelCallRun): Promise<SettlementResult> {
    const s = state(b);
    if (s.result?.kind === 'settled') return Promise.resolve(copyResult(s.result));
    if (s.attempt) return s.attempt.then(copyResult);
    const work = (async (): Promise<SettlementResult> => {
      try {
        const confirmation = await adapter.verify(b);
        if (
          confirmation.outcome !== 'cancelled' ||
          confirmation.stale !== true ||
          confirmation.usageComplete !== true ||
          confirmation.tenantId !== b.tenantId ||
          confirmation.repositoryId !== b.repositoryId ||
          confirmation.pullNumber !== b.pullNumber ||
          confirmation.runId !== b.runId ||
          confirmation.headSha !== b.headSha
        ) {
          return { kind: 'pending' };
        }
        const reservations = await adapter.settle({
          tenantId: b.tenantId,
          runId: b.runId,
          headSha: b.headSha,
          usageComplete: true,
        });
        if (!completeReceipt(reservations)) return { kind: 'pending' };
        return {
          kind: 'settled',
          reservations: reservations.map((reservation) => ({ ...reservation })),
        };
      } catch {
        return { kind: 'pending' };
      }
    })();
    s.attempt = work.then((result) => {
      s.result = result;
      delete s.attempt;
      return copyResult(result);
    });
    return s.attempt;
  }
  const coordinator = createSupersedeModelCalls(async (binding) => {
    if ((await attempt(binding)).kind !== 'settled')
      throw new Error('Settlement requires reconciliation');
  });
  async function supersede(binding: ModelCallRun): Promise<SettlementResult> {
    const copy = Object.freeze({ ...binding });
    if (coordinator.supersede(copy) === 'completed') return { kind: 'completed' };
    try {
      await coordinator.drained(copy);
    } catch {
      return copyResult(state(copy).result ?? { kind: 'pending' });
    }
    return copyResult(state(copy).result ?? { kind: 'pending' });
  }
  async function retry(binding: ModelCallRun): Promise<SettlementResult> {
    const copy = Object.freeze({ ...binding });
    const status = coordinator.status(copy);
    if (status === 'completed') return { kind: 'completed' };
    if (status === 'active') return { kind: 'pending' };
    // Never start reconciliation until cancellation has been requested and calls drained.
    try {
      await coordinator.drained(copy);
    } catch {
      if (coordinator.status(copy) !== 'cancelling') return { kind: 'pending' };
    }
    return attempt(copy);
  }
  return { execute: coordinator.execute, complete: coordinator.complete, supersede, retry };
}

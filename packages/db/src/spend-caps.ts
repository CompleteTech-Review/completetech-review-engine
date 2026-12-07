import { SpendHeadroomSchema, type SpendHeadroom } from '@ctr/core';
import type { TenantQueries } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CAP_MESSAGE = /^spend cap exceeded: (run|daily|monthly) cap /;

export type SpendCapKind = 'run' | 'daily' | 'monthly';

/**
 * Which spend cap refused an admission, or undefined when the error is not a cap
 * refusal. Admission raises SQLSTATE 53400 with a fixed message prefix; balance
 * refusals keep their own messages and are not reported here.
 */
export function spendCapViolation(error: unknown): SpendCapKind | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code !== '53400' || typeof message !== 'string') return undefined;
  return CAP_MESSAGE.exec(message)?.[1] as SpendCapKind | undefined;
}

interface HeadroomRow {
  status: string;
  reservation_remaining_micros: string | number;
  run_remaining_micros: string | number | null;
  daily_remaining_micros: string | number | null;
  monthly_remaining_micros: string | number | null;
}

function micros(value: string | number | null): number | null {
  if (value === null) return null;
  if (typeof value === 'string' && !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error('Spend headroom is out of range');
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error('Spend headroom is out of range');
  return parsed;
}

/**
 * Read a headroom snapshot inside a tenant transaction. `evaluateSpendGate` can
 * explain which bounds a proposed call would cross, but this read does not claim
 * headroom or authorize an effect. Concurrent callers can read the same balance;
 * paid effects require a separate atomic, durable claim before execution.
 */
export async function readSpendHeadroom(
  queries: TenantQueries,
  tenantId: string,
  reservationId: string,
): Promise<SpendHeadroom> {
  if (!UUID.test(tenantId) || !UUID.test(reservationId)) {
    throw new Error('Invalid spend headroom request');
  }
  const result = await queries.query<HeadroomRow>(
    `SELECT status, reservation_remaining_micros, run_remaining_micros,
            daily_remaining_micros, monthly_remaining_micros
       FROM spend_headroom($1::uuid, $2::uuid)`,
    [tenantId, reservationId],
  );
  const row = result.rows[0];
  if (row === undefined || result.rows.length !== 1) {
    throw new Error('Spend headroom is unavailable');
  }
  return SpendHeadroomSchema.parse({
    status: row.status,
    reservationRemainingMicros: micros(row.reservation_remaining_micros),
    runRemainingMicros: micros(row.run_remaining_micros),
    dailyRemainingMicros: micros(row.daily_remaining_micros),
    monthlyRemainingMicros: micros(row.monthly_remaining_micros),
  });
}

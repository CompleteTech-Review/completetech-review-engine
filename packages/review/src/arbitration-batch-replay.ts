import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from './arbitration-records.js';

const MAX_RECORDS = 1_000;
const MAX_DISCREPANCIES = 100;

export type ArbitrationReplayDiscrepancy = {
  readonly findingId?: string;
  readonly kind: 'missing' | 'duplicate' | 'foreign' | 'extra' | 'changed' | 'invalid';
};

export interface ArbitrationBatchReplayResult {
  readonly status: 'match' | 'mismatch';
  readonly checkedRecords: number;
  readonly discrepancies: readonly ArbitrationReplayDiscrepancy[];
  readonly truncated: boolean;
}

function identity(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (
    typeof row.tenantId !== 'string' ||
    typeof row.runId !== 'string' ||
    typeof row.headSha !== 'string' ||
    typeof row.findingId !== 'string'
  )
    return undefined;
  return JSON.stringify([row.tenantId, row.runId, row.headSha, row.findingId]);
}

function safeIdentity(value: unknown): string | undefined {
  try {
    return identity(value);
  } catch {
    return undefined;
  }
}

/** Canonicalize inert JSON record data so persisted object-key order is immaterial. */
function canonical(value: unknown, depth = 0): string {
  if (depth > 64) throw new Error('record too deep');
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
      if (!descriptor || !('value' in descriptor)) throw new Error('invalid array');
      parts.push(canonical(descriptor.value, depth + 1));
    }
    if (
      Reflect.ownKeys(value).some(
        (key) =>
          key !== 'length' &&
          (typeof key !== 'string' ||
            !/^(0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= value.length),
      )
    )
      throw new Error('invalid array');
    return `[${parts.join(',')}]`;
  }
  if (typeof value !== 'object') throw new Error('invalid value');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('invalid object');
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== 'string')) throw new Error('invalid key');
  const parts = (keys as string[])
    .sort()
    .map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
        throw new Error('invalid property');
      if (descriptor.value === undefined) return undefined;
      return `${JSON.stringify(key)}:${canonical(descriptor.value, depth + 1)}`;
    })
    .filter((part): part is string => part !== undefined);
  return `{${parts.join(',')}}`;
}

/** Recompute a trusted batch offline and compare the complete retained record set. */
export async function verifyArbitrationBatchReplay(
  original: ArbitrationBatch,
  retained: readonly unknown[],
): Promise<ArbitrationBatchReplayResult> {
  const originalScope = {
    tenantId: original.tenantId,
    runId: original.runId,
    headSha: original.headSha,
  };
  let retainedIsArray = false;
  let retainedLength = -1;
  const retainedSnapshot: Array<{ value?: unknown; invalid: boolean }> = [];
  try {
    retainedIsArray = Array.isArray(retained);
    if (retainedIsArray) {
      const lengthDescriptor = Object.getOwnPropertyDescriptor(retained, 'length');
      const length = lengthDescriptor && 'value' in lengthDescriptor ? lengthDescriptor.value : -1;
      retainedLength = Number.isSafeInteger(length) ? length : -1;
      if (retainedLength >= 0 && retainedLength <= MAX_RECORDS) {
        for (let index = 0; index < retainedLength; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(retained, String(index));
          if (!descriptor || !('value' in descriptor)) {
            retainedSnapshot.push({ invalid: true });
            continue;
          }
          try {
            // Canonicalize before yielding, then retain only inert JSON data.
            retainedSnapshot.push({
              value: JSON.parse(canonical(descriptor.value)),
              invalid: false,
            });
          } catch {
            retainedSnapshot.push({ invalid: true });
          }
        }
      }
    }
  } catch {
    /* Treat hostile reflection as one bounded invalid input. */
  }
  let expected: readonly ArbitrationRecord[] = [];
  const evaluation = await evaluateAndRecordArbitration(original, async (records) => {
    expected = structuredClone(records);
    return 'recorded';
  });
  if (evaluation.status !== 'complete') {
    return {
      status: 'mismatch',
      checkedRecords: 0,
      discrepancies: [{ kind: 'invalid' }],
      truncated: false,
    };
  }

  const discrepancies: ArbitrationReplayDiscrepancy[] = [];
  let truncated = false;
  const add = (item: ArbitrationReplayDiscrepancy) => {
    if (discrepancies.length < MAX_DISCREPANCIES) discrepancies.push(item);
    else truncated = true;
  };
  const expectedById = new Map(expected.map((record) => [safeIdentity(record)!, record]));
  if (!retainedIsArray || retainedLength < 0 || retainedLength > MAX_RECORDS) {
    return {
      status: 'mismatch',
      checkedRecords: expected.length,
      discrepancies: [{ kind: 'invalid' }],
      truncated: false,
    };
  }
  const seen = new Set<string>();
  const matched = new Set<string>();
  for (let index = 0; index < retainedLength; index++) {
    const captured = retainedSnapshot[index];
    if (!captured || captured.invalid) {
      add({ kind: 'invalid' });
      continue;
    }
    const row = captured.value;
    const rowId = safeIdentity(row);
    if (rowId === undefined) {
      add({ kind: 'invalid' });
      continue;
    }
    if (seen.has(rowId)) {
      const expectedRow = expectedById.get(rowId);
      add({ ...(expectedRow ? { findingId: expectedRow.findingId } : {}), kind: 'duplicate' });
      continue;
    }
    seen.add(rowId);
    const expectedRow = expectedById.get(rowId);
    if (!expectedRow) {
      try {
        const rowScope = row as Record<string, unknown>;
        const sameBatch =
          rowScope.tenantId === originalScope.tenantId &&
          rowScope.runId === originalScope.runId &&
          rowScope.headSha === originalScope.headSha;
        add({ kind: sameBatch ? 'extra' : 'foreign' });
      } catch {
        add({ kind: 'invalid' });
      }
      continue;
    }
    matched.add(rowId);
    try {
      if (canonical(row) !== canonical(expectedRow))
        add({ findingId: expectedRow.findingId, kind: 'changed' });
    } catch {
      add({ findingId: expectedRow.findingId, kind: 'invalid' });
    }
  }
  for (const [rowId, record] of expectedById) {
    if (!matched.has(rowId)) add({ findingId: record.findingId, kind: 'missing' });
  }
  return {
    status: discrepancies.length === 0 && !truncated ? 'match' : 'mismatch',
    checkedRecords: expected.length,
    discrepancies,
    truncated,
  };
}

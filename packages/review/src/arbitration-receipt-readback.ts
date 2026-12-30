import {
  evaluateAndRecordArbitration,
  type ArbitrationBatch,
  type ArbitrationRecord,
} from './arbitration-records.js';
import { verifyArbitrationBatchReplay } from './arbitration-batch-replay.js';

export type ArbitrationReceiptReadbackResult =
  | {
      readonly status: 'complete';
      readonly source: 'recorded' | 'readback';
      readonly records: readonly ArbitrationRecord[];
    }
  | {
      readonly status: 'conflict';
      readonly reason: 'recorder_conflict' | 'readback_mismatch';
      readonly discrepancies: readonly { readonly findingId?: string; readonly kind: string }[];
      readonly truncated: boolean;
    }
  | { readonly status: 'unavailable'; readonly reason: 'readback_failed' };

export type ArbitrationReceiptReader = (scope: {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
}) => Promise<readonly unknown[]>;

/** Record a batch and verify retained history after replay or an uncertain write response. */
export async function evaluateAndReadBackArbitration(
  input: ArbitrationBatch,
  record: Parameters<typeof evaluateAndRecordArbitration>[1],
  read: ArbitrationReceiptReader,
): Promise<ArbitrationReceiptReadbackResult> {
  let expected: readonly ArbitrationRecord[] | undefined;
  const response: { recorderResult: 'recorded' | 'replayed' | 'conflict' | 'uncertain' } = {
    recorderResult: 'uncertain',
  };
  const evaluation = await evaluateAndRecordArbitration(input, async (records) => {
    expected = structuredClone(records);
    try {
      const result = await record(records);
      if (result === 'recorded' || result === 'replayed' || result === 'conflict') {
        response.recorderResult = result;
        return result;
      }
    } catch {
      // A thrown response may follow an accepted write; verify the retained batch below.
    }
    response.recorderResult = 'uncertain';
    return 'recording_failed' as never;
  });

  if (response.recorderResult === 'recorded' && evaluation.status === 'complete') {
    return { status: 'complete', source: 'recorded', records: evaluation.records };
  }
  if (response.recorderResult === 'conflict') {
    return {
      status: 'conflict',
      reason: 'recorder_conflict',
      discrepancies: [],
      truncated: false,
    };
  }
  if (!expected) {
    return { status: 'unavailable', reason: 'readback_failed' };
  }

  let retained: readonly unknown[];
  try {
    retained = await read({
      tenantId: input.tenantId,
      runId: input.runId,
      headSha: input.headSha,
    });
  } catch {
    return { status: 'unavailable', reason: 'readback_failed' };
  }
  const verification = await verifyArbitrationBatchReplay(input, retained);
  if (verification.status === 'match') {
    return { status: 'complete', source: 'readback', records: expected };
  }
  return {
    status: 'conflict',
    reason: 'readback_mismatch',
    discrepancies: verification.discrepancies,
    truncated: verification.truncated,
  };
}

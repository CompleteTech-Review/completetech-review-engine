import {
  commentRevisionKey,
  type CommentRevision,
  type SweepResult,
} from './planning-session-sweep.js';

export interface AtomicAdmissionRequest {
  readonly comment: CommentRevision;
  readonly key: string;
}

/**
 * The implementation must atomically verify that this scoped session is open,
 * this is the current revision of this comment, and the key has not already
 * been admitted before inserting the queued work.
 */
export type AtomicCommentAdmission = (
  request: AtomicAdmissionRequest,
) => Promise<Readonly<{ status: 'queued' | 'reused' | 'superseded' | 'unavailable' }>>;

export type AdmissionResult = Readonly<{
  status: 'newly-queued' | 'reused' | 'superseded' | 'unavailable';
  key?: string;
}>;

export type SweepAdmissionResult =
  | Readonly<{ status: 'unavailable'; results: readonly [] }>
  | Readonly<{ status: 'complete'; results: readonly AdmissionResult[] }>;

/** Shared by webhook and sweep paths so both use the same durable key and gate. */
export async function admitCommentRevision(
  comment: CommentRevision,
  admit: AtomicCommentAdmission,
): Promise<AdmissionResult> {
  let key: string;
  try {
    key = commentRevisionKey(comment);
  } catch {
    return { status: 'unavailable' };
  }
  try {
    const result = await admit({ comment, key });
    switch (result.status) {
      case 'queued':
        return { status: 'newly-queued', key };
      case 'reused':
      case 'superseded':
      case 'unavailable':
        return { status: result.status, key };
    }
    return { status: 'unavailable', key };
  } catch {
    return { status: 'unavailable', key };
  }
}

/** Refuses all admission work unless sweep comparison attests complete inventories. */
export async function coordinateSweepAdmissions(
  sweep: SweepResult,
  admit: AtomicCommentAdmission,
): Promise<SweepAdmissionResult> {
  if (sweep.status !== 'complete') return { status: 'unavailable', results: [] };
  const results: AdmissionResult[] = [];
  for (const candidate of sweep.candidates) {
    results.push(await admitCommentRevision(candidate, admit));
  }
  return { status: 'complete', results };
}

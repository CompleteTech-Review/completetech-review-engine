import type { CheckRunClient, CheckRunMetadata } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, dashboardRunUrl } from '@ctr/review';

export type MergeHeadTerminalReadbackRequest = Readonly<{
  checkRunId: number;
  groupHeadSha: string;
  runId: string;
  dashboardOrigin: string;
  expectedConclusion: 'success' | 'failure' | 'neutral' | 'action_required';
  reader: Pick<CheckRunClient, 'get'>;
  signal?: AbortSignal;
}>;

export type MergeHeadTerminalReadback =
  | Readonly<{ kind: 'resolved'; existing: Readonly<{ id: number; status: 'completed' }> }>
  | Readonly<{ kind: 'unresolved' }>;

/** Confirm an ambiguous merge-group completion before restoring a terminal lifecycle. */
export async function readBackMergeHeadTerminal(
  request: MergeHeadTerminalReadbackRequest,
): Promise<MergeHeadTerminalReadback> {
  let detailsUrl: string;
  try {
    if (
      !Number.isSafeInteger(request.checkRunId) ||
      request.checkRunId <= 0 ||
      !/^[0-9a-f]{40}$/.test(request.groupHeadSha) ||
      !['success', 'failure', 'neutral', 'action_required'].includes(request.expectedConclusion)
    ) {
      return { kind: 'unresolved' };
    }
    detailsUrl = dashboardRunUrl(request.dashboardOrigin, request.runId);
  } catch {
    return { kind: 'unresolved' };
  }

  let record: CheckRunMetadata;
  try {
    record = await request.reader.get(request.checkRunId, request.signal);
  } catch {
    return { kind: 'unresolved' };
  }
  if (
    record.id !== request.checkRunId ||
    record.name !== AGGREGATE_CHECK_NAME ||
    record.headSha !== request.groupHeadSha ||
    record.externalId !== `run:${request.runId}` ||
    record.detailsUrl !== detailsUrl ||
    record.status !== 'completed' ||
    record.conclusion !== request.expectedConclusion
  ) {
    return { kind: 'unresolved' };
  }
  return { kind: 'resolved', existing: { id: record.id, status: 'completed' } };
}

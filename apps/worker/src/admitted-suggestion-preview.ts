import { createHash } from 'node:crypto';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import {
  composeConsolidatedReview,
  planReviewWithPostedFingerprints,
  type PostedFingerprintHistory,
  type DiffPositionContext,
  type DryRunPayload,
} from '@ctr/review';
import type { MockReviewResult } from '@ctr/review';

const sha = /^[0-9a-f]{40}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Admitted suggestion preview unavailable');
}

export type AdmittedSuggestionPreviewRequest = Readonly<{
  tenantId: string;
  runId: string;
  expectedRepository: string;
  expectedPullRequestNumber: number;
  expectedHeadSha: string;
}>;
export type SuggestionCandidate = Readonly<{
  findingIndex: number;
  expected: string;
  replacement: string;
}>;
export type SuggestionRange = NonNullable<DiffPositionContext['ranges']>[number];

type PreparedSuggestionPreview = Readonly<{
  review: MockReviewResult;
  context: DiffPositionContext;
}>;

function stable(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(',')}}`;
}

function captureSnapshot(read: AdmittedCaptureRead, request: AdmittedSuggestionPreviewRequest) {
  const { binding, capture } = read;
  check(
    binding &&
      capture &&
      binding.tenantId === request.tenantId &&
      binding.runId === request.runId &&
      binding.headSha === request.expectedHeadSha &&
      binding.app === 'review' &&
      `${binding.owner}/${binding.repo}` === request.expectedRepository &&
      binding.pullNumber === request.expectedPullRequestNumber &&
      uuid.test(binding.snapshotId) &&
      uuid.test(binding.repositoryId) &&
      uuid.test(binding.installationId) &&
      Number.isSafeInteger(binding.githubRepositoryId) &&
      binding.githubRepositoryId > 0,
  );
  for (const field of [
    'tenantId',
    'runId',
    'snapshotId',
    'repositoryId',
    'pullNumber',
    'headSha',
    'app',
    'installationId',
    'githubAppId',
  ] as const)
    check(capture[field] === binding[field]);
  check(typeof capture.document === 'string' && Buffer.byteLength(capture.document) <= 10_485_760);
  check(
    /^[0-9a-f]{64}$/.test(capture.contentHash) && digest(capture.document) === capture.contentHash,
  );
  const document: unknown = JSON.parse(capture.document);
  check(document && typeof document === 'object' && !Array.isArray(document));
  const doc = document as Record<string, unknown>;
  check(
    JSON.stringify(doc) === capture.document &&
      Object.keys(doc).join(',') ===
        'schemaVersion,app,installationId,repositoryId,owner,repo,pullNumber,headSha,baseSha,mergeBaseSha,files,diff' &&
      doc.schemaVersion === 1 &&
      doc.app === binding.app &&
      doc.installationId === binding.githubInstallationId &&
      doc.repositoryId === binding.githubRepositoryId &&
      doc.owner === binding.owner &&
      doc.repo === binding.repo &&
      doc.pullNumber === binding.pullNumber &&
      doc.headSha === request.expectedHeadSha &&
      typeof doc.baseSha === 'string' &&
      sha.test(doc.baseSha) &&
      typeof doc.mergeBaseSha === 'string' &&
      sha.test(doc.mergeBaseSha) &&
      Array.isArray(doc.files) &&
      typeof doc.diff === 'string',
  );
  return doc as unknown as DiffPositionContext['snapshot'];
}

/** Offline-only adapter. Capture authority and all review identities come from admission. */
async function prepareAdmittedSuggestions(
  reader: AdmittedCaptureReader,
  request: AdmittedSuggestionPreviewRequest,
  review: MockReviewResult,
  candidates: readonly SuggestionCandidate[],
  ranges: readonly SuggestionRange[],
  signal?: AbortSignal,
): Promise<PreparedSuggestionPreview> {
  // Callers and readers may retain and mutate these objects while read() is pending.
  const admittedRequest = { ...request };
  // Capture every value used by composition before the first asynchronous read.
  // The caller can retain nested review data and candidate/range objects.
  const reviewed = structuredClone(review);
  const candidateSnapshot = structuredClone(candidates);
  const rangeSnapshot = structuredClone(ranges);
  const key = {
    tenantId: admittedRequest.tenantId,
    runId: admittedRequest.runId,
    expectedHeadSha: admittedRequest.expectedHeadSha,
  };
  check(uuid.test(key.tenantId) && uuid.test(key.runId) && sha.test(key.expectedHeadSha));
  check(
    typeof admittedRequest.expectedRepository === 'string' &&
      admittedRequest.expectedRepository.length > 0,
  );
  check(
    Number.isSafeInteger(admittedRequest.expectedPullRequestNumber) &&
      admittedRequest.expectedPullRequestNumber > 0,
  );
  check(
    reviewed.tenantId === admittedRequest.tenantId &&
      reviewed.runId === admittedRequest.runId &&
      reviewed.repository === admittedRequest.expectedRepository &&
      reviewed.pullRequestNumber === admittedRequest.expectedPullRequestNumber &&
      reviewed.headSha === admittedRequest.expectedHeadSha,
  );
  const first = await reader.read(key, signal);
  signal?.throwIfAborted();
  const snapshot = captureSnapshot(first, admittedRequest);
  // Save the validated observation before the next read can mutate an aliased value.
  const firstObservation = stable(first);
  const suggestions = new Map<number, { expected: string; replacement: string }>();
  for (const item of candidateSnapshot) {
    check(
      Number.isSafeInteger(item.findingIndex) &&
        item.findingIndex >= 0 &&
        typeof item.expected === 'string' &&
        typeof item.replacement === 'string' &&
        !suggestions.has(item.findingIndex),
    );
    suggestions.set(item.findingIndex, { expected: item.expected, replacement: item.replacement });
  }
  const second = await reader.read(key, signal);
  signal?.throwIfAborted();
  check(stable(second) === firstObservation);
  return {
    review: reviewed,
    context: { snapshot, suggestions, ranges: rangeSnapshot },
  };
}

/** Offline-only adapter. Capture authority and all review identities come from admission. */
export async function previewAdmittedSuggestions(
  reader: AdmittedCaptureReader,
  request: AdmittedSuggestionPreviewRequest,
  review: MockReviewResult,
  candidates: readonly SuggestionCandidate[],
  ranges: readonly SuggestionRange[],
  signal?: AbortSignal,
): Promise<DryRunPayload> {
  const prepared = await prepareAdmittedSuggestions(
    reader,
    request,
    review,
    candidates,
    ranges,
    signal,
  );
  return composeConsolidatedReview(prepared.review, prepared.context);
}

/** Offline-only opt-in preview using trusted, already projected posted fingerprint history. */
export async function previewAdmittedSuggestionsWithPostedFingerprints(
  reader: AdmittedCaptureReader,
  request: AdmittedSuggestionPreviewRequest,
  review: MockReviewResult,
  candidates: readonly SuggestionCandidate[],
  ranges: readonly SuggestionRange[],
  history: PostedFingerprintHistory,
  signal?: AbortSignal,
): Promise<ReturnType<typeof planReviewWithPostedFingerprints>> {
  const historySnapshot = structuredClone(history);
  const prepared = await prepareAdmittedSuggestions(
    reader,
    request,
    review,
    candidates,
    ranges,
    signal,
  );
  return planReviewWithPostedFingerprints(prepared.review, prepared.context, historySnapshot);
}

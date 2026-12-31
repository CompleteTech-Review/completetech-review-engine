import { createHash } from 'node:crypto';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { planIncrementalReview, type IncrementalReviewInput } from '@ctr/review';
import type { PullRequestSnapshot } from '@ctr/github-app';

const sha = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid admitted incremental comparison');
}
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(',')}}`;
}

export type AdmittedIncrementalPins = Readonly<{
  tenantId: string;
  runId: string;
  repositoryId: string;
  pullNumber: number;
  headSha: string;
}>;
export type AdmittedIncrementalInventory = Readonly<{
  previousReviewedSha: string;
  agents: IncrementalReviewInput['agents'];
  findings: IncrementalReviewInput['findings'];
}>;

/** Read and validate the canonical admitted snapshot independently of delta eligibility. */
export async function readAdmittedSnapshot(
  reader: AdmittedCaptureReader,
  pinsInput: AdmittedIncrementalPins,
  signal?: AbortSignal,
): Promise<{ binding: AdmittedCaptureRead['binding']; snapshot: PullRequestSnapshot }> {
  const pins = JSON.parse(canonical(pinsInput)) as AdmittedIncrementalPins;
  check(uuid.test(pins.tenantId) && uuid.test(pins.runId) && uuid.test(pins.repositoryId));
  check(Number.isSafeInteger(pins.pullNumber) && pins.pullNumber > 0 && sha.test(pins.headSha));
  signal?.throwIfAborted();
  const admitted = await reader.read(
    { tenantId: pins.tenantId, runId: pins.runId, expectedHeadSha: pins.headSha },
    signal,
  );
  signal?.throwIfAborted();
  const { binding, capture } = admitted;
  check(binding && capture && binding.tenantId === pins.tenantId && binding.runId === pins.runId);
  check(
    binding.repositoryId === pins.repositoryId &&
      binding.pullNumber === pins.pullNumber &&
      binding.headSha === pins.headSha &&
      binding.app === 'review',
  );
  check(
    capture.tenantId === binding.tenantId &&
      capture.runId === binding.runId &&
      capture.snapshotId === binding.snapshotId,
  );
  check(
    capture.repositoryId === binding.repositoryId &&
      capture.pullNumber === binding.pullNumber &&
      capture.headSha === binding.headSha &&
      capture.app === binding.app,
  );
  check(typeof capture.document === 'string' && Buffer.byteLength(capture.document) <= 10_485_760);
  check(
    digestPattern.test(capture.contentHash) && digest(capture.document) === capture.contentHash,
  );
  const document = JSON.parse(capture.document) as PullRequestSnapshot;
  check(JSON.stringify(document) === capture.document);
  check(
    Object.keys(document).join(',') ===
      'schemaVersion,app,installationId,repositoryId,owner,repo,pullNumber,headSha,baseSha,mergeBaseSha,files,diff',
  );
  check(document.schemaVersion === 1 && document.app === 'review');
  check(
    document.installationId === binding.githubInstallationId &&
      document.repositoryId === binding.githubRepositoryId,
  );
  check(
    document.owner === binding.owner &&
      document.repo === binding.repo &&
      document.pullNumber === pins.pullNumber,
  );
  check(
    document.headSha === pins.headSha &&
      sha.test(document.baseSha) &&
      sha.test(document.mergeBaseSha),
  );
  check(
    typeof document.diff === 'string' &&
      Array.isArray(document.files) &&
      document.files.length <= 300,
  );
  for (const file of document.files) {
    check(
      file &&
        (Object.keys(file).join(',') ===
          'filename,status,sha,additions,deletions,changes,content' ||
          Object.keys(file).join(',') ===
            'filename,status,sha,previousFilename,additions,deletions,changes,content'),
    );
    check(
      typeof file.filename === 'string' &&
        file.filename.length > 0 &&
        typeof file.status === 'string',
    );
    check(typeof file.sha === 'string' && sha.test(file.sha));
    check(
      Number.isSafeInteger(file.additions) &&
        file.additions >= 0 &&
        Number.isSafeInteger(file.deletions) &&
        file.deletions >= 0,
    );
    check(Number.isSafeInteger(file.changes) && file.changes === file.additions + file.deletions);
    check(file.content === null || typeof file.content === 'string');
    check(
      file.previousFilename === undefined ||
        (typeof file.previousFilename === 'string' && file.previousFilename.length > 0),
    );
  }
  return { binding, snapshot: { ...document, contentHash: capture.contentHash } };
}

/** Plan only when the admitted file comparison is anchored at the previous reviewed commit. */
export async function planAdmittedIncrementalComparison(
  reader: AdmittedCaptureReader,
  pins: AdmittedIncrementalPins,
  inventory: AdmittedIncrementalInventory,
  signal?: AbortSignal,
) {
  const previousReviewedSha = inventory.previousReviewedSha;
  check(sha.test(previousReviewedSha));
  const { binding, snapshot } = await readAdmittedSnapshot(reader, pins, signal);
  signal?.throwIfAborted();
  if (snapshot.baseSha !== previousReviewedSha && snapshot.mergeBaseSha !== previousReviewedSha)
    return { binding, snapshot, eligible: false as const, plan: null };
  const changes = snapshot.files.map((file) => ({
    path: file.filename,
    ...(file.previousFilename === undefined ? {} : { previousPath: file.previousFilename }),
  }));
  const plan = planIncrementalReview({
    baseSha: previousReviewedSha,
    headSha: snapshot.headSha,
    changes,
    agents: inventory.agents,
    findings: inventory.findings,
  });
  signal?.throwIfAborted();
  return { binding, snapshot, eligible: true as const, plan };
}

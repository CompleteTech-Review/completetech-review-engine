import { verifyCanonicalSnapshot, type SnapshotAdmissionBinding } from './commit-snapshot-store.js';

/** Internal: validate and reconstruct admitted bytes without inventing PR metadata. */
export function verifyStoredCapture(
  document: string,
  contentHash: string,
  binding: SnapshotAdmissionBinding,
  request: { tenantId: string; pullNumber: number; expectedHeadSha: string },
): void {
  if (
    typeof document !== 'string' ||
    document.length > 10_485_760 ||
    Buffer.byteLength(document) > 10_485_760 ||
    !/^[a-f0-9]{64}$/.test(contentHash)
  )
    throw new Error('invalid capture');
  const parsed: unknown = JSON.parse(document);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('invalid capture');
  const checked = verifyCanonicalSnapshot({ ...parsed, contentHash }, binding, request);
  if (checked.document !== document) throw new Error('invalid capture');
}

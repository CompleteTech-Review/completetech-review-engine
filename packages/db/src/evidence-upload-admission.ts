/** Verified GitHub Actions claims. This value is not an authorization decision. */
export interface EvidenceUploadAdmissionInput {
  tokenId: string;
  expiresAt: number;
  repository: string;
  repositoryId: string;
  repositoryOwnerId: string;
  workflowRef: string;
  workflowSha: string;
  eventName: string;
  sha: string;
  runId: string;
  runAttempt: string;
  reviewRunId: string;
  artifactId: string;
}

export type EvidenceUploadAdmissionResult =
  | {
      status: 'accepted';
      tenantId: string;
      installationId: string;
      headSha: string;
      expiresAt: string;
      provenance: { toolName: string; toolVersion: string; tier: 0 | 1 | 2 };
    }
  | { status: 'denied' | 'rate_limited' | 'replay' };

/** Implementations must atomically authorize, enforce quota, and consume the token. */
export interface EvidenceUploadAdmissionStore {
  authorizeAndConsume(
    input: EvidenceUploadAdmissionInput,
    signal?: AbortSignal,
  ): Promise<EvidenceUploadAdmissionResult>;
}

import { createHash } from 'node:crypto';
import {
  openEvidenceUploadTenantDatabaseInternal,
  type TenantDatabaseOptions,
} from './tenant-database.js';

/** A server-provisioned mapping. Never derive a tenant from a request or JWT. */
export interface EvidenceUploadTenantRoute {
  repositoryId: string;
  tenantId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMBER = /^[1-9][0-9]{0,19}$/;
const SHA = /^[0-9a-f]{40}$/;

/** Use a dedicated login with only the admission function granted by an operator. */
export function openEvidenceUploadAdmissionStore(
  options: TenantDatabaseOptions,
  routes: readonly EvidenceUploadTenantRoute[],
): EvidenceUploadAdmissionStore & { close(): Promise<void> } {
  const mapping = new Map<string, string>();
  for (const route of routes) {
    if (
      !NUMBER.test(route.repositoryId) ||
      !UUID.test(route.tenantId) ||
      mapping.has(route.repositoryId)
    )
      throw new Error('Invalid evidence upload tenant routes');
    mapping.set(route.repositoryId, route.tenantId);
  }
  const db = openEvidenceUploadTenantDatabaseInternal(options);
  return {
    async authorizeAndConsume(input, signal) {
      const tenantId = mapping.get(input.repositoryId);
      if (
        !tenantId ||
        !UUID.test(input.reviewRunId) ||
        !UUID.test(input.artifactId) ||
        !NUMBER.test(input.repositoryOwnerId) ||
        !NUMBER.test(input.runId) ||
        !/^[1-9][0-9]{0,9}$/.test(input.runAttempt) ||
        !SHA.test(input.sha) ||
        !SHA.test(input.workflowSha) ||
        input.eventName !== 'push' ||
        typeof input.tokenId !== 'string' ||
        input.tokenId.length < 1 ||
        input.tokenId.length > 512 ||
        typeof input.repository !== 'string' ||
        input.repository.length < 1 ||
        input.repository.length > 512 ||
        typeof input.workflowRef !== 'string' ||
        input.workflowRef.length < 1 ||
        input.workflowRef.length > 512 ||
        !Number.isSafeInteger(input.expiresAt) ||
        input.expiresAt <= Date.now() / 1000 ||
        input.expiresAt > Date.now() / 1000 + 3600
      )
        return { status: 'denied' };
      const tokenDigest = createHash('sha256')
        .update('https://token.actions.githubusercontent.com\n')
        .update(input.tokenId)
        .digest('hex');
      const p = { ...input, tokenId: undefined, tokenDigest };
      return db.transaction(
        tenantId,
        async (q) => {
          const result = await q.query<{ result: EvidenceUploadAdmissionResult }>(
            'SELECT evidence_upload_consume($1::uuid,$2::jsonb) AS result',
            [tenantId, JSON.stringify(p)],
          );
          return result.rows[0]?.result ?? { status: 'denied' };
        },
        signal,
      );
    },
    close: () => db.close(),
  };
}

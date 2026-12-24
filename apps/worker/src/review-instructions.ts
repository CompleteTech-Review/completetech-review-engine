import { createHash } from 'node:crypto';
import { RepositoryPolicySchema, type RepositoryPolicy } from '@ctr/core';
import { openReviewConfigStore, type AdmittedCaptureReader, type TenantDatabase } from '@ctr/db';
import type { BaseConfigClient } from '@ctr/github-app';
import { parseRepositoryPolicyYaml } from './repository-policy-yaml.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{40}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const validBranch = (value: unknown): value is string =>
  typeof value === 'string' &&
  !!value &&
  Buffer.byteLength(value) <= 255 &&
  !/[\p{Cc}\s\\]/u.test(value);
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const segment = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9_.-]{1,100}$/.test(value) &&
  value !== '.' &&
  value !== '..';
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid review instructions');
}
function profile(value: unknown): RepositoryPolicy {
  const parsed = RepositoryPolicySchema.parse(value);
  check(Object.keys(parsed).every((k) => k === 'schemaVersion' || k === 'customInstructions'));
  check(JSON.stringify(parsed) === JSON.stringify(value));
  return parsed;
}

/** Trusted server-side capability; clients and tenant identity must be authorized by the caller. */
export function createReviewInstructions(
  database: TenantDatabase,
  reader: AdmittedCaptureReader,
  client: Pick<BaseConfigClient, 'read'>,
) {
  const store = openReviewConfigStore(database);
  return {
    async load(
      request: {
        tenantId: string;
        runId: string;
        expectedHeadSha: string;
        expectedRepository?: string;
        expectedPullRequestNumber?: number;
      },
      signal?: AbortSignal,
    ): Promise<{ configId: string; digest: string; customInstructions?: string }> {
      try {
        const key = { ...request };
        check(
          typeof key.tenantId === 'string' &&
            typeof key.runId === 'string' &&
            typeof key.expectedHeadSha === 'string' &&
            uuid.test(key.tenantId) &&
            uuid.test(key.runId) &&
            sha.test(key.expectedHeadSha) &&
            !signal?.aborted,
        );
        const coreKey = {
          tenantId: key.tenantId,
          runId: key.runId,
          expectedHeadSha: key.expectedHeadSha,
        };
        const { binding, capture } = await reader.read(coreKey, signal);
        check(!signal?.aborted && binding && capture);
        check(
          (key.expectedRepository === undefined ||
            key.expectedRepository === `${binding.owner}/${binding.repo}`) &&
            (key.expectedPullRequestNumber === undefined ||
              (positive(key.expectedPullRequestNumber) &&
                key.expectedPullRequestNumber === binding.pullNumber)),
        );
        check(
          binding.tenantId === key.tenantId &&
            binding.runId === key.runId &&
            binding.headSha === key.expectedHeadSha &&
            binding.app === 'review',
        );
        check(
          uuid.test(binding.snapshotId) &&
            uuid.test(binding.repositoryId) &&
            uuid.test(binding.installationId) &&
            positive(binding.pullNumber) &&
            positive(binding.githubAppId) &&
            positive(binding.githubInstallationId) &&
            positive(binding.githubRepositoryId) &&
            segment(binding.owner) &&
            segment(binding.repo),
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
        check(
          typeof capture.document === 'string' &&
            Buffer.byteLength(capture.document) <= 10_485_760 &&
            digest(capture.document) === capture.contentHash,
        );
        const document: unknown = JSON.parse(capture.document);
        check(document && typeof document === 'object' && !Array.isArray(document));
        const doc = document as Record<string, unknown>;
        check(
          JSON.stringify(doc) === capture.document &&
            Object.keys(doc).join(',') ===
              'schemaVersion,app,installationId,repositoryId,owner,repo,pullNumber,headSha,baseSha,mergeBaseSha,files,diff' &&
            doc.schemaVersion === 1 &&
            typeof doc.mergeBaseSha === 'string' &&
            sha.test(doc.mergeBaseSha) &&
            Array.isArray(doc.files) &&
            typeof doc.diff === 'string',
        );
        check(
          doc.app === binding.app &&
            doc.installationId === binding.githubInstallationId &&
            doc.repositoryId === binding.githubRepositoryId &&
            doc.owner === binding.owner &&
            doc.repo === binding.repo &&
            doc.pullNumber === binding.pullNumber &&
            doc.headSha === key.expectedHeadSha &&
            typeof doc.baseSha === 'string' &&
            sha.test(doc.baseSha),
        );
        const inspected = await store.inspect(coreKey, signal);
        const validScope = (scope: typeof inspected) =>
          scope &&
          validBranch(scope.baseBranch) &&
          sha.test(scope.baseSha) &&
          scope.baseSha === doc.baseSha &&
          scope.repositoryId === binding.repositoryId &&
          scope.snapshotId === binding.snapshotId;
        check(!signal?.aborted && validScope(inspected));
        let result = inspected;
        if (!result.bound) {
          const source = await client.read(
            { baseBranch: inspected.baseBranch, baseSha: inspected.baseSha },
            signal,
          );
          check(
            !signal?.aborted &&
              source &&
              source.app === binding.app &&
              source.installationId === binding.githubInstallationId &&
              source.repositoryId === binding.githubRepositoryId &&
              source.owner === binding.owner &&
              source.repo === binding.repo &&
              source.path === '.github/multi-agent-review.yml' &&
              source.baseBranch === inspected.baseBranch &&
              source.baseSha === inspected.baseSha &&
              sha.test(source.blobSha) &&
              typeof source.content === 'string',
          );
          const bytes = Buffer.from(source.content, 'utf8');
          check(
            bytes.length <= 512 * 1024 &&
              bytes.toString('utf8') === source.content &&
              createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') ===
                source.blobSha,
          );
          const configuration = profile(parseRepositoryPolicyYaml(source.content));
          result = await store.bind(
            coreKey,
            {
              baseBranch: inspected.baseBranch,
              baseSha: inspected.baseSha,
              repositoryId: inspected.repositoryId,
              snapshotId: inspected.snapshotId,
              blobSha: source.blobSha,
              configuration,
            },
            signal,
          );
          check(
            !signal?.aborted &&
              validScope(result) &&
              result.baseBranch === inspected.baseBranch &&
              result.bound &&
              result.bound.blobSha === source.blobSha &&
              JSON.stringify(result.bound.configuration) === JSON.stringify(configuration),
          );
        }
        check(
          !signal?.aborted &&
            result.bound &&
            uuid.test(result.bound.configId) &&
            sha.test(result.bound.blobSha),
        );
        const configuration = profile(result.bound.configuration);
        check(result.bound.digest === digest(JSON.stringify(configuration)));
        return {
          configId: result.bound.configId,
          digest: result.bound.digest,
          ...(configuration.customInstructions === undefined
            ? {}
            : { customInstructions: configuration.customInstructions }),
        };
      } catch {
        throw new Error('Review instructions unavailable');
      }
    },
  };
}

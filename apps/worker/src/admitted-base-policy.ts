import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  PolicyLayerSchema,
  resolvePolicy,
  resolveRepositoryPolicy,
  type PolicyLayer,
} from '@ctr/core';
import type {
  AdmittedCaptureRead,
  AdmittedCaptureReader,
  AdmittedCaptureRequest,
  openReviewConfigStore,
} from '@ctr/db';
import type { BaseConfigClient, PullRequestSnapshot } from '@ctr/github-app';
import {
  BASE_POLICY_PATH,
  resolveBasePolicy,
  type ResolvedBasePolicy,
} from './resolve-base-policy.js';

type ReviewConfigStore = ReturnType<typeof openReviewConfigStore>;

export type AdmittedBasePolicyInput = Readonly<{
  key: AdmittedCaptureRequest;
  reader: Pick<AdmittedCaptureReader, 'read'>;
  store: ReviewConfigStore;
  client: Pick<BaseConfigClient, 'read'>;
  inheritedLayers: readonly PolicyLayer[];
  signal?: AbortSignal;
}>;

export type AdmittedBasePolicy = ResolvedBasePolicy &
  Readonly<{
    configId: string;
    digest: string;
  }>;

const uuid = (s: string) =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const sha = (s: string) => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid admitted base policy');
}

// The reader verifies the files and diff. Only the capture envelope is relevant to policy.
function captureBase(key: AdmittedCaptureRequest, { binding, capture }: AdmittedCaptureRead) {
  check(
    binding.tenantId === key.tenantId &&
      binding.runId === key.runId &&
      binding.headSha === key.expectedHeadSha &&
      binding.app === 'review' &&
      uuid(binding.repositoryId) &&
      uuid(binding.snapshotId) &&
      uuid(binding.installationId),
  );
  check(
    [
      binding.pullNumber,
      binding.githubAppId,
      binding.githubInstallationId,
      binding.githubRepositoryId,
    ].every((n) => Number.isSafeInteger(n) && n > 0) &&
      [binding.owner, binding.repo].every(
        (s) =>
          typeof s === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(s) && s !== '.' && s !== '..',
      ),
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
  const doc = JSON.parse(capture.document) as Omit<PullRequestSnapshot, 'contentHash'>;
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
      doc.headSha === key.expectedHeadSha &&
      sha(doc.baseSha) &&
      sha(doc.mergeBaseSha) &&
      Array.isArray(doc.files) &&
      typeof doc.diff === 'string',
  );
  return {
    installation: {
      app: binding.app,
      installationId: binding.githubInstallationId,
      repositoryId: binding.githubRepositoryId,
      owner: binding.owner,
      repo: binding.repo,
    },
    repositoryId: binding.repositoryId,
    snapshotId: binding.snapshotId,
    baseSha: doc.baseSha,
  };
}

/** Trusted callers authorize the run, installation client and complete inherited policy. */
export async function resolveAdmittedBasePolicy(
  input: AdmittedBasePolicyInput,
): Promise<AdmittedBasePolicy> {
  try {
    const { reader, store, client, signal } = input;
    signal?.throwIfAborted();
    const { tenantId, runId, expectedHeadSha } = input.key;
    check(uuid(tenantId) && uuid(runId) && sha(expectedHeadSha));
    const key = Object.freeze({ tenantId, runId, expectedHeadSha });
    // Parse before any I/O to own the nested values, including agent and provider lists.
    const inheritedLayers = PolicyLayerSchema.array().parse(input.inheritedLayers);
    check(!inheritedLayers.some((layer) => layer.scope === 'repository'));
    resolvePolicy(inheritedLayers);

    const readCapture = async () => {
      signal?.throwIfAborted();
      const result = await reader.read(key, signal);
      signal?.throwIfAborted();
      return structuredClone(result);
    };
    const admitted = await readCapture();
    const { installation, repositoryId, snapshotId, baseSha } = captureBase(key, admitted);
    signal?.throwIfAborted();
    const result = await store.inspect(key, signal);
    signal?.throwIfAborted();
    const inspection = structuredClone(result);
    const { baseBranch, bound: existing } = inspection;
    check(
      inspection.repositoryId === repositoryId &&
        inspection.snapshotId === snapshotId &&
        inspection.baseSha === baseSha &&
        typeof baseBranch === 'string' &&
        baseBranch.length > 0 &&
        Buffer.byteLength(baseBranch) <= 255 &&
        !/[\p{Cc}\s\\]/u.test(baseBranch),
    );

    // Finish inspection before the remote read. Never fetch to repair a bad binding.
    const acquired =
      existing === null
        ? await resolveBasePolicy({
            binding: installation,
            baseBranch,
            baseSha,
            inheritedLayers,
            client,
            ...(signal ? { signal } : {}),
          })
        : undefined;
    signal?.throwIfAborted();
    check(isDeepStrictEqual(admitted, await readCapture()));
    signal?.throwIfAborted();

    let bound = existing;
    if (acquired) {
      const { blobSha } = acquired.binding;
      const document = JSON.stringify(acquired.configuration);
      const receipt = await store.bind(
        key,
        {
          baseBranch,
          baseSha,
          repositoryId,
          snapshotId,
          blobSha,
          configuration: acquired.configuration,
        },
        signal,
      );
      signal?.throwIfAborted();
      const stored = structuredClone(receipt);
      check(
        stored.repositoryId === repositoryId &&
          stored.snapshotId === snapshotId &&
          stored.baseBranch === baseBranch &&
          stored.baseSha === baseSha &&
          stored.bound.blobSha === blobSha &&
          JSON.stringify(stored.bound.configuration) === document,
      );
      bound = stored.bound;
    }

    // Both paths resolve from the stored file. The digest covers the file alone.
    check(bound && uuid(bound.configId) && sha(bound.blobSha));
    const { configId, blobSha, configuration, digest: storedDigest } = bound;
    const document = JSON.stringify(configuration);
    check(digest(document) === storedDigest);
    const resolved = resolveRepositoryPolicy(configuration, blobSha, inheritedLayers);
    check(JSON.stringify(resolved.configuration) === document);
    signal?.throwIfAborted();
    return Object.freeze({
      ...resolved,
      configId,
      digest: storedDigest,
      binding: Object.freeze({
        ...installation,
        baseBranch,
        baseSha,
        path: BASE_POLICY_PATH,
        blobSha,
      }),
    });
  } catch {
    throw new Error('Admitted base policy unavailable');
  }
}

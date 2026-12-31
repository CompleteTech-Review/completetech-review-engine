import { createHash } from 'node:crypto';
import {
  PolicyLayerSchema,
  resolveRepositoryPolicy,
  type PolicyLayer,
  type RepositoryPolicy,
  type ResolvedPolicy,
} from '@ctr/core';
import type { BaseConfigClient, BaseConfigRequest, InstallationBinding } from '@ctr/github-app';
import { parseRepositoryPolicyYaml } from './repository-policy-yaml.js';

export const BASE_POLICY_PATH = '.github/multi-agent-review.yml' as const;

const MAX_CONFIG_BYTES = 512 * 1024;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SEGMENT_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;
const INVALID_BRANCH_PATTERN = /[\p{Cc}\s\\]/u;

export type BasePolicyBinding = Readonly<
  InstallationBinding &
    BaseConfigRequest & {
      path: typeof BASE_POLICY_PATH;
      blobSha: string;
    }
>;

export type ResolveBasePolicyInput = Readonly<{
  binding: InstallationBinding;
  baseBranch: string;
  baseSha: string;
  inheritedLayers: readonly PolicyLayer[];
  client: Pick<BaseConfigClient, 'read'>;
  signal?: AbortSignal;
}>;

export type ResolvedBasePolicy = Readonly<{
  binding: BasePolicyBinding;
  configuration: RepositoryPolicy;
  policy: ResolvedPolicy;
}>;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function isValidSegment(value: unknown): value is string {
  return (
    typeof value === 'string' && SEGMENT_PATTERN.test(value) && value !== '.' && value !== '..'
  );
}

function isValidBranch(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    Buffer.byteLength(value, 'utf8') <= 255 &&
    !INVALID_BRANCH_PATTERN.test(value)
  );
}

function computeBlobSha(content: string): { sha: string; byteLength: number; roundTrips: boolean } {
  const bytes = Buffer.from(content, 'utf8');
  return {
    sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
    byteLength: bytes.length,
    roundTrips: bytes.toString('utf8') === content,
  };
}

function snapshotInheritedLayers(inheritedLayers: readonly PolicyLayer[]): readonly PolicyLayer[] {
  const seenScopes = new Set<PolicyLayer['scope']>();
  const snapshots: PolicyLayer[] = [];

  for (let index = 0; index < inheritedLayers.length; index += 1) {
    const parsed = PolicyLayerSchema.parse(inheritedLayers[index]);
    if (seenScopes.has(parsed.scope)) {
      throw new Error(`duplicate policy scope: ${parsed.scope}`);
    }
    seenScopes.add(parsed.scope);

    const values: PolicyLayer['values'] = {
      ...parsed.values,
      ...(parsed.values.mandatoryAgents === undefined
        ? {}
        : { mandatoryAgents: Object.freeze([...parsed.values.mandatoryAgents]) as string[] }),
      ...(parsed.values.allowedProviders === undefined || parsed.values.allowedProviders === null
        ? {}
        : { allowedProviders: Object.freeze([...parsed.values.allowedProviders]) as string[] }),
    };

    snapshots.push(
      Object.freeze({
        scope: parsed.scope,
        version: parsed.version,
        values: Object.freeze(values),
      }),
    );
  }

  return Object.freeze(snapshots);
}

/**
 * Load `.github/multi-agent-review.yml` from a pinned base branch and SHA using a
 * caller-supplied `BaseConfigClient` reader, verify source identity and blob integrity,
 * parse YAML with `parseRepositoryPolicyYaml`, and resolve the repository policy against
 * inherited layers captured before awaiting the reader using the observed blob SHA for
 * provenance.
 *
 * Errors are always rejected without falling back to default policy values.
 * The existing instructions-only admission profile in `review-instructions.ts` is unchanged.
 */
export async function resolveBasePolicy(
  input: ResolveBasePolicyInput,
): Promise<ResolvedBasePolicy> {
  assert(input && typeof input === 'object', 'Invalid base policy input');
  const { binding, baseBranch, baseSha, inheritedLayers, client, signal } = input;
  assert(!signal?.aborted, 'Base policy resolution cancelled');
  assert(binding && typeof binding === 'object', 'Invalid installation binding');
  const bindingApp = binding.app;
  const bindingInstallationId = binding.installationId;
  const bindingRepositoryId = binding.repositoryId;
  const bindingOwner = binding.owner;
  const bindingRepo = binding.repo;

  assert(bindingApp === 'review' || bindingApp === 'planner', 'Invalid installation binding app');
  assert(
    isPositiveSafeInteger(bindingInstallationId) &&
      isPositiveSafeInteger(bindingRepositoryId) &&
      isValidSegment(bindingOwner) &&
      isValidSegment(bindingRepo),
    'Invalid installation binding identity',
  );
  assert(isValidBranch(baseBranch), 'Invalid base branch');
  assert(typeof baseSha === 'string' && SHA_PATTERN.test(baseSha), 'Invalid base SHA');
  assert(Array.isArray(inheritedLayers), 'Invalid inherited policy layers');
  assert(
    client && typeof client === 'object' && typeof client.read === 'function',
    'Invalid base config client',
  );

  const trustedBinding: InstallationBinding = Object.freeze({
    app: bindingApp,
    installationId: bindingInstallationId,
    repositoryId: bindingRepositoryId,
    owner: bindingOwner,
    repo: bindingRepo,
  });
  const layers = snapshotInheritedLayers(inheritedLayers);

  const source = await client.read({ baseBranch, baseSha }, signal);
  assert(!signal?.aborted, 'Base policy resolution cancelled');
  assert(source && typeof source === 'object', 'Invalid base policy source');
  const sourceSnapshot = Object.freeze({
    app: source.app,
    installationId: source.installationId,
    repositoryId: source.repositoryId,
    owner: source.owner,
    repo: source.repo,
    baseBranch: source.baseBranch,
    baseSha: source.baseSha,
    path: source.path,
    blobSha: source.blobSha,
    content: source.content,
  });

  assert(
    sourceSnapshot.app === trustedBinding.app &&
      sourceSnapshot.installationId === trustedBinding.installationId &&
      sourceSnapshot.repositoryId === trustedBinding.repositoryId &&
      sourceSnapshot.owner === trustedBinding.owner &&
      sourceSnapshot.repo === trustedBinding.repo,
    'Base policy source repository mismatch',
  );
  assert(
    sourceSnapshot.baseBranch === baseBranch && sourceSnapshot.baseSha === baseSha,
    'Base policy source base identity mismatch',
  );
  assert(sourceSnapshot.path === BASE_POLICY_PATH, 'Base policy source path mismatch');
  assert(
    typeof sourceSnapshot.blobSha === 'string' && SHA_PATTERN.test(sourceSnapshot.blobSha),
    'Invalid base policy blob SHA',
  );
  assert(typeof sourceSnapshot.content === 'string', 'Invalid base policy content');

  const blob = computeBlobSha(sourceSnapshot.content);
  assert(
    blob.byteLength <= MAX_CONFIG_BYTES && blob.roundTrips && blob.sha === sourceSnapshot.blobSha,
    'Base policy blob integrity mismatch',
  );

  const configuration = parseRepositoryPolicyYaml(sourceSnapshot.content);
  const resolved = resolveRepositoryPolicy(configuration, sourceSnapshot.blobSha, layers);

  return Object.freeze({
    binding: Object.freeze({
      ...trustedBinding,
      baseBranch,
      baseSha,
      path: BASE_POLICY_PATH,
      blobSha: sourceSnapshot.blobSha,
    }),
    configuration: resolved.configuration,
    policy: resolved.policy,
  });
}

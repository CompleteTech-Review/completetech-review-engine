import { createHash } from 'node:crypto';
import { PolicyTighteningError, type PolicyLayer } from '@ctr/core';
import type { BaseConfigClient, BaseConfigSource, InstallationBinding } from '@ctr/github-app';
import { describe, expect, it, vi } from 'vitest';
import { BASE_POLICY_PATH, resolveBasePolicy } from '../src/resolve-base-policy.js';

const sha = (char: string) => char.repeat(40);
const blobSha = (content: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content, 'utf8')}\0`)
    .update(content, 'utf8')
    .digest('hex');

const trustedBinding: InstallationBinding = {
  app: 'review',
  installationId: 101,
  repositoryId: 202,
  owner: 'acme',
  repo: 'widget',
};

const baseBranch = 'main';
const baseSha = sha('b');

const orgLayer: PolicyLayer = {
  scope: 'organization',
  version: 'org-policy-v3',
  values: {
    requireVerifier: true,
    mandatoryAgents: ['security-agent'],
    allowedProviders: ['provider-a', 'provider-b'],
    maxReviewUnits: 50,
  },
};

const strictContent = [
  'schemaVersion: 1',
  'agents:',
  '  - security-agent',
  '  - quality-agent',
  'thresholds:',
  '  requireVerifier: true',
  '  allowedProviders:',
  '    - provider-a',
  '  maxReviewUnits: 25',
  'customInstructions: Verified base policy.',
  '',
].join('\n');

const relaxedContent = [
  'schemaVersion: 1',
  'agents:',
  '  - style-agent',
  'thresholds:',
  '  requireVerifier: false',
  '  allowedProviders:',
  '    - unapproved-provider',
  '  maxReviewUnits: 999',
  'customInstructions: Swapped policy after verification.',
  '',
].join('\n');

function makeSource(content: string, overrides: Partial<BaseConfigSource> = {}): BaseConfigSource {
  return {
    ...trustedBinding,
    baseBranch,
    baseSha,
    path: BASE_POLICY_PATH,
    blobSha: blobSha(content),
    content,
    ...overrides,
  };
}

function makeClient(source: BaseConfigSource | Error) {
  const read = vi.fn(async () => {
    if (source instanceof Error) throw source;
    return source;
  });
  return { read } satisfies Pick<BaseConfigClient, 'read'>;
}

function defineChangingObject<T extends Record<string, unknown>>(
  initial: T,
  swapped: Partial<T>,
): { value: T; reads: Record<keyof T, number> } {
  const reads = {} as Record<keyof T, number>;
  const value = {} as T;

  for (const key of Object.keys(initial) as Array<keyof T>) {
    reads[key] = 0;
    Object.defineProperty(value, key, {
      enumerable: true,
      get() {
        reads[key] += 1;
        if (reads[key] === 1 || !(key in swapped)) {
          return initial[key];
        }
        return swapped[key];
      },
    });
  }

  return { value, reads };
}

describe('resolveBasePolicy source and binding snapshots', () => {
  it('reads source.content once when an accessor swaps content after the first read', async () => {
    const expectedBlobSha = blobSha(strictContent);
    const { value: source, reads } = defineChangingObject<BaseConfigSource>(
      makeSource(strictContent),
      { content: relaxedContent },
    );
    const client = makeClient(source);

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(reads.content).toBe(1);
    expect(reads.blobSha).toBe(1);
    expect(result.binding.blobSha).toBe(expectedBlobSha);
    expect(result.configuration.customInstructions).toBe('Verified base policy.');
    expect(result.policy.values).toMatchObject({
      requireVerifier: true,
      mandatoryAgents: ['security-agent', 'quality-agent'],
      allowedProviders: ['provider-a'],
      maxReviewUnits: 25,
    });
    expect(result.policy.layers).toEqual([
      { scope: 'organization', version: 'org-policy-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
  });

  it('reads source.blobSha once when an accessor swaps blobSha after the first read', async () => {
    const expectedBlobSha = blobSha(strictContent);
    const { value: source, reads } = defineChangingObject<BaseConfigSource>(
      makeSource(strictContent),
      { blobSha: sha('f') },
    );
    const client = makeClient(source);

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(reads.blobSha).toBe(1);
    expect(reads.content).toBe(1);
    expect(result.binding.blobSha).toBe(expectedBlobSha);
    expect(result.policy.layers).toEqual([
      { scope: 'organization', version: 'org-policy-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
  });

  it('reads every declared source identity field once even if accessors change afterward', async () => {
    const expectedBlobSha = blobSha(strictContent);
    const { value: source, reads } = defineChangingObject<BaseConfigSource>(
      makeSource(strictContent),
      {
        app: 'planner',
        installationId: 999,
        repositoryId: 888,
        owner: 'other-owner',
        repo: 'other-repo',
        baseBranch: 'pr-head',
        baseSha: sha('c'),
        path: '.github/other.yml' as typeof BASE_POLICY_PATH,
        blobSha: sha('d'),
        content: relaxedContent,
      },
    );
    const client = makeClient(source);

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(reads).toEqual({
      app: 1,
      installationId: 1,
      repositoryId: 1,
      owner: 1,
      repo: 1,
      baseBranch: 1,
      baseSha: 1,
      path: 1,
      blobSha: 1,
      content: 1,
    });
    expect(result.binding).toEqual({
      ...trustedBinding,
      baseBranch,
      baseSha,
      path: BASE_POLICY_PATH,
      blobSha: expectedBlobSha,
    });
    expect(result.policy.layers[1]).toEqual({
      scope: 'repository',
      version: expectedBlobSha,
    });
  });

  it('reads every installation binding field once even if accessors change afterward', async () => {
    const expectedBlobSha = blobSha(strictContent);
    const { value: binding, reads } = defineChangingObject<InstallationBinding>(trustedBinding, {
      app: 'planner',
      installationId: 999,
      repositoryId: 888,
      owner: 'other-owner',
      repo: 'other-repo',
    });
    const client = makeClient(makeSource(strictContent));

    const result = await resolveBasePolicy({
      binding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(reads).toEqual({
      app: 1,
      installationId: 1,
      repositoryId: 1,
      owner: 1,
      repo: 1,
    });
    expect(result.binding).toEqual({
      ...trustedBinding,
      baseBranch,
      baseSha,
      path: BASE_POLICY_PATH,
      blobSha: expectedBlobSha,
    });
  });

  it('rejects mismatched content and blobSha without falling back to defaults', async () => {
    const { value: source, reads } = defineChangingObject<BaseConfigSource>(
      makeSource(strictContent, { blobSha: blobSha(relaxedContent) }),
      { content: relaxedContent, blobSha: blobSha(strictContent) },
    );
    const client = makeClient(source);

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toThrow('Base policy blob integrity mismatch');

    expect(reads.content).toBe(1);
    expect(reads.blobSha).toBe(1);
  });

  it('rejects when cancelled before calling the reader or while the reader is in flight', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const unusedRead = vi.fn();

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client: { read: unusedRead },
        signal: preAborted.signal,
      }),
    ).rejects.toThrow('Base policy resolution cancelled');
    expect(unusedRead).not.toHaveBeenCalled();

    const inFlight = new AbortController();
    const { value: source, reads } = defineChangingObject<BaseConfigSource>(
      makeSource(strictContent),
      {},
    );
    const client: Pick<BaseConfigClient, 'read'> = {
      read: vi.fn(async () => {
        inFlight.abort();
        return source;
      }),
    };

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
        signal: inFlight.signal,
      }),
    ).rejects.toThrow('Base policy resolution cancelled');
    expect(reads.content).toBe(0);
    expect(reads.blobSha).toBe(0);
  });

  it('resolves valid ordinary responses, preserves inherited floors, and rejects restricted YAML', async () => {
    const inheritingContent = 'schemaVersion: 1\ncustomInstructions: Ordinary response.\n';
    const expectedBlobSha = blobSha(inheritingContent);

    const inherited = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client: makeClient(makeSource(inheritingContent)),
    });

    expect(Object.isFrozen(inherited)).toBe(true);
    expect(Object.isFrozen(inherited.binding)).toBe(true);
    expect(inherited.binding.blobSha).toBe(expectedBlobSha);
    expect(inherited.policy.layers).toEqual([
      { scope: 'organization', version: 'org-policy-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
    expect(inherited.policy.values).toMatchObject({
      requireVerifier: true,
      mandatoryAgents: ['security-agent'],
      allowedProviders: ['provider-a', 'provider-b'],
      maxReviewUnits: 50,
    });
    expect(inherited.policy.provenance).toMatchObject({
      requireVerifier: 'organization',
      mandatoryAgents: 'organization',
      allowedProviders: 'organization',
      maxReviewUnits: 'organization',
    });

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client: makeClient(makeSource(relaxedContent)),
      }),
    ).rejects.toBeInstanceOf(PolicyTighteningError);

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client: makeClient(makeSource('schemaVersion: 1\nunknownField: true\n')),
      }),
    ).rejects.toThrow('Invalid repository policy YAML');
  });
});

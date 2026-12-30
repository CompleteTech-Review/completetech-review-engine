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

describe('resolveBasePolicy', () => {
  it('resolves a stricter valid repository policy from the pinned base branch using blob provenance', async () => {
    const content = [
      'schemaVersion: 1',
      'agents:',
      '  - security-agent',
      '  - quality-agent',
      'thresholds:',
      '  minimumEvidenceLevel: test_reproduced',
      '  minimumSeverity: blocker',
      '  minimumConfidence: 0.9',
      '  maxInlineComments: 5',
      '  requireVerifier: true',
      '  requireDataIsolation: true',
      '  allowedProviders:',
      '    - provider-a',
      '  maxReviewUnits: 25',
      'customInstructions: Focus on authentication boundaries.',
      '',
    ].join('\n');
    const expectedBlobSha = blobSha(content);
    const client = makeClient(makeSource(content));

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(client.read).toHaveBeenCalledTimes(1);
    expect(client.read).toHaveBeenCalledWith({ baseBranch, baseSha }, undefined);
    expect(result.binding).toEqual({
      ...trustedBinding,
      baseBranch,
      baseSha,
      path: BASE_POLICY_PATH,
      blobSha: expectedBlobSha,
    });
    expect(result.configuration.customInstructions).toBe('Focus on authentication boundaries.');
    expect(result.policy.values).toEqual({
      minimumEvidenceLevel: 'test_reproduced',
      minimumSeverity: 'blocker',
      minimumConfidence: 0.9,
      maxInlineComments: 5,
      requireVerifier: true,
      requireDataIsolation: true,
      mandatoryAgents: ['security-agent', 'quality-agent'],
      allowedProviders: ['provider-a'],
      maxReviewUnits: 25,
    });
    expect(result.policy.layers).toEqual([
      { scope: 'organization', version: 'org-policy-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
    expect(result.policy.provenance.requireVerifier).toBe('repository');
    expect(result.policy.provenance.mandatoryAgents).toBe('repository');
    expect(result.policy.provenance.allowedProviders).toBe('repository');
    expect(result.policy.provenance.maxReviewUnits).toBe('repository');
  });

  it('inherits organization constraints when repository policy omits threshold fields', async () => {
    const content = 'schemaVersion: 1\ncustomInstructions: Keep comments concise.\n';
    const expectedBlobSha = blobSha(content);
    const client = makeClient(makeSource(content));

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    expect(result.policy.values.requireVerifier).toBe(true);
    expect(result.policy.values.mandatoryAgents).toEqual(['security-agent']);
    expect(result.policy.values.allowedProviders).toEqual(['provider-a', 'provider-b']);
    expect(result.policy.values.maxReviewUnits).toBe(50);
    expect(result.policy.provenance.requireVerifier).toBe('organization');
    expect(result.policy.provenance.mandatoryAgents).toBe('organization');
    expect(result.policy.provenance.allowedProviders).toBe('organization');
    expect(result.policy.provenance.maxReviewUnits).toBe('organization');
    expect(result.policy.layers).toEqual([
      { scope: 'organization', version: 'org-policy-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
  });

  it('ignores a head-only relaxation because it reads only from the pinned base SHA', async () => {
    const baseContent = [
      'schemaVersion: 1',
      'agents:',
      '  - security-agent',
      'thresholds:',
      '  requireVerifier: true',
      '  allowedProviders:',
      '    - provider-a',
      '  maxReviewUnits: 30',
      '',
    ].join('\n');
    const headOnlyContent = [
      'schemaVersion: 1',
      'agents:',
      '  - style-agent',
      'thresholds:',
      '  requireVerifier: false',
      '  allowedProviders:',
      '    - provider-a',
      '    - unapproved-provider',
      '  maxReviewUnits: 500',
      '',
    ].join('\n');
    const headSha = sha('f');
    const read = vi.fn(async (request: { baseBranch: string; baseSha: string }) => {
      if (request.baseSha === headSha) {
        return makeSource(headOnlyContent, { baseSha: headSha });
      }
      return makeSource(baseContent);
    });

    const result = await resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client: { read },
    });

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith({ baseBranch, baseSha }, undefined);
    expect(result.binding.baseSha).toBe(baseSha);
    expect(result.binding.blobSha).toBe(blobSha(baseContent));
    expect(result.policy.values.requireVerifier).toBe(true);
    expect(result.policy.values.mandatoryAgents).toEqual(['security-agent']);
    expect(result.policy.values.allowedProviders).toEqual(['provider-a']);
    expect(result.policy.values.maxReviewUnits).toBe(30);
  });

  it('rejects disabling an organization verifier requirement', async () => {
    const content = 'schemaVersion: 1\nthresholds:\n  requireVerifier: false\n';
    const client = makeClient(makeSource(content));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PolicyTighteningError &&
        error.field === 'requireVerifier' &&
        error.scope === 'repository' &&
        error.previous === true &&
        error.attempted === false
      );
    });
  });

  it('rejects removing an organization mandatory agent', async () => {
    const content = 'schemaVersion: 1\nagents:\n  - quality-agent\n';
    const client = makeClient(makeSource(content));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PolicyTighteningError &&
        error.field === 'mandatoryAgents' &&
        error.scope === 'repository' &&
        error.attempted instanceof Array &&
        error.attempted.includes('quality-agent')
      );
    });
  });

  it('rejects expanding the organization provider restriction', async () => {
    const content = [
      'schemaVersion: 1',
      'thresholds:',
      '  allowedProviders:',
      '    - provider-a',
      '    - unapproved-provider',
      '',
    ].join('\n');
    const client = makeClient(makeSource(content));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PolicyTighteningError &&
        error.field === 'allowedProviders' &&
        error.scope === 'repository'
      );
    });
  });

  it('rejects raising the organization spend ceiling', async () => {
    const content = 'schemaVersion: 1\nthresholds:\n  maxReviewUnits: 51\n';
    const client = makeClient(makeSource(content));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PolicyTighteningError &&
        error.field === 'maxReviewUnits' &&
        error.scope === 'repository' &&
        error.previous === 50 &&
        error.attempted === 51
      );
    });
  });

  it.each([
    ['app', { app: 'planner' as const }],
    ['installationId', { installationId: 999 }],
    ['repositoryId', { repositoryId: 888 }],
    ['owner', { owner: 'other-org' }],
    ['repo', { repo: 'other-repo' }],
    ['baseBranch', { baseBranch: 'feature/bypass' }],
    ['baseSha', { baseSha: sha('c') }],
    ['path', { path: '.github/other.yml' as typeof BASE_POLICY_PATH }],
    ['blobSha', { blobSha: sha('d') }],
  ])('rejects a mismatched %s in the returned base config source', async (_field, override) => {
    const content = 'schemaVersion: 1\n';
    const client = makeClient(makeSource(content, override));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toThrow();
  });

  it('rejects malformed YAML without falling back to defaults', async () => {
    const content = 'schemaVersion: 1\nunknownField: true\n';
    const client = makeClient(makeSource(content));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toThrow('Invalid repository policy YAML');
  });

  it('propagates reader errors without falling back to defaults', async () => {
    const client = makeClient(new Error('GitHub base config unavailable'));

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      }),
    ).rejects.toThrow('GitHub base config unavailable');
  });

  it('rejects an already-aborted signal without calling the reader', async () => {
    const controller = new AbortController();
    controller.abort();
    const read = vi.fn();

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client: { read },
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects invalid binding or base identity inputs without calling the reader', async () => {
    const read = vi.fn();

    await expect(
      resolveBasePolicy({
        binding: { ...trustedBinding, installationId: 0 },
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client: { read },
      }),
    ).rejects.toThrow();
    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch: 'main with space',
        baseSha,
        inheritedLayers: [orgLayer],
        client: { read },
      }),
    ).rejects.toThrow();
    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha: 'not-a-sha',
        inheritedLayers: [orgLayer],
        client: { read },
      }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

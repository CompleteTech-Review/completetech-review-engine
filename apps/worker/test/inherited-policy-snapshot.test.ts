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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createDeferredClient(deferred: Deferred<BaseConfigSource>) {
  const read = vi.fn(() => deferred.promise);
  return { read } satisfies Pick<BaseConfigClient, 'read'>;
}

describe('resolveBasePolicy inherited policy snapshot', () => {
  it('retains original effective policy, layer order, versions, and blob provenance when caller mutates nested objects during read', async () => {
    const platformAgents = ['platform-agent'];
    const platformProviders = ['provider-a', 'provider-b', 'provider-c'];
    const orgAgents = ['platform-agent', 'security-agent'];
    const orgProviders = ['provider-a', 'provider-b'];

    const platformLayer: PolicyLayer = {
      scope: 'platform',
      version: 'platform-v1',
      values: {
        minimumEvidenceLevel: 'static_tool',
        minimumSeverity: 'high',
        minimumConfidence: 0.75,
        maxInlineComments: 10,
        requireVerifier: true,
        requireDataIsolation: true,
        mandatoryAgents: platformAgents,
        allowedProviders: platformProviders,
        maxReviewUnits: 100,
      },
    };
    const orgLayer: PolicyLayer = {
      scope: 'organization',
      version: 'org-v3',
      values: {
        minimumEvidenceLevel: 'test_reproduced',
        minimumSeverity: 'blocker',
        minimumConfidence: 0.85,
        maxInlineComments: 8,
        requireVerifier: true,
        mandatoryAgents: orgAgents,
        allowedProviders: orgProviders,
        maxReviewUnits: 50,
      },
    };

    // Pass layers out of canonical scope order to verify resolution order and original identities.
    const inheritedLayers: PolicyLayer[] = [orgLayer, platformLayer];
    const deferred = createDeferred<BaseConfigSource>();
    const client = createDeferredClient(deferred);

    const pending = resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers,
      client,
    });

    expect(client.read).toHaveBeenCalledTimes(1);
    expect(client.read).toHaveBeenCalledWith({ baseBranch, baseSha }, undefined);

    // Mutate array, nested layer objects, versions, scopes, scalar thresholds, and nested lists.
    orgAgents.length = 0;
    orgAgents.push('optional-agent');
    orgProviders.push('unapproved-provider');
    orgLayer.version = 'org-mutated';
    orgLayer.values.requireVerifier = false;
    orgLayer.values.minimumEvidenceLevel = 'model_inferred';
    orgLayer.values.minimumSeverity = 'info';
    orgLayer.values.minimumConfidence = 0.1;
    orgLayer.values.maxInlineComments = 100;
    orgLayer.values.maxReviewUnits = 9999;

    platformAgents.length = 0;
    platformProviders.push('shadow-provider');
    platformLayer.version = 'platform-mutated';
    platformLayer.values.requireDataIsolation = false;
    platformLayer.values.allowedProviders = null;

    inheritedLayers.reverse();
    inheritedLayers.pop();

    const content = 'schemaVersion: 1\ncustomInstructions: Keep review focused.\n';
    const expectedBlobSha = blobSha(content);
    deferred.resolve(makeSource(content));

    const result = await pending;

    expect(result.binding).toEqual({
      ...trustedBinding,
      baseBranch,
      baseSha,
      path: BASE_POLICY_PATH,
      blobSha: expectedBlobSha,
    });
    expect(result.configuration.customInstructions).toBe('Keep review focused.');
    expect(result.policy.values).toEqual({
      minimumEvidenceLevel: 'test_reproduced',
      minimumSeverity: 'blocker',
      minimumConfidence: 0.85,
      maxInlineComments: 8,
      requireVerifier: true,
      requireDataIsolation: true,
      mandatoryAgents: ['platform-agent', 'security-agent'],
      allowedProviders: ['provider-a', 'provider-b'],
      maxReviewUnits: 50,
    });
    expect(result.policy.layers).toEqual([
      { scope: 'platform', version: 'platform-v1' },
      { scope: 'organization', version: 'org-v3' },
      { scope: 'repository', version: expectedBlobSha },
    ]);
    expect(result.policy.provenance.requireDataIsolation).toBe('platform');
    expect(result.policy.provenance.requireVerifier).toBe('organization');
    expect(result.policy.provenance.mandatoryAgents).toBe('organization');
    expect(result.policy.provenance.allowedProviders).toBe('organization');
    expect(result.policy.provenance.maxReviewUnits).toBe('organization');
  });

  it('rejects a base config that violates the original floor even after caller relaxes nested layers', async () => {
    const cases: Array<{
      name: string;
      content: string;
      field: keyof PolicyLayer['values'];
      mutate: (layer: PolicyLayer) => void;
    }> = [
      {
        name: 'requireVerifier',
        content: 'schemaVersion: 1\nthresholds:\n  requireVerifier: false\n',
        field: 'requireVerifier',
        mutate: (layer) => {
          layer.values.requireVerifier = false;
        },
      },
      {
        name: 'mandatoryAgents',
        content: 'schemaVersion: 1\nagents:\n  - quality-agent\n',
        field: 'mandatoryAgents',
        mutate: (layer) => {
          if (layer.values.mandatoryAgents) {
            layer.values.mandatoryAgents.length = 0;
          }
        },
      },
      {
        name: 'allowedProviders',
        content: [
          'schemaVersion: 1',
          'thresholds:',
          '  allowedProviders:',
          '    - provider-a',
          '    - unapproved-provider',
          '',
        ].join('\n'),
        field: 'allowedProviders',
        mutate: (layer) => {
          layer.values.allowedProviders?.push('unapproved-provider');
        },
      },
      {
        name: 'maxReviewUnits',
        content: 'schemaVersion: 1\nthresholds:\n  maxReviewUnits: 51\n',
        field: 'maxReviewUnits',
        mutate: (layer) => {
          layer.values.maxReviewUnits = 500;
        },
      },
      {
        name: 'minimumConfidence',
        content: 'schemaVersion: 1\nthresholds:\n  minimumConfidence: 0.5\n',
        field: 'minimumConfidence',
        mutate: (layer) => {
          layer.values.minimumConfidence = 0.1;
        },
      },
    ];

    for (const testCase of cases) {
      const orgLayer: PolicyLayer = {
        scope: 'organization',
        version: 'org-floor-v1',
        values: {
          requireVerifier: true,
          mandatoryAgents: ['security-agent'],
          allowedProviders: ['provider-a', 'provider-b'],
          maxReviewUnits: 50,
          minimumConfidence: 0.85,
        },
      };
      const deferred = createDeferred<BaseConfigSource>();
      const client = createDeferredClient(deferred);

      const pending = resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [orgLayer],
        client,
      });

      testCase.mutate(orgLayer);
      deferred.resolve(makeSource(testCase.content));

      await expect(pending, testCase.name).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof PolicyTighteningError &&
          error.field === testCase.field &&
          error.scope === 'repository',
      );
    }
  });

  it('isolates two overlapping calls sharing mutable inherited layer state with different effective constraints', async () => {
    const sharedAgents = ['security-agent'];
    const sharedProviders = ['provider-a'];
    const sharedOrgLayer: PolicyLayer = {
      scope: 'organization',
      version: 'org-strict-v1',
      values: {
        requireVerifier: true,
        mandatoryAgents: sharedAgents,
        allowedProviders: sharedProviders,
        maxReviewUnits: 20,
      },
    };
    const sharedLayers: PolicyLayer[] = [sharedOrgLayer];

    const deferredA = createDeferred<BaseConfigSource>();
    const deferredB = createDeferred<BaseConfigSource>();
    const clientA = createDeferredClient(deferredA);
    const clientB = createDeferredClient(deferredB);

    const baseShaA = sha('a');
    const baseShaB = sha('c');

    const pendingA = resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha: baseShaA,
      inheritedLayers: sharedLayers,
      client: clientA,
    });

    // Mutate the shared layer object and its nested lists before starting call B.
    sharedOrgLayer.version = 'org-relaxed-v2';
    sharedOrgLayer.values.requireVerifier = false;
    sharedOrgLayer.values.maxReviewUnits = 100;
    sharedAgents.length = 0;
    sharedAgents.push('quality-agent');
    sharedProviders.push('provider-b');

    const pendingB = resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha: baseShaB,
      inheritedLayers: sharedLayers,
      client: clientB,
    });

    // Mutate again while both deferred reads are in flight.
    sharedOrgLayer.version = 'org-drift-v3';
    sharedOrgLayer.values.maxReviewUnits = 9999;
    sharedAgents.push('extra-agent');
    sharedProviders.push('provider-c');
    sharedLayers.length = 0;

    const contentB = 'schemaVersion: 1\ncustomInstructions: Call B.\n';
    const contentA = 'schemaVersion: 1\ncustomInstructions: Call A.\n';

    // Resolve B before A to verify order independence.
    deferredB.resolve(makeSource(contentB, { baseSha: baseShaB }));
    deferredA.resolve(makeSource(contentA, { baseSha: baseShaA }));

    const [resultA, resultB] = await Promise.all([pendingA, pendingB]);

    expect(resultA.binding.baseSha).toBe(baseShaA);
    expect(resultA.binding.blobSha).toBe(blobSha(contentA));
    expect(resultA.policy.layers).toEqual([
      { scope: 'organization', version: 'org-strict-v1' },
      { scope: 'repository', version: blobSha(contentA) },
    ]);
    expect(resultA.policy.values.requireVerifier).toBe(true);
    expect(resultA.policy.values.mandatoryAgents).toEqual(['security-agent']);
    expect(resultA.policy.values.allowedProviders).toEqual(['provider-a']);
    expect(resultA.policy.values.maxReviewUnits).toBe(20);

    expect(resultB.binding.baseSha).toBe(baseShaB);
    expect(resultB.binding.blobSha).toBe(blobSha(contentB));
    expect(resultB.policy.layers).toEqual([
      { scope: 'organization', version: 'org-relaxed-v2' },
      { scope: 'repository', version: blobSha(contentB) },
    ]);
    expect(resultB.policy.values.requireVerifier).toBe(false);
    expect(resultB.policy.values.mandatoryAgents).toEqual(['quality-agent']);
    expect(resultB.policy.values.allowedProviders).toEqual(['provider-a', 'provider-b']);
    expect(resultB.policy.values.maxReviewUnits).toBe(100);
  });

  it('rejects invalid inherited layers, duplicate scopes, and sparse arrays without calling the reader', async () => {
    const read = vi.fn();
    const client: Pick<BaseConfigClient, 'read'> = { read };

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [
          {
            scope: 'organization',
            version: 'org-v1',
            values: { unknownField: true } as unknown as PolicyLayer['values'],
          },
        ],
        client,
      }),
    ).rejects.toThrow();

    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: [
          { scope: 'organization', version: 'org-v1', values: {} },
          { scope: 'organization', version: 'org-v2', values: {} },
        ],
        client,
      }),
    ).rejects.toThrow('duplicate policy scope: organization');

    const sparseLayers = new Array<PolicyLayer>(1);
    await expect(
      resolveBasePolicy({
        binding: trustedBinding,
        baseBranch,
        baseSha,
        inheritedLayers: sparseLayers,
        client,
      }),
    ).rejects.toThrow();

    expect(read).not.toHaveBeenCalled();
  });

  it('continues to reject malformed YAML after a deferred read without falling back to defaults', async () => {
    const orgLayer: PolicyLayer = {
      scope: 'organization',
      version: 'org-v1',
      values: { requireVerifier: true },
    };
    const deferred = createDeferred<BaseConfigSource>();
    const client = createDeferredClient(deferred);

    const pending = resolveBasePolicy({
      binding: trustedBinding,
      baseBranch,
      baseSha,
      inheritedLayers: [orgLayer],
      client,
    });

    orgLayer.values.requireVerifier = false;
    deferred.resolve(makeSource('schemaVersion: 1\nunknownField: true\n'));

    await expect(pending).rejects.toThrow('Invalid repository policy YAML');
  });
});

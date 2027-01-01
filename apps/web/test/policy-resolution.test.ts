import { resolveRepositoryPolicyOverride, type PolicyLayer } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import { resolvePolicyPreview } from '../app/dashboard-preview/policy-resolution';

const inherited: PolicyLayer[] = [
  { scope: 'platform', version: 'platform-1', values: { requireVerifier: true } },
  {
    scope: 'organization',
    version: 'org-2',
    values: {
      mandatoryAgents: ['security'],
      maxReviewUnits: 25,
      allowedProviders: ['alpha', 'beta'],
    },
  },
];
const input = {
  inherited,
  baseVersion: 'file-3',
  file: { schemaVersion: 1, thresholds: { minimumConfidence: 0.85, maxReviewUnits: 15 } },
  overrideVersion: 'override-4',
  override: {
    agents: ['security', 'audit', 'audit'],
    thresholds: {
      minimumConfidence: 0.8,
      maxReviewUnits: 12,
      requireVerifier: false,
      allowedProviders: ['gamma'],
      maxInlineComments: 0,
      requireDataIsolation: true,
    },
  },
};

describe('repository policy comparison', () => {
  it('shows the resolver results for mixed overrides without treating inherited values as file settings', () => {
    const preview = resolvePolicyPreview(input);
    expect(preview).toMatchObject({ baseVersion: 'file-3', overrideVersion: 'override-4' });
    const resolved = resolveRepositoryPolicyOverride(
      input.file,
      input.baseVersion,
      inherited,
      input.override,
      input.overrideVersion,
    );
    if (!preview) throw new Error('Expected a valid comparison');
    const { rows } = preview;
    expect(Object.fromEntries(rows.map((row) => [row.field, row.effective]))).toEqual(
      resolved.values,
    );
    expect(
      rows
        .filter((row) => row.resolution.includes('Rejected'))
        .map((row) => row.field)
        .sort(),
    ).toEqual(resolved.conflicts.map((conflict) => conflict.field).sort());

    expect(rows.find((row) => row.field === 'minimumConfidence')).toMatchObject({
      inherited: 0.7,
      file: 0.85,
      attempted: 0.8,
      effective: 0.85,
      source: 'Base file',
    });
    expect(rows.find((row) => row.field === 'requireVerifier')).toMatchObject({
      inherited: true,
      file: undefined,
      attempted: false,
      effective: true,
      source: 'Platform',
    });
    expect(rows.find((row) => row.field === 'allowedProviders')).toMatchObject({
      file: undefined,
      attempted: ['gamma'],
      effective: ['alpha', 'beta'],
      source: 'Organization',
    });
    expect(rows.find((row) => row.field === 'maxReviewUnits')).toMatchObject({
      inherited: 25,
      file: 15,
      attempted: 12,
      effective: 12,
      source: 'Server',
    });
    expect(rows.find((row) => row.field === 'maxInlineComments')).toMatchObject({
      attempted: 0,
      effective: 0,
      source: 'Server',
    });
    expect(rows.find((row) => row.field === 'mandatoryAgents')).toMatchObject({
      inherited: ['security'],
      file: undefined,
      attempted: ['security', 'audit', 'audit'],
      effective: ['security', 'audit'],
      source: 'Organization + Server',
    });
  });

  it('distinguishes accepted equality, empty lists, explicit false and absent settings', () => {
    const preview = resolvePolicyPreview({
      ...input,
      inherited: [],
      file: { schemaVersion: 1, thresholds: { maxInlineComments: 0, requireVerifier: false } },
      override: { thresholds: { maxInlineComments: 0, allowedProviders: [] } },
    });
    expect(preview?.rows.find((row) => row.field === 'maxInlineComments')).toMatchObject({
      file: 0,
      attempted: 0,
      effective: 0,
      source: 'Server',
      resolution: 'Accepted. Matches the base value.',
    });
    expect(preview?.rows.find((row) => row.field === 'requireVerifier')).toMatchObject({
      file: false,
      attempted: undefined,
      effective: false,
      source: 'Base file',
    });
    expect(preview?.rows.find((row) => row.field === 'allowedProviders')).toMatchObject({
      inherited: null,
      file: undefined,
      attempted: [],
      effective: [],
      source: 'Server',
    });
    expect(preview?.rows.find((row) => row.field === 'maxReviewUnits')).toMatchObject({
      inherited: null,
      file: undefined,
      attempted: undefined,
      effective: null,
      source: 'Default',
    });
  });

  it('keeps the inherited agent source when the server only repeats an existing requirement', () => {
    const preview = resolvePolicyPreview({ ...input, override: { agents: ['security'] } });
    expect(preview?.rows.find((row) => row.field === 'mandatoryAgents')).toMatchObject({
      attempted: ['security'],
      effective: ['security'],
      source: 'Organization',
      resolution: 'Accepted. All proposed agents are already mandatory.',
    });
  });

  it('does not produce partial results for an invalid override, base file or revision', () => {
    expect(
      resolvePolicyPreview({ ...input, override: { thresholds: { minimumConfidence: 2 } } }),
    ).toBeNull();
    expect(
      resolvePolicyPreview({ ...input, file: { schemaVersion: 1, agents: ['audit'] } }),
    ).toBeNull();
    expect(resolvePolicyPreview({ ...input, overrideVersion: '' })).toBeNull();
  });
});

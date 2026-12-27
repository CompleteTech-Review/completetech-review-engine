import { describe, expect, it } from 'vitest';
import { previewRepositoryPolicyChange } from '../src/repository-policy-change-preview.js';
import type { PolicyLayer } from '../src/policy-resolution.js';

const inherited: PolicyLayer[] = [
  {
    scope: 'organization',
    version: '1',
    values: {
      mandatoryAgents: ['security'],
      minimumConfidence: 0.8,
      requireVerifier: true,
      maxReviewUnits: 10,
      allowedProviders: ['approved'],
    },
  },
];
const current = { schemaVersion: 1, agents: ['security', 'old'] };

describe('repository policy change preview', () => {
  it('compares effective agents and permits removing repository-only agents', () => {
    expect(
      previewRepositoryPolicyChange(
        current,
        { schemaVersion: 1, agents: ['new', 'security', 'new'] },
        '1',
        inherited,
      ),
    ).toEqual({ allowed: true, addedAgents: ['new'], removedAgents: ['old'] });
  });
  it('uses inherited agents for omitted settings', () => {
    expect(previewRepositoryPolicyChange(current, { schemaVersion: 1 }, '1', inherited)).toEqual({
      allowed: true,
      addedAgents: [],
      removedAgents: ['old'],
    });
  });
  it.each([
    [{ agents: ['new'] }, 'mandatoryAgents'],
    [{ thresholds: { minimumConfidence: 0.7 } }, 'minimumConfidence'],
    [{ thresholds: { requireVerifier: false } }, 'requireVerifier'],
    [{ thresholds: { maxReviewUnits: 11 } }, 'maxReviewUnits'],
    [{ thresholds: { allowedProviders: ['approved', 'other'] } }, 'allowedProviders'],
  ])('blocks inherited policy relaxation %#', (change, field) => {
    expect(
      previewRepositoryPolicyChange(current, { schemaVersion: 1, ...change }, '1', inherited),
    ).toEqual({ allowed: false, field });
  });
  it('rejects invalid inputs and invalid current or inherited policy rather than approving', () => {
    expect(() =>
      previewRepositoryPolicyChange(current, { schemaVersion: 1, agents: [] }, '1', inherited),
    ).toThrow();
    expect(() =>
      previewRepositoryPolicyChange({ schemaVersion: 1, agents: ['old'] }, current, '1', inherited),
    ).toThrow();
    expect(() =>
      previewRepositoryPolicyChange(current, current, '1', [...inherited, inherited[0]!]),
    ).toThrow();
  });
});

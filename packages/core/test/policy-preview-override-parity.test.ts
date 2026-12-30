import { describe, expect, it } from 'vitest';
import { previewRepositoryPolicyChange } from '../src/repository-policy-change-preview.js';
import { resolveRepositoryPolicyOverride } from '../src/repository-policy-override.js';
import { resolveRepositoryPolicy } from '../src/repository-policy.js';
import type { PolicyLayer } from '../src/policy-resolution.js';

const inherited: PolicyLayer[] = [
  {
    scope: 'platform',
    version: 'platform-7',
    values: {
      minimumConfidence: 0.7,
      maxInlineComments: 10,
      requireVerifier: true,
      allowedProviders: ['alpha', 'beta', 'gamma'],
      maxReviewUnits: 30,
      mandatoryAgents: ['security'],
    },
  },
  {
    scope: 'organization',
    version: 'org-4',
    values: {
      minimumConfidence: 0.8,
      maxInlineComments: 8,
      requireDataIsolation: true,
      allowedProviders: ['alpha', 'beta'],
      maxReviewUnits: 20,
      mandatoryAgents: ['security', 'privacy'],
    },
  },
];

const currentFile = {
  schemaVersion: 1,
  agents: ['security', 'privacy', 'repository-only'],
  thresholds: {
    minimumConfidence: 0.82,
    maxInlineComments: 7,
    requireVerifier: true,
    requireDataIsolation: true,
    allowedProviders: ['alpha', 'beta'],
    maxReviewUnits: 18,
  },
};

function agentDelta(before: readonly string[], after: readonly string[]) {
  const oldAgents = new Set(before);
  const newAgents = new Set(after);
  return {
    allowed: true as const,
    addedAgents: [...newAgents].filter((agent) => !oldAgents.has(agent)).sort(),
    removedAgents: [...oldAgents].filter((agent) => !newAgents.has(agent)).sort(),
  };
}

describe('repository policy preview and server override parity', () => {
  it('matches preview agent deltas to direct effective resolution for permitted files', () => {
    const proposedFiles = [
      {
        schemaVersion: 1,
        agents: ['security', 'privacy', 'repository-only', 'reliability'],
        thresholds: {
          minimumConfidence: 0.9,
          maxInlineComments: 4,
          requireVerifier: true,
          requireDataIsolation: true,
          allowedProviders: ['alpha'],
          maxReviewUnits: 10,
        },
      },
      { schemaVersion: 1, agents: ['security', 'privacy'] },
    ];
    const current = resolveRepositoryPolicy(currentFile, 'file-current', inherited).policy;

    for (const [index, proposed] of proposedFiles.entries()) {
      const resolved = resolveRepositoryPolicy(
        proposed,
        `file-proposed-${index}`,
        inherited,
      ).policy;
      expect(
        previewRepositoryPolicyChange(currentFile, proposed, 'file-current', inherited),
      ).toEqual(agentDelta(current.values.mandatoryAgents, resolved.values.mandatoryAgents));
    }

    const stricter = resolveRepositoryPolicy(proposedFiles[0], 'file-proposed-0', inherited).policy;
    expect(stricter.values).toMatchObject({
      mandatoryAgents: ['security', 'privacy', 'repository-only', 'reliability'],
      minimumConfidence: 0.9,
      maxInlineComments: 4,
      requireVerifier: true,
      requireDataIsolation: true,
      allowedProviders: ['alpha'],
      maxReviewUnits: 10,
    });
    expect(
      previewRepositoryPolicyChange(currentFile, proposedFiles[1], 'file-current', inherited),
    ).toEqual({ allowed: true, addedAgents: [], removedAgents: ['repository-only'] });
  });

  it('refuses a file that violates an inherited floor', () => {
    const proposed = {
      schemaVersion: 1,
      agents: ['security'],
      thresholds: {
        minimumConfidence: 0.79,
        requireVerifier: false,
        allowedProviders: ['alpha', 'beta', 'gamma'],
        maxReviewUnits: 21,
      },
    };
    expect(previewRepositoryPolicyChange(currentFile, proposed, 'file-current', inherited)).toEqual(
      { allowed: false, field: 'minimumConfidence' },
    );
    expect(() => resolveRepositoryPolicy(proposed, 'file-proposed', inherited)).toThrow(
      /cannot relax minimumConfidence/,
    );
  });

  it('retains safe override tightenings and reports each weaker field against effective base values', () => {
    const result = resolveRepositoryPolicyOverride(
      currentFile,
      'file-current',
      inherited,
      {
        agents: ['availability'],
        thresholds: {
          minimumConfidence: 0.9,
          maxInlineComments: 5,
          requireVerifier: false,
          requireDataIsolation: true,
          allowedProviders: ['alpha'],
          maxReviewUnits: 12,
        },
      },
      'server-override-9',
    );

    expect(result.values).toMatchObject({
      mandatoryAgents: ['security', 'privacy', 'repository-only', 'availability'],
      minimumConfidence: 0.9,
      maxInlineComments: 5,
      requireVerifier: true,
      requireDataIsolation: true,
      allowedProviders: ['alpha'],
      maxReviewUnits: 12,
    });
    expect(result.conflicts).toEqual([
      {
        field: 'requireVerifier',
        baseValue: true,
        serverValue: false,
        effectiveValue: true,
      },
    ]);
    expect(result.baseVersion).toBe('file-current');
    expect(result.overrideVersion).toBe('server-override-9');
  });
});

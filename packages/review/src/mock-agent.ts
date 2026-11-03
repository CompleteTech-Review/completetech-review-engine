import { AgentManifestSchema, type AgentManifest } from '@ctr/core';

/**
 * One deterministic agent used to prove the M0 review path.
 *
 * The manifest is parsed and frozen at module load, so a run cannot mutate the
 * definition it executed under. Real agents are loaded from versioned manifests by
 * the registry; the mock keeps the same shape so the pipeline can be replaced
 * without changing its callers.
 */
export const MOCK_AGENT: AgentManifest = Object.freeze(
  AgentManifestSchema.parse({
    key: 'mock-reviewer',
    name: 'Mock Reviewer',
    version: '1.0.0',
    disciplines: ['correctness', 'security', 'tests'],
    appliesTo: ['**/*.ts', '**/*.tsx'],
    evidenceLevels: ['tool_verified', 'model_inferred'],
    severityMap: {
      'security/no-eval': 'blocker',
      'tests/missing': 'medium',
    },
    budgetWeight: 1,
  }),
);

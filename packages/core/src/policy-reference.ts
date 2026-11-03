import { DEFAULT_POLICY, type PolicyDocument, type PolicyScope } from './policy-resolution.js';

export type PolicyDefaultValue = string | number | boolean | readonly string[] | null;

export interface PolicySettingReference {
  readonly key: keyof PolicyDocument;
  readonly label: string;
  readonly description: string;
  readonly defaultValue: PolicyDefaultValue;
}

/** Customer-facing reference for every resolved policy setting. */
export const POLICY_SETTING_REFERENCE: readonly PolicySettingReference[] = Object.freeze([
  {
    key: 'minimumEvidenceLevel',
    label: 'Minimum evidence level',
    description:
      'The weakest evidence that may still block. Values are model_inferred, static_tool, test_reproduced and runtime_verified.',
    defaultValue: DEFAULT_POLICY.minimumEvidenceLevel,
  },
  {
    key: 'minimumSeverity',
    label: 'Minimum severity',
    description: 'The lowest finding severity that can block. Values are info through blocker.',
    defaultValue: DEFAULT_POLICY.minimumSeverity,
  },
  {
    key: 'minimumConfidence',
    label: 'Minimum confidence',
    description: 'The confidence a finding needs to block, from 0 to 1.',
    defaultValue: DEFAULT_POLICY.minimumConfidence,
  },
  {
    key: 'maxInlineComments',
    label: 'Inline comment budget',
    description: 'The maximum number of inline comments published on one review, from 0 to 100.',
    defaultValue: DEFAULT_POLICY.maxInlineComments,
  },
  {
    key: 'requireVerifier',
    label: 'Require verifier',
    description: 'Require an independent verifier tier before a finding can block.',
    defaultValue: DEFAULT_POLICY.requireVerifier,
  },
  {
    key: 'requireDataIsolation',
    label: 'Require data isolation',
    description: 'Require tenant data isolation controls for the review.',
    defaultValue: DEFAULT_POLICY.requireDataIsolation,
  },
  {
    key: 'mandatoryAgents',
    label: 'Mandatory agents',
    description: 'Agent keys that must run for every review covered by the policy.',
    defaultValue: DEFAULT_POLICY.mandatoryAgents,
  },
  {
    key: 'allowedProviders',
    label: 'Allowed providers',
    description: 'Provider allowlist; null permits every configured provider.',
    defaultValue: DEFAULT_POLICY.allowedProviders,
  },
  {
    key: 'maxReviewUnits',
    label: 'Maximum review units',
    description: 'The review-unit cap; null means no platform cap.',
    defaultValue: DEFAULT_POLICY.maxReviewUnits,
  },
]);

export interface PolicyScopeReference {
  readonly scope: PolicyScope;
  readonly description: string;
}

/** Resolution order and customer-facing meaning of the six policy scopes. */
export const POLICY_SCOPE_REFERENCE: readonly PolicyScopeReference[] = Object.freeze([
  {
    scope: 'platform',
    description: 'The built-in platform floor; every later scope may only tighten it.',
  },
  {
    scope: 'organization',
    description: 'Organization-wide policy for every repository in the tenant.',
  },
  {
    scope: 'repository',
    description: 'Repository policy and base-branch configuration.',
  },
  {
    scope: 'workflow',
    description: 'The versioned workflow or preset selected for the review.',
  },
  {
    scope: 'agent',
    description: 'Constraints for a specific specialist agent.',
  },
  {
    scope: 'request',
    description: 'Admission-time request constraints; the final tighten-only layer.',
  },
]);

import {
  previewRepositoryPolicyChange,
  resolveRepositoryPolicy,
  type PolicyLayer,
  type PolicyDocument,
} from '@ctr/core';

export const exampleInheritedPolicy: readonly PolicyLayer[] = [
  {
    scope: 'organization',
    version: 'example-org-v1',
    values: {
      mandatoryAgents: ['security'],
      requireVerifier: true,
      allowedProviders: ['approved-provider'],
      maxReviewUnits: 20,
    },
  },
];

const sourceLabels = {
  default: 'Resolver default',
  platform: 'Platform policy',
  organization: 'Organization policy',
  repository: 'Repository file',
  workflow: 'Workflow policy',
  agent: 'Agent policy',
  request: 'Request policy',
} as const;

const currentConfiguration = {
  schemaVersion: 1,
  thresholds: { maxReviewUnits: 12, minimumConfidence: 0.8 },
};

const blockedConfiguration = {
  schemaVersion: 1,
  agents: ['performance'],
};

export interface PolicySettingRow {
  readonly name: string;
  readonly value: string;
  readonly source: string;
  readonly constraint: string;
}

export function createRepositoryPolicyExample(
  inherited: readonly PolicyLayer[] = exampleInheritedPolicy,
) {
  const resolved = resolveRepositoryPolicy(
    currentConfiguration,
    'example-repository-v1',
    inherited,
  );
  const { values, provenance } = resolved.policy;
  const row = (
    name: string,
    value: string,
    field: keyof PolicyDocument,
    constraint: string,
  ): PolicySettingRow => ({ name, value, source: sourceLabels[provenance[field]], constraint });

  const settings: PolicySettingRow[] = [
    row(
      'Agents',
      values.mandatoryAgents.join(', '),
      'mandatoryAgents',
      'Security agent is mandatory',
    ),
    row(
      'Providers',
      values.allowedProviders?.join(', ') ?? 'All providers',
      'allowedProviders',
      'Only approved providers may be used',
    ),
    row(
      'Verifier',
      values.requireVerifier ? 'Required' : 'Optional',
      'requireVerifier',
      'Inherited requirement cannot be disabled',
    ),
    row(
      'Budget',
      `${values.maxReviewUnits} review units`,
      'maxReviewUnits',
      'At most 20 review units',
    ),
    row(
      'Confidence threshold',
      `${values.minimumConfidence} confidence`,
      'minimumConfidence',
      'Cannot be lower than 0.7 confidence',
    ),
    {
      name: 'File limit',
      value: '12 changed files',
      source: 'Example fixture',
      constraint: 'Example fixture limit: at most 20 changed files',
    },
    {
      name: 'Preset',
      value: 'Standard',
      source: 'Example fixture',
      constraint: 'Preset selection is outside policy resolution',
    },
    {
      name: 'Risk level',
      value: 'Medium',
      source: 'Example fixture',
      constraint: 'Risk label is outside policy resolution',
    },
  ];

  return {
    settings,
    previews: [
      {
        id: 'example-allowed-policy-change',
        heading: 'Example allowed policy change',
        description: 'Add performance while retaining the inherited security agent.',
        preview: previewRepositoryPolicyChange(
          currentConfiguration,
          {
            ...currentConfiguration,
            agents: [...values.mandatoryAgents, 'performance'],
          },
          'example-repository-v1',
          inherited,
        ),
      },
      {
        id: 'example-blocked-policy-change',
        heading: 'Example blocked policy change',
        description:
          'Remove the mandatory security agent; inherited organization policy blocks this relaxation.',
        preview: previewRepositoryPolicyChange(
          currentConfiguration,
          blockedConfiguration,
          'example-repository-v1',
          inherited,
        ),
      },
    ],
    effectiveValues: values,
  };
}

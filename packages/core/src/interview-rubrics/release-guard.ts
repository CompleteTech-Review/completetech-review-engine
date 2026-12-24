export default {
  agentKey: 'release-guard',
  key: 'release-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project publishes an API, package or schema',
    'The project plans releases that existing users must adopt',
  ],
  questions: [
    {
      prompt: 'How should published versions communicate changes?',
      whyItMatters: 'Version labels help users plan upgrades.',
      options: [
        {
          text: 'Use semantic versions for the public interface',
          label: 'Recommended',
          reason: 'Makes the expected impact of changes easier to understand.',
        },
        {
          text: 'Use dated versions with documented change levels',
          label: 'Standard practice',
          reason: 'Fits products already organized around dated releases.',
        },
        {
          text: 'Reuse a version for changed behavior',
          label: 'Caution',
          reason: 'Check how consumers will identify the exact release.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the public interfaces and current version scheme first.',
        },
      ],
    },
    {
      prompt: 'How often should releases be planned?',
      whyItMatters: 'A cadence sets expectations for delivery and upgrade work.',
      options: [
        {
          text: 'Plan regular releases with an urgent fix path',
          label: 'Recommended',
          reason: 'Provides predictability while allowing urgent fixes.',
        },
        {
          text: 'Release when a feature is ready',
          label: 'Standard practice',
          reason: 'Fits teams with independent changes and automated checks.',
        },
        {
          text: 'Wait for large batches of changes',
          label: 'Caution',
          reason: 'Check whether delayed fixes and upgrades are acceptable.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review team capacity and user upgrade needs first.',
        },
      ],
    },
    {
      prompt: 'What compatibility promise should users receive?',
      whyItMatters: 'A clear promise guides migrations and reduces surprise during upgrades.',
      options: [
        {
          text: 'Keep compatible changes within a major version and document migrations',
          label: 'Recommended',
          reason: 'Gives users a predictable upgrade boundary.',
        },
        {
          text: 'Support a documented set of earlier versions',
          label: 'Standard practice',
          reason: 'Fits products with customers on different upgrade schedules.',
        },
        {
          text: 'Change interfaces without a transition period',
          label: 'Caution',
          reason: 'Check the impact on existing consumers first.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify consumers and their upgrade constraints first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Publish a versioning and compatibility policy',
      label: 'Recommended',
      reason: 'Gives consumers a clear upgrade expectation.',
    },
    {
      text: 'Include migration guidance with breaking changes',
      label: 'Standard practice',
      reason: 'Helps users plan and validate an upgrade.',
    },
  ],
} as const;

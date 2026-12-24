export default {
  agentKey: 'infra-sentry',
  key: 'infra-sentry-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project needs hosted services or infrastructure',
    'The brief describes environment configuration or infrastructure automation',
  ],
  questions: [
    {
      prompt: 'Where should the application be hosted?',
      whyItMatters: 'The hosting model determines the infrastructure the team operates.',
      options: [
        {
          text: 'Use a managed hosting service that fits the workload',
          label: 'Recommended',
          reason: 'Managed operations can reduce the setup burden for a small team.',
        },
        {
          text: 'Run the application on a managed container platform',
          label: 'Standard practice',
          reason: 'This fits workloads that need container orchestration.',
        },
        {
          text: 'Operate the hosting platform on owned servers',
          label: 'Caution',
          reason: 'The team must plan for hardware and platform maintenance.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Estimate workload needs and the team capacity for operations first.',
        },
      ],
    },
    {
      prompt: 'How should infrastructure configuration be managed?',
      whyItMatters:
        'A shared configuration approach makes infrastructure changes easier to review.',
      options: [
        {
          text: 'Define infrastructure in version controlled code',
          label: 'Recommended',
          reason: 'Reviewed definitions make changes repeatable and traceable.',
        },
        {
          text: 'Use managed platform configuration with documented changes',
          label: 'Standard practice',
          reason: 'This fits a small deployment with limited configurable resources.',
        },
        {
          text: 'Make unrecorded manual infrastructure changes',
          label: 'Caution',
          reason: 'The deployed setup can drift from the team understanding.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory the resources and existing management tools before choosing.',
        },
      ],
    },
    {
      prompt: 'How should development staging and production infrastructure be separated?',
      whyItMatters:
        'Environment boundaries affect testing and the impact of configuration changes.',
      options: [
        {
          text: 'Use separate staging and production resources with development isolated',
          label: 'Recommended',
          reason: 'This gives changes a testing space and limits shared configuration.',
        },
        {
          text: 'Use separate production resources and temporary test environments',
          label: 'Standard practice',
          reason: 'This fits teams able to create representative environments on demand.',
        },
        {
          text: 'Share production resources for routine testing',
          label: 'Caution',
          reason: 'Tests may affect live workloads or data.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map the current resources and determine which can be separated.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Record the hosting model and ownership of each environment',
      label: 'Recommended',
      reason: 'Clear ownership helps the team maintain deployed resources.',
    },
    {
      text: 'Review infrastructure changes and check for configuration drift',
      label: 'Standard practice',
      reason: 'Regular checks help reveal differences from the intended setup.',
    },
  ],
} as const;

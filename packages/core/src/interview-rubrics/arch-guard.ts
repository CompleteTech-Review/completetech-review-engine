export default {
  agentKey: 'arch-guard',
  key: 'arch-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The brief proposes services or modules',
    'The project adds dependencies across components',
    'The project connects to an external system',
  ],
  questions: [
    {
      prompt: 'Which architecture style fits the initial scope?',
      whyItMatters:
        'The style affects deployment complexity and how responsibilities are organized.',
      options: [
        {
          text: 'Start with a modular application',
          label: 'Recommended',
          reason: 'Clear modules offer a manageable starting point for a small system.',
        },
        {
          text: 'Use separate services for independent deployment needs',
          label: 'Standard practice',
          reason: 'This fits when teams need distinct release cycles.',
        },
        {
          text: 'Split every feature into a service',
          label: 'Caution',
          reason: 'Many services can add operational and integration overhead.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Compare deployment needs and team ownership before choosing a style.',
        },
      ],
    },
    {
      prompt: 'How should module boundaries be defined?',
      whyItMatters: 'Boundaries guide dependencies and make changes easier to isolate.',
      options: [
        {
          text: 'Group related responsibilities behind explicit interfaces',
          label: 'Recommended',
          reason: 'Explicit interfaces make dependencies easier to understand.',
        },
        {
          text: 'Follow existing package boundaries',
          label: 'Standard practice',
          reason: 'This fits when the current structure already reflects ownership.',
        },
        {
          text: 'Allow modules to reach into each other freely',
          label: 'Caution',
          reason: 'Internal dependencies can make later changes harder.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map responsibilities and current dependencies with the team.',
        },
      ],
    },
    {
      prompt: 'How should integration points be specified?',
      whyItMatters: 'Clear interfaces help teams coordinate data exchange and failure handling.',
      options: [
        {
          text: 'Document each interface with inputs outputs and failure behavior',
          label: 'Recommended',
          reason: 'The contract gives both sides a shared implementation target.',
        },
        {
          text: 'Reuse an existing interface contract',
          label: 'Standard practice',
          reason: 'This fits when the existing contract covers the new exchange.',
        },
        {
          text: 'Agree on details during implementation',
          label: 'Caution',
          reason: 'Late decisions can cause incompatible assumptions.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the systems involved and identify their interface owners.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Draw module boundaries and document allowed dependencies',
      label: 'Recommended',
      reason: 'A shared map makes cross module changes easier to review.',
    },
    {
      text: 'Record interface contracts for each external connection',
      label: 'Standard practice',
      reason: 'Contracts clarify ownership and failure behavior.',
    },
  ],
} as const;

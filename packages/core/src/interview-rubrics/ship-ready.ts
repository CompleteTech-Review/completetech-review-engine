export default {
  agentKey: 'ship-ready',
  key: 'ship-ready-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project needs a decision before a release',
    'The team defines checks and blockers for a release',
  ],
  questions: [
    {
      prompt: 'What should make a release ready to ship?',
      whyItMatters: 'A shared definition helps the team understand the release decision.',
      options: [
        {
          text: 'Require policy checks and required specialist coverage with no unresolved blockers',
          label: 'Recommended',
          reason: 'Connects readiness to the evidence and outstanding blockers.',
        },
        {
          text: 'Use a documented release checklist alongside policy results',
          label: 'Standard practice',
          reason: 'Fits teams that need additional operational checks.',
        },
        {
          text: 'Decide readiness from a summary alone',
          label: 'Caution',
          reason: 'Check whether the underlying policy results and blockers are available.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the required policy results and release blockers first.',
        },
      ],
    },
    {
      prompt: 'Which checks should be required before release?',
      whyItMatters: 'Required checks show whether the planned release meets its agreed conditions.',
      options: [
        {
          text: 'Require the agreed tests and policy checks for the release',
          label: 'Recommended',
          reason: 'Provides evidence for the defined readiness criteria.',
        },
        {
          text: 'Add deployment checks for releases with operational changes',
          label: 'Standard practice',
          reason: 'Fits releases that alter deployment behavior.',
        },
        {
          text: 'Treat missing checks as passing',
          label: 'Caution',
          reason: 'Check how missing evidence affects the release decision.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the checks and evidence each release needs first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document readiness criteria and required checks',
      label: 'Recommended',
      reason: 'Makes the release decision understandable to the team.',
    },
    {
      text: 'Review unresolved blockers and missing evidence before release',
      label: 'Standard practice',
      reason: 'Keeps the decision connected to current results.',
    },
  ],
} as const;

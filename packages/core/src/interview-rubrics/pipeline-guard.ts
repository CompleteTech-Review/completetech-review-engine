export default {
  agentKey: 'pipeline-guard',
  key: 'pipeline-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project builds or tests changes in an automated pipeline',
    'The brief describes deployment or release automation',
  ],
  questions: [
    {
      prompt: 'Which CI and deployment platform should run the project workflows?',
      whyItMatters: 'The platform choice shapes workflow configuration and available integrations.',
      options: [
        {
          text: 'Use the CI platform already used by the repository team',
          label: 'Recommended',
          reason: 'Existing access and experience can shorten setup.',
        },
        {
          text: 'Adopt a separate managed CI platform',
          label: 'Standard practice',
          reason: 'This fits when the team needs integrations unavailable in its current platform.',
        },
        {
          text: 'Run builds only from individual machines',
          label: 'Caution',
          reason: 'Results may vary and release steps may be hard to repeat.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory existing workflow tools and required integrations first.',
        },
      ],
    },
    {
      prompt: 'Which environments should the pipeline deploy to?',
      whyItMatters: 'Environment selection determines where changes can be checked before release.',
      options: [
        {
          text: 'Use a staging environment before production',
          label: 'Recommended',
          reason: 'A separate stage gives the team a place to check deployment behavior.',
        },
        {
          text: 'Use production plus temporary preview environments',
          label: 'Standard practice',
          reason: 'This fits teams that can create representative previews for changes.',
        },
        {
          text: 'Deploy directly to production only',
          label: 'Caution',
          reason: 'Configuration or deployment errors may first appear to users.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List available environments and the checks each can support.',
        },
      ],
    },
    {
      prompt: 'How should a release move through the deployment process?',
      whyItMatters: 'A repeatable release path helps the team detect and recover from failures.',
      options: [
        {
          text: 'Promote a tested build through staging with a production approval',
          label: 'Recommended',
          reason: 'This keeps the release artifact consistent and adds a review point.',
        },
        {
          text: 'Automatically promote a tested build to production',
          label: 'Standard practice',
          reason: 'This fits teams with reliable checks and a practiced recovery process.',
        },
        {
          text: 'Deploy manually without a recorded process',
          label: 'Caution',
          reason: 'Steps can be missed and recovery may take longer.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Map the current release steps and how the team restores service after a failure.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document pipeline stages and the checks required for promotion',
      label: 'Recommended',
      reason: 'The release path becomes easier to review and repeat.',
    },
    {
      text: 'Practice a rollback for the chosen deployment method',
      label: 'Standard practice',
      reason: 'A rehearsal helps uncover recovery gaps before an incident.',
    },
  ],
} as const;

export default {
  agentKey: 'recovery-guard',
  key: 'recovery-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The service stores data that needs to be restored',
    'The project needs to recover service after an outage',
  ],
  questions: [
    {
      prompt: 'How should important data be backed up?',
      whyItMatters: 'A usable backup gives the team a path to restore data after loss.',
      options: [
        {
          text: 'Schedule backups and test restores in isolation',
          label: 'Recommended',
          reason: 'Checks that saved data can be recovered.',
        },
        {
          text: 'Use managed snapshots with periodic restore tests',
          label: 'Standard practice',
          reason: 'Fits systems whose provider supports the required restore workflow.',
        },
        {
          text: 'Keep a single untested backup copy',
          label: 'Caution',
          reason: 'Check whether it remains available and usable after a failure.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory the data and available backup methods first.',
        },
      ],
    },
    {
      prompt: 'How much recent data could the service lose during recovery?',
      whyItMatters: 'This recovery point objective guides backup frequency.',
      options: [
        {
          text: 'Set a target from the impact of lost work',
          label: 'Recommended',
          reason: 'Connects backup frequency to the data users can afford to lose.',
        },
        {
          text: 'Use a daily recovery point target',
          label: 'Standard practice',
          reason: 'Fits workloads where a day of lost updates is acceptable.',
        },
        {
          text: 'Leave the recovery point undefined',
          label: 'Caution',
          reason: 'Check whether stakeholders accept an unknown amount of lost data.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Estimate the impact of losing recent updates first.',
        },
      ],
    },
    {
      prompt: 'How quickly should the service be restored after an outage?',
      whyItMatters: 'This recovery time objective shapes staffing and restore procedures.',
      options: [
        {
          text: 'Set a target based on the impact of downtime',
          label: 'Recommended',
          reason: 'Aligns recovery planning with service needs.',
        },
        {
          text: 'Use a next business day target',
          label: 'Standard practice',
          reason: 'Fits services that can tolerate a longer interruption.',
        },
        {
          text: 'Restore whenever capacity becomes available',
          label: 'Caution',
          reason: 'Check whether users can tolerate an uncertain outage.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Assess outage impact and current restore duration first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document backup schedules and test restores',
      label: 'Recommended',
      reason: 'Makes recovery procedures available and verifiable.',
    },
    {
      text: 'Agree recovery point and recovery time targets',
      label: 'Standard practice',
      reason: 'Gives the team measurable recovery goals.',
    },
  ],
} as const;

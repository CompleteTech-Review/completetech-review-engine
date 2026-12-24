export default {
  agentKey: 'data-guard',
  key: 'data-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project stores or changes structured data',
    'The brief includes database schemas or data migrations',
  ],
  questions: [
    {
      prompt: 'Which database engine should store the application data?',
      whyItMatters: 'The engine affects query capabilities, operations and migration tooling.',
      options: [
        {
          text: 'Use the existing supported database engine',
          label: 'Recommended',
          reason: 'It builds on established operations and team experience.',
        },
        {
          text: 'Choose PostgreSQL for a new relational workload',
          label: 'Standard practice',
          reason: 'It offers relational constraints and a broad tool ecosystem.',
        },
        {
          text: 'Introduce multiple engines for the first release',
          label: 'Caution',
          reason: 'Each engine adds operational and consistency work.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List data relationships, query needs and operational skills before choosing.',
        },
      ],
    },
    {
      prompt: 'How should schema changes reach an existing database?',
      whyItMatters: 'A migration approach affects availability and recovery when changes fail.',
      options: [
        {
          text: 'Use versioned migrations tested on representative data',
          label: 'Recommended',
          reason: 'Repeatable scripts can be checked before deployment.',
        },
        {
          text: 'Stage compatible changes across releases',
          label: 'Standard practice',
          reason: 'A phased rollout can support old and new application versions.',
        },
        {
          text: 'Apply schema edits manually in production',
          label: 'Caution',
          reason: 'Manual changes can drift and are harder to reproduce.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review deployment frequency, data size and recovery needs first.',
        },
      ],
    },
    {
      prompt: 'Where should the team enforce data integrity rules?',
      whyItMatters: 'Integrity rules help prevent invalid relationships and duplicate records.',
      options: [
        {
          text: 'Use database constraints for essential rules',
          label: 'Recommended',
          reason: 'Constraints protect data across the different paths that write it.',
        },
        {
          text: 'Combine constraints with application validation',
          label: 'Standard practice',
          reason: 'Application checks can provide clearer feedback before a write.',
        },
        {
          text: 'Rely only on client side checks',
          label: 'Caution',
          reason: 'Other writers can bypass those checks and create inconsistent data.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Identify unique values, required fields and relationships before choosing rules.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Record key constraints and test them through database writes',
      label: 'Recommended',
      reason: 'This makes critical integrity rules visible and verifiable.',
    },
    {
      text: 'Rehearse migrations and recovery on representative data',
      label: 'Standard practice',
      reason: 'A rehearsal can reveal timing and rollback concerns.',
    },
  ],
} as const;

export default {
  agentKey: 'api-shield',
  key: 'api-shield-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project exposes endpoints to applications or partners',
    'The brief includes API requests, responses or integrations',
  ],
  questions: [
    {
      prompt: 'Which API style fits the planned integrations?',
      whyItMatters: 'The style shapes client implementation and how the team documents requests.',
      options: [
        {
          text: 'Use a resource oriented HTTP API',
          label: 'Recommended',
          reason:
            'It is a practical default for common create, read, update and delete operations.',
        },
        {
          text: 'Use GraphQL for varied client data needs',
          label: 'Standard practice',
          reason: 'Clients can request the fields their screens need.',
        },
        {
          text: 'Expose custom operations for every client',
          label: 'Caution',
          reason: 'Many client specific operations can increase maintenance effort.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List client workflows and integration constraints before selecting a style.',
        },
      ],
    },
    {
      prompt: 'How should the team define and evolve API contracts?',
      whyItMatters: 'A shared contract and version policy help clients handle changes.',
      options: [
        {
          text: 'Publish schemas and version breaking changes',
          label: 'Recommended',
          reason: 'Clients can validate requests and plan upgrades.',
        },
        {
          text: 'Use a shared schema with a scheduled migration window',
          label: 'Standard practice',
          reason: 'Coordinated clients can move together when the window is agreed.',
        },
        {
          text: 'Change responses without a published contract',
          label: 'Caution',
          reason: 'Clients may break without notice when fields or behavior change.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify client owners and their ability to upgrade before setting a policy.',
        },
      ],
    },
    {
      prompt: 'How should retryable requests that create or change data handle duplicates?',
      whyItMatters: 'Retries after a timeout can otherwise repeat an intended action.',
      options: [
        {
          text: 'Use idempotency keys for retryable operations',
          label: 'Recommended',
          reason: 'A key can identify retries of the same intended action.',
        },
        {
          text: 'Use naturally idempotent operations where they fit',
          label: 'Standard practice',
          reason: 'Setting a resource to a known state can make retries predictable.',
        },
        {
          text: 'Allow every retry to create a new action',
          label: 'Caution',
          reason: 'Duplicate actions may require reconciliation or reversal.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List operations that clients may retry and the effects of duplication.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Publish request and response schemas with a change policy',
      label: 'Recommended',
      reason: 'Clients gain a reference for validation and upgrades.',
    },
    {
      text: 'Document retry behavior and idempotency key lifetime',
      label: 'Standard practice',
      reason: 'Clients can retry within the supported window.',
    },
  ],
} as const;

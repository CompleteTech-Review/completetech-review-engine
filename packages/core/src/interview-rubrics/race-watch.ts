export default {
  agentKey: 'race-watch',
  key: 'race-watch-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product runs background jobs or asynchronous event handlers',
    'Multiple workers can update the same records',
    'The workflow depends on the order of events or job results',
  ],
  questions: [
    {
      prompt: 'How should a background job handle a repeated delivery?',
      whyItMatters:
        'Retries and duplicate deliveries can repeat changes unless the job accounts for them.',
      options: [
        {
          text: 'Atomically record an operation identifier with its effect',
          label: 'Recommended',
          reason: 'An atomic record and effect can prevent duplicate application after a retry.',
        },
        {
          text: 'Use durable retries with guarded idempotent effects',
          label: 'Standard practice',
          reason: 'This fits jobs whose effects can safely reject repeated operation identifiers.',
        },
        {
          text: 'Run every delivery as a new operation',
          label: 'Caution',
          reason: 'Repeated deliveries may cause duplicate updates or notifications.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the job effects and how a repeated delivery could change them.',
        },
      ],
    },
    {
      prompt: 'How should concurrent workers update the same item?',
      whyItMatters: 'Overlapping updates can overwrite changes or produce inconsistent results.',
      options: [
        {
          text: 'Use a conditional version check or lock for shared updates',
          label: 'Recommended',
          reason: 'A version check detects conflicts and a lock coordinates competing updates.',
        },
        {
          text: 'Process updates for each item through one worker at a time',
          label: 'Standard practice',
          reason: 'This fits work that can be grouped by item.',
        },
        {
          text: 'Allow overlapping writes with no conflict handling',
          label: 'Caution',
          reason: 'One update may silently replace another.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify shared records and the updates that can overlap first.',
        },
      ],
    },
    {
      prompt: 'What ordering must events for the same item follow?',
      whyItMatters:
        'The ordering guarantee determines how the system handles delayed or reordered events.',
      options: [
        {
          text: 'Preserve order per item and handle duplicate or delayed events',
          label: 'Recommended',
          reason: 'Per-item order keeps related changes coherent while allowing parallel work.',
        },
        {
          text: 'Allow any order when operations are independent',
          label: 'Standard practice',
          reason: 'This fits events whose effects do not depend on sequence.',
        },
        {
          text: 'Assume events always arrive in their original order',
          label: 'Caution',
          reason: 'Retries and network delays can change delivery order.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map dependent events and decide which sequences affect the result.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Define job retry and duplicate handling for each side effect',
      label: 'Recommended',
      reason: 'This makes repeat delivery behavior explicit.',
    },
    {
      text: 'Document ordering and conflict rules for shared records',
      label: 'Standard practice',
      reason: 'Workers can then be tested against the agreed guarantees.',
    },
  ],
} as const;

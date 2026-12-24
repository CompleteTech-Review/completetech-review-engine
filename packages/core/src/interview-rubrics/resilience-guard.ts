export default {
  agentKey: 'resilience-guard',
  key: 'resilience-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'A workflow calls external services or third-party APIs',
    'The product depends on a remote database, queue or payment service',
    'A dependency outage can interrupt a user or background workflow',
  ],
  questions: [
    {
      prompt: 'Which external dependencies are required for the main workflow?',
      whyItMatters: 'Knowing which services are required helps the team plan for partial outages.',
      options: [
        {
          text: 'List each dependency and the workflow it supports',
          label: 'Recommended',
          reason: 'An inventory connects failure handling to actual user operations.',
        },
        {
          text: 'Start with dependencies on the critical user path',
          label: 'Standard practice',
          reason: 'This fits an early design with a limited initial scope.',
        },
        {
          text: 'Treat every dependency as equally essential',
          label: 'Caution',
          reason: 'This can hide opportunities to keep optional features available.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map the calls made by the main workflow and their owners first.',
        },
      ],
    },
    {
      prompt: 'How should the workflow respond when a required service times out?',
      whyItMatters:
        'Timeout and retry choices affect user waiting time and load on the dependency.',
      options: [
        {
          text: 'Set a timeout and retry eligible requests with bounded backoff',
          label: 'Recommended',
          reason: 'Bounded retries limit waiting and repeated load during an outage.',
        },
        {
          text: 'Return a clear failure and let the user try again',
          label: 'Standard practice',
          reason: 'This fits operations where an automatic retry may duplicate an effect.',
        },
        {
          text: 'Retry every failure immediately without a limit',
          label: 'Caution',
          reason: 'Repeated calls can prolong an outage and duplicate operations.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Determine which operations can be retried safely and how long users can wait.',
        },
      ],
    },
    {
      prompt: 'What should users experience when an optional dependency fails?',
      whyItMatters:
        'A defined fallback can preserve useful work while making missing features clear.',
      options: [
        {
          text: 'Continue core work and explain which optional feature is unavailable',
          label: 'Recommended',
          reason: 'Users can proceed with an accurate view of the partial failure.',
        },
        {
          text: 'Pause the workflow until the dependency recovers',
          label: 'Standard practice',
          reason: 'This fits cases where the optional result is needed before continuing.',
        },
        {
          text: 'Hide the failure and present incomplete results as complete',
          label: 'Caution',
          reason: 'Users may act on results without knowing information is missing.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify which results can be omitted and how users would notice.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document dependency timeouts and retry limits',
      label: 'Recommended',
      reason: 'Explicit limits make failure behavior easier to implement and test.',
    },
    {
      text: 'Exercise fallback and recovery paths with simulated failures',
      label: 'Standard practice',
      reason: 'Fault tests show whether the planned user experience holds.',
    },
  ],
} as const;

export default {
  agentKey: 'scale-architect',
  key: 'scale-architect-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product expects many concurrent users or variable traffic',
    'Work is queued or distributed across multiple instances',
    'Data growth or regional expansion is expected',
  ],
  questions: [
    {
      prompt: 'What load should the initial design support?',
      whyItMatters: 'Expected request volume and peaks guide capacity and load testing.',
      options: [
        {
          text: 'Estimate normal and peak requests with concurrent users',
          label: 'Recommended',
          reason: 'Both typical and peak demand can inform the initial capacity plan.',
        },
        {
          text: 'Use measured traffic from a comparable existing service',
          label: 'Standard practice',
          reason: 'This fits a migration with representative historical data.',
        },
        {
          text: 'Plan only for average daily traffic',
          label: 'Caution',
          reason: 'Short bursts can exceed capacity even when the average is low.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Collect expected user counts, request rates and peak patterns first.',
        },
      ],
    },
    {
      prompt: 'How should capacity planning account for growth?',
      whyItMatters: 'Growth assumptions help the team identify when capacity needs to change.',
      options: [
        {
          text: 'Set a planning horizon and revisit forecasts using observed growth',
          label: 'Recommended',
          reason: 'Regular reviews let capacity assumptions follow actual demand.',
        },
        {
          text: 'Plan for a known launch or seasonal increase',
          label: 'Standard practice',
          reason: 'This fits a product with a well understood upcoming event.',
        },
        {
          text: 'Assume demand stays flat indefinitely',
          label: 'Caution',
          reason: 'Unexpected growth can leave insufficient time to expand capacity.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Estimate likely growth and identify events that could change demand.',
        },
      ],
    },
    {
      prompt: 'How should the service scale when demand rises?',
      whyItMatters: 'The scaling model affects shared state, data capacity and operational cost.',
      options: [
        {
          text: 'Add service instances and monitor shared database capacity',
          label: 'Recommended',
          reason: 'This supports horizontal growth while exposing a common bottleneck.',
        },
        {
          text: 'Increase the capacity of a single instance',
          label: 'Standard practice',
          reason: 'This fits modest workloads with a clear capacity ceiling.',
        },
        {
          text: 'Add workers without limiting demand on shared storage',
          label: 'Caution',
          reason: 'More workers can overload a shared database or queue.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Measure the current bottleneck and identify state shared between instances.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document normal load, peak load and a growth review date',
      label: 'Recommended',
      reason: 'These assumptions provide a starting point for capacity tests.',
    },
    {
      text: 'Test scaling against shared storage and queue limits',
      label: 'Standard practice',
      reason: 'This reveals bottlenecks beyond the service instances.',
    },
  ],
} as const;

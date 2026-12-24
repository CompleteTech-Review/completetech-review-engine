export default {
  agentKey: 'perf-lens',
  key: 'perf-lens-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product has user-facing pages or request APIs',
    'A workflow processes large data sets or performs expensive queries',
    'The brief sets response time or resource limits',
  ],
  questions: [
    {
      prompt: 'What latency target should the main user request meet under expected load?',
      whyItMatters:
        'A measurable target helps the team test whether users receive timely responses.',
      options: [
        {
          text: 'Set a percentile response time target using representative traffic',
          label: 'Recommended',
          reason: 'A percentile and workload make the target measurable.',
        },
        {
          text: 'Start with a target based on an existing service baseline',
          label: 'Standard practice',
          reason: 'A known baseline suits a migration with comparable traffic.',
        },
        {
          text: 'Use only the average response time as the target',
          label: 'Caution',
          reason: 'An average can hide slow requests experienced by some users.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Measure a representative request and agree on an acceptable wait.',
        },
      ],
    },
    {
      prompt: 'How should the team set a performance budget for the main page or workflow?',
      whyItMatters: 'A budget for resources such as memory or page size makes regressions visible.',
      options: [
        {
          text: 'Set measured resource limits for the critical workflow',
          label: 'Recommended',
          reason: 'Limits tied to a real workflow give reviews a useful baseline.',
        },
        {
          text: 'Adopt the current measured usage as an initial budget',
          label: 'Standard practice',
          reason: 'This fits an existing product while the team gathers more data.',
        },
        {
          text: 'Leave resource use unrestricted until users report trouble',
          label: 'Caution',
          reason: 'Late discovery can make performance changes more expensive.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Profile the critical workflow and identify its main resource costs.',
        },
      ],
    },
    {
      prompt: 'When should the team check performance against these targets?',
      whyItMatters:
        'Regular measurements can reveal slow queries or rendering regressions before release.',
      options: [
        {
          text: 'Test representative workloads during relevant changes',
          label: 'Recommended',
          reason: 'Repeatable measurements make changes in latency and resource use visible.',
        },
        {
          text: 'Run a baseline test before each major release',
          label: 'Standard practice',
          reason: 'This fits a product with infrequent changes and stable traffic.',
        },
        {
          text: 'Measure only after a slowdown is reported',
          label: 'Caution',
          reason: 'The team may discover a regression after users are affected.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the critical workflow and available test environment first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Record a percentile latency target and representative workload',
      label: 'Recommended',
      reason: 'The team can compare measurements against the same target.',
    },
    {
      text: 'Profile database access and rendering on critical paths',
      label: 'Standard practice',
      reason: 'Measurements help prioritize the largest costs.',
    },
  ],
} as const;

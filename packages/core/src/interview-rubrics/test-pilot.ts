export default {
  agentKey: 'test-pilot',
  key: 'test-pilot-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project introduces or changes application behavior',
    'The brief calls for automated tests or CI checks',
  ],
  questions: [
    {
      prompt: 'How should the project test its main behaviors?',
      whyItMatters: 'The test mix determines which failures can be caught before release.',
      options: [
        {
          text: 'Cover key logic with unit tests and critical journeys with integration tests',
          label: 'Recommended',
          reason: 'A layered suite exercises both isolated rules and their connections.',
        },
        {
          text: 'Focus on end to end tests for the main journeys',
          label: 'Standard practice',
          reason: 'This fits a small product with few workflows and a stable test environment.',
        },
        {
          text: 'Rely mainly on manual testing',
          label: 'Caution',
          reason: 'Repeated checks may be missed as the product grows.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the critical journeys and existing test tools before choosing.',
        },
      ],
    },
    {
      prompt: 'What coverage expectation should guide changes?',
      whyItMatters: 'A shared expectation helps teams identify gaps in important behavior.',
      options: [
        {
          text: 'Cover changed behavior and important failure cases',
          label: 'Recommended',
          reason: 'This ties test effort to the risk introduced by each change.',
        },
        {
          text: 'Set a measured coverage target for the codebase',
          label: 'Standard practice',
          reason: 'This can help track progress when the team also reviews test quality.',
        },
        {
          text: 'Use a percentage alone as the release criterion',
          label: 'Caution',
          reason: 'A high number can still leave important scenarios untested.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review recent defects and current coverage to identify a starting expectation.',
        },
      ],
    },
    {
      prompt: 'When should automated tests run in CI?',
      whyItMatters: 'Test timing affects feedback speed and the chance of shipping regressions.',
      options: [
        {
          text: 'Run fast tests on each change and critical integration tests before release',
          label: 'Recommended',
          reason: 'This gives quick feedback while checking important connections.',
        },
        {
          text: 'Run the full suite on every change',
          label: 'Standard practice',
          reason: 'This fits when the suite is fast and its environment is reliable.',
        },
        {
          text: 'Run tests only before a release',
          label: 'Caution',
          reason: 'Failures may accumulate and take longer to trace.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Measure suite duration and identify tests that need external services.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Map important behaviors and recent defects to automated test scenarios',
      label: 'Recommended',
      reason: 'The map makes gaps in regression coverage visible.',
    },
    {
      text: 'Record which test groups run on changes and before releases',
      label: 'Standard practice',
      reason: 'A shared schedule clarifies when failures should be caught.',
    },
  ],
} as const;

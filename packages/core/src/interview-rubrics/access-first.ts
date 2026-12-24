export default {
  agentKey: 'access-first',
  key: 'access-first-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project includes interactive web pages or controls',
    'The brief calls for keyboard or assistive technology access',
  ],
  questions: [
    {
      prompt: 'What accessibility target should guide the interface?',
      whyItMatters: 'The target guides design choices and the checks included in delivery.',
      options: [
        {
          text: 'Aim for WCAG 2.2 AA',
          label: 'Recommended',
          reason: 'It provides a concrete target for common accessibility needs.',
        },
        {
          text: 'Use an existing documented target',
          label: 'Standard practice',
          reason: 'An established product target can guide a consistent experience.',
        },
        {
          text: 'Set a narrower target for the first release',
          label: 'Caution',
          reason: 'Identify excluded needs and a plan to address them.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review the audience and existing accessibility commitments before choosing.',
        },
      ],
    },
    {
      prompt: 'Which assistive technology support should the team test?',
      whyItMatters: 'A test matrix helps find barriers in real interactions.',
      options: [
        {
          text: 'Test keyboard use and common screen readers',
          label: 'Recommended',
          reason: 'This covers key navigation and spoken feedback across representative journeys.',
        },
        {
          text: 'Test the combinations already used by the audience',
          label: 'Standard practice',
          reason: 'Known user environments can focus the test matrix.',
        },
        {
          text: 'Rely on automated checks alone',
          label: 'Caution',
          reason: 'Automated checks can miss focus and screen reader interaction problems.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify supported devices and user workflows to build a test matrix.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Include keyboard and screen reader checks for primary journeys',
      label: 'Recommended',
      reason: 'These checks expose navigation and feedback barriers.',
    },
    {
      text: 'Document the accessibility target and supported technology matrix',
      label: 'Standard practice',
      reason: 'A shared target helps teams plan and review work consistently.',
    },
  ],
} as const;

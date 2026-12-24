export default {
  agentKey: 'journey-wise',
  key: 'journey-wise-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The brief describes user goals or navigation between screens',
    'A journey includes forms onboarding or user actions',
    'The interface loads data or needs empty and error states',
  ],
  questions: [
    {
      prompt: 'Which user journeys should the first release support?',
      whyItMatters:
        'Prioritized journeys guide navigation and determine which outcomes need review.',
      options: [
        {
          text: 'Identify the main user goal and its steps through completion',
          label: 'Recommended',
          reason: 'A complete path gives the team a concrete starting point.',
        },
        {
          text: 'Include several journeys with explicit priorities',
          label: 'Standard practice',
          reason: 'This fits when multiple goals are essential to the release.',
        },
        {
          text: 'Define screens without connecting them to user goals',
          label: 'Caution',
          reason: 'Users may encounter gaps between screens and outcomes.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Gather the main user goals and rank them with the product owner.',
        },
      ],
    },
    {
      prompt: 'Which states should each data driven journey handle?',
      whyItMatters:
        'Users need feedback when content is loading unavailable or cannot be retrieved.',
      options: [
        {
          text: 'Specify loading empty error and success states for each step',
          label: 'Recommended',
          reason: 'These states make the journey understandable across common outcomes.',
        },
        {
          text: 'Use shared state patterns across similar steps',
          label: 'Standard practice',
          reason: 'This fits when the same feedback works for those contexts.',
        },
        {
          text: 'Show only the successful state',
          label: 'Caution',
          reason: 'Users may be left without guidance when data is unavailable.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Walk through each step and list its possible outcomes.',
        },
      ],
    },
    {
      prompt: 'How should a user recover when a form or action fails?',
      whyItMatters: 'Recovery guidance helps users continue a journey without losing their place.',
      options: [
        {
          text: 'Explain the issue and offer a relevant retry or correction',
          label: 'Recommended',
          reason: 'A clear next step helps users resume the task.',
        },
        {
          text: 'Return users to the previous step with their input retained',
          label: 'Standard practice',
          reason: 'This fits when corrections belong on the previous screen.',
        },
        {
          text: 'Restart the journey after every failure',
          label: 'Caution',
          reason: 'Restarting can create friction and discard progress.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review likely failure cases and identify where users can resume.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Map each primary journey from entry to its intended outcome',
      label: 'Recommended',
      reason: 'A complete map reveals gaps in navigation and feedback.',
    },
    {
      text: 'Specify loading empty error and success states for key steps',
      label: 'Standard practice',
      reason: 'Explicit states help teams design useful feedback.',
    },
  ],
} as const;

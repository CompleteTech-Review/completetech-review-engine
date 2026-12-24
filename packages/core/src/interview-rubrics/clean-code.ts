export default {
  agentKey: 'clean-code',
  key: 'clean-code-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project introduces source code in one or more languages',
    'The brief calls for coding standards or code review',
    'The project expects the codebase to evolve over time',
  ],
  questions: [
    {
      prompt: 'How should languages be chosen for new code?',
      whyItMatters:
        'Language choices affect team ownership and the tools used to maintain the project.',
      options: [
        {
          text: 'Use languages already supported by the team',
          label: 'Recommended',
          reason: 'Familiar tools and skills reduce adoption work.',
        },
        {
          text: 'Add a language for a specific need',
          label: 'Standard practice',
          reason: 'This fits when the need justifies its support cost.',
        },
        {
          text: 'Choose a different language for each feature',
          label: 'Caution',
          reason: 'Multiple toolchains can increase maintenance work.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory team skills and existing toolchains before choosing.',
        },
      ],
    },
    {
      prompt: 'Which coding standards should the team apply?',
      whyItMatters: 'Shared standards make code easier to read and review consistently.',
      options: [
        {
          text: 'Adopt the existing project conventions and automated checks',
          label: 'Recommended',
          reason: 'Established conventions provide a consistent starting point.',
        },
        {
          text: 'Agree on a language standard for each new codebase',
          label: 'Standard practice',
          reason: 'This fits when no project conventions exist yet.',
        },
        {
          text: 'Leave style and naming entirely to each author',
          label: 'Caution',
          reason: 'Inconsistent conventions can make reviews and maintenance slower.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review existing conventions and available formatting and lint checks.',
        },
      ],
    },
    {
      prompt: 'How should maintainability guide implementation?',
      whyItMatters: 'Clear expectations help limit complexity and make future changes easier.',
      options: [
        {
          text: 'Favor clear names small focused functions and removal of duplication',
          label: 'Recommended',
          reason: 'These practices make responsibilities easier to follow.',
        },
        {
          text: 'Refactor complex areas when they are changed',
          label: 'Standard practice',
          reason: 'This fits an established codebase with limited refactoring capacity.',
        },
        {
          text: 'Defer all cleanup until a later rewrite',
          label: 'Caution',
          reason: 'Complexity and duplication may make each change more costly.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify frequent change areas and examples that are hard to maintain.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document language choices and their supported toolchains',
      label: 'Recommended',
      reason: 'The team can plan ownership and maintenance.',
    },
    {
      text: 'Use shared formatting and lint checks with clear naming conventions',
      label: 'Standard practice',
      reason: 'Automated checks support consistent review.',
    },
  ],
} as const;

export default {
  agentKey: 'doc-smith',
  key: 'doc-smith-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project provides an API, setup process or user-facing feature.',
    'The project needs contributor instructions or operational guides.',
  ],
  questions: [
    {
      prompt: 'Who needs documentation for the first release?',
      whyItMatters: 'Audience choices determine the language and tasks each guide covers.',
      options: [
        {
          text: 'Identify users, operators and contributors with their key tasks',
          label: 'Recommended',
          reason: 'A task list makes gaps in the planned guides visible.',
        },
        {
          text: 'Focus on developers integrating the API',
          label: 'Standard practice',
          reason: 'This fits a library with developer users as its main audience.',
        },
        {
          text: 'Write one guide for every audience',
          label: 'Caution',
          reason: 'Readers may struggle to find instructions for their own tasks.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List expected readers and the tasks they need to complete.',
        },
      ],
    },
    {
      prompt: 'Which guides should be ready for launch?',
      whyItMatters: 'The guide set determines whether readers can start and maintain the product.',
      options: [
        {
          text: 'Provide setup, usage and troubleshooting guides for the identified audiences',
          label: 'Recommended',
          reason: 'These guides cover common steps from first use through support.',
        },
        {
          text: 'Start with an API reference and integration example',
          label: 'Standard practice',
          reason: 'This fits an API product with an established setup process.',
        },
        {
          text: 'Publish only a feature overview',
          label: 'Caution',
          reason: 'Readers may lack the steps needed to use the product.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map launch tasks to existing guides and identify missing instructions.',
        },
      ],
    },
    {
      prompt: 'How should documentation stay aligned with changes?',
      whyItMatters: 'Outdated instructions can block setup and make examples unreliable.',
      options: [
        {
          text: 'Assign guide owners and review affected pages with each change',
          label: 'Recommended',
          reason: 'Ownership connects product changes to documentation updates.',
        },
        {
          text: 'Review all guides on a release schedule',
          label: 'Standard practice',
          reason: 'This fits teams with a predictable release cycle.',
        },
        {
          text: 'Update guides only after readers report problems',
          label: 'Caution',
          reason: 'Incorrect instructions may persist until someone reports them.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify who maintains the guides and how releases are reviewed.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'List each documentation audience and its main tasks',
      label: 'Recommended',
      reason: 'A reader map helps select useful guides and examples.',
    },
    {
      text: 'Assign owners to setup, usage and troubleshooting guides',
      label: 'Standard practice',
      reason: 'Owners can review instructions as the product changes.',
    },
  ],
} as const;

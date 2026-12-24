export default {
  agentKey: 'locale-guard',
  key: 'locale-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product will serve readers in multiple languages or regions.',
    'The interface displays dates, numbers, currencies or translated text.',
  ],
  questions: [
    {
      prompt: 'Which languages should the first release support?',
      whyItMatters: 'Language selection determines translation and review work.',
      options: [
        {
          text: 'Choose launch languages from the intended audience and plan a fallback',
          label: 'Recommended',
          reason: 'A defined list makes translation coverage reviewable.',
        },
        {
          text: 'Launch in one language with a plan for later translation',
          label: 'Standard practice',
          reason: 'This fits a focused initial audience.',
        },
        {
          text: 'Add machine translations for every language without review',
          label: 'Caution',
          reason: 'Unreviewed wording may confuse readers.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the intended audience and ask which languages they use.',
        },
      ],
    },
    {
      prompt: 'Which regions should the product support at launch?',
      whyItMatters: 'Regional scope affects content, time zones and local conventions.',
      options: [
        {
          text: 'List launch regions and review regional differences with local stakeholders',
          label: 'Recommended',
          reason: 'Named regions give the team concrete cases to verify.',
        },
        {
          text: 'Start in one region and expand after feedback',
          label: 'Standard practice',
          reason: 'This fits a limited initial rollout.',
        },
        {
          text: 'Assume one region represents all readers',
          label: 'Caution',
          reason: 'Regional differences may make content or behavior confusing.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the intended markets and their regional needs.',
        },
      ],
    },
    {
      prompt: 'How should dates, numbers and currencies be displayed?',
      whyItMatters: 'Formatting choices affect how readers interpret values.',
      options: [
        {
          text: 'Use locale-aware formats and show the relevant currency and time zone',
          label: 'Recommended',
          reason: 'Locale settings make values easier to interpret in each region.',
        },
        {
          text: 'Use a documented fixed format for a single-region tool',
          label: 'Standard practice',
          reason: 'This fits a product with one agreed convention.',
        },
        {
          text: 'Apply one ambiguous date format everywhere',
          label: 'Caution',
          reason: 'Readers may interpret day and month in different orders.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Collect examples from target regions and confirm expected formats.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Record supported language and region combinations with a fallback',
      label: 'Recommended',
      reason: 'The list defines translation coverage for the release.',
    },
    {
      text: 'Check dates, numbers and currency in each target locale',
      label: 'Standard practice',
      reason: 'Representative examples reveal formatting mismatches.',
    },
  ],
} as const;

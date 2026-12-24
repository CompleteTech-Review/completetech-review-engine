export default {
  agentKey: 'cost-wise',
  key: 'cost-wise-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project will run hosted compute or storage',
    'The product makes model calls with usage based pricing',
  ],
  questions: [
    {
      prompt: 'Which monthly hosting cap matches the approved project allocation?',
      whyItMatters: 'Hosting choices affect recurring spending as usage grows.',
      options: [
        {
          text: 'Use the approved hosting cap in the project brief',
          label: 'Recommended',
          reason: 'Record its amount, currency and time period in the brief.',
        },
        {
          text: 'USD 100 per month for hosting',
          label: 'Standard practice',
          reason: 'Choose this amount when it matches the approved hosting allocation.',
        },
        {
          text: 'No hosting cap is set',
          label: 'Caution',
          reason: 'An unset cap leaves hosting spend without a defined project limit.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'If no choice matches, establish the hosting cap and record it in the brief.',
        },
      ],
    },
    {
      prompt: 'Which monthly inference cap matches the approved project allocation?',
      whyItMatters: 'Request volume and model usage can change total cost.',
      options: [
        {
          text: 'Use the approved inference cap in the project brief',
          label: 'Recommended',
          reason: 'Record its amount, currency and time period in the brief.',
        },
        {
          text: 'USD 100 per month for inference',
          label: 'Standard practice',
          reason: 'Choose this amount when it matches the approved inference allocation.',
        },
        {
          text: 'No inference cap is set',
          label: 'Caution',
          reason: 'An unset cap leaves inference spend without a defined project limit.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'If no choice matches, establish the inference cap and record it in the brief.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Estimate hosting costs for expected and higher traffic',
      label: 'Recommended',
      reason: 'Reveals the cost effect of growth.',
    },
    {
      text: 'Track inference usage against a defined budget',
      label: 'Standard practice',
      reason: 'Helps identify unexpected spending changes.',
    },
  ],
} as const;

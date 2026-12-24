export default {
  agentKey: 'model-guard',
  key: 'model-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project uses generated text or other model outputs',
    'The project sends prompts or retrieved content to a model provider',
  ],
  questions: [
    {
      prompt: 'Where will AI features appear in the product?',
      whyItMatters: 'The use determines which outputs need review before users see them.',
      options: [
        {
          text: 'Start with a user initiated assistant',
          label: 'Recommended',
          reason: 'Limits the first release to a clear interaction.',
        },
        {
          text: 'Generate content in a background workflow',
          label: 'Standard practice',
          reason: 'Fits a workflow with a defined review step.',
        },
        {
          text: 'Let generated output trigger actions',
          label: 'Caution',
          reason: 'Check how actions are approved and validated.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map the proposed user flows and their outputs first.',
        },
      ],
    },
    {
      prompt: 'Which model provider approach should the project use?',
      whyItMatters: 'Provider capabilities and data handling shape the integration.',
      options: [
        {
          text: 'Use an approved provider with documented capabilities',
          label: 'Recommended',
          reason: 'Gives the team a defined starting point for evaluation.',
        },
        {
          text: 'Support several approved providers',
          label: 'Standard practice',
          reason: 'Fits products that need provider choice and can maintain adapters.',
        },
        {
          text: 'Choose a provider after integration',
          label: 'Caution',
          reason: 'Check data handling and feature fit before committing.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Compare provider capabilities and data handling needs first.',
        },
      ],
    },
    {
      prompt: 'How should generated output be checked before use?',
      whyItMatters: 'Invalid or inappropriate output can affect users and downstream actions.',
      options: [
        {
          text: 'Validate output and route uncertain cases for review',
          label: 'Recommended',
          reason: 'Adds checks before output reaches its destination.',
        },
        {
          text: 'Validate against a structured format',
          label: 'Standard practice',
          reason: 'Fits outputs with clear machine readable requirements.',
        },
        {
          text: 'Publish output without a review step',
          label: 'Caution',
          reason: 'Check the consequences of incorrect or harmful responses.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List possible output harms and destinations first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document AI flows and approved model providers',
      label: 'Recommended',
      reason: 'Makes integration boundaries visible for review.',
    },
    {
      text: 'Define output checks and a review path for uncertain cases',
      label: 'Standard practice',
      reason: 'Connects each output to a practical handling decision.',
    },
  ],
} as const;

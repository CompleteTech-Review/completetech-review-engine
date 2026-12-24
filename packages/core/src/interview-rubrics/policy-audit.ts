export default {
  agentKey: 'policy-audit',
  key: 'policy-audit-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product distributes third-party code or other licensed material.',
    'The product operates in regulated markets or accepts payments.',
  ],
  questions: [
    {
      prompt: 'How should licensing obligations for distributed material be tracked?',
      whyItMatters: 'License terms can affect notices, attribution and distribution.',
      options: [
        {
          text: 'Inventory licenses and record required notices for review',
          label: 'Recommended',
          reason: 'An inventory gives the policy owner a basis for checking obligations.',
        },
        {
          text: 'Use an existing reviewed license inventory',
          label: 'Standard practice',
          reason: 'This fits material already covered by a maintained inventory.',
        },
        {
          text: 'Distribute material without checking license terms',
          label: 'Caution',
          reason: 'Required notices or distribution conditions may be missed.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List distributed components and ask the policy owner to review their licenses.',
        },
      ],
    },
    {
      prompt: 'How should applicable regulatory obligations be identified?',
      whyItMatters: 'The operating context determines which obligations need review.',
      options: [
        {
          text: 'Map target markets and product activities for a policy review',
          label: 'Recommended',
          reason: 'A context map helps the owner identify relevant obligations.',
        },
        {
          text: 'Use an existing approved obligations register',
          label: 'Standard practice',
          reason: 'This fits a product already covered by that register.',
        },
        {
          text: 'Assume rules for one market apply everywhere',
          label: 'Caution',
          reason: 'Other markets may have different requirements.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List intended markets and activities for review by a qualified owner.',
        },
      ],
    },
    {
      prompt: 'How should payment compliance responsibilities be established?',
      whyItMatters: 'Payment flows affect the responsibilities of the product and its providers.',
      options: [
        {
          text: 'Map the payment flow and review responsibilities with the payment provider',
          label: 'Recommended',
          reason: 'A flow map helps identify which controls need further review.',
        },
        {
          text: 'Use an existing reviewed payment flow and provider agreement',
          label: 'Standard practice',
          reason: 'This fits an unchanged flow already covered by that review.',
        },
        {
          text: 'Assume the provider handles every obligation',
          label: 'Caution',
          reason: 'Product responsibilities may be omitted from the review.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Describe the payment flow and ask the payment owner to confirm responsibilities.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Maintain a reviewed inventory of licenses and required notices',
      label: 'Recommended',
      reason: 'A shared record supports attribution and distribution decisions.',
    },
    {
      text: 'Record regulatory and payment responsibilities with named owners',
      label: 'Standard practice',
      reason: 'Owners can review obligations as markets and payment flows change.',
    },
  ],
} as const;

export default {
  agentKey: 'visual-guard',
  key: 'visual-guard-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The brief includes screens or reusable interface components',
    'The product has brand colors typography or spacing guidance',
    'The interface must support more than one visual theme',
  ],
  questions: [
    {
      prompt: 'How should the interface use a design system?',
      whyItMatters: 'Shared components and tokens help screens remain visually consistent.',
      options: [
        {
          text: 'Use existing components and tokens where they fit',
          label: 'Recommended',
          reason: 'Reuse gives screens a consistent visual foundation.',
        },
        {
          text: 'Create a small shared component set',
          label: 'Standard practice',
          reason: 'This fits a new product without an established system.',
        },
        {
          text: 'Design each screen independently',
          label: 'Caution',
          reason: 'Independent choices can produce inconsistent spacing and styling.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory existing components and identify the screens to support.',
        },
      ],
    },
    {
      prompt: 'How should brand guidelines shape the interface?',
      whyItMatters: 'Brand choices affect typography color and the visual identity of screens.',
      options: [
        {
          text: 'Apply the approved brand colors typography and assets',
          label: 'Recommended',
          reason: 'Approved guidance gives the design a consistent identity.',
        },
        {
          text: 'Adapt brand guidance for product screens',
          label: 'Standard practice',
          reason: 'This fits when the guidance needs interface specific detail.',
        },
        {
          text: 'Choose visual styles without reviewing brand guidance',
          label: 'Caution',
          reason: 'The result may conflict with established brand expectations.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask the brand owner for the current visual guidance and assets.',
        },
      ],
    },
    {
      prompt: 'Which themes should the interface support?',
      whyItMatters: 'Theme scope affects token definitions and visual review across screens.',
      options: [
        {
          text: 'Support a single agreed theme for the first release',
          label: 'Recommended',
          reason: 'A defined initial theme keeps visual decisions focused.',
        },
        {
          text: 'Support light and dark themes',
          label: 'Standard practice',
          reason: 'This fits when both themes are part of the product goals.',
        },
        {
          text: 'Allow unrestricted custom themes immediately',
          label: 'Caution',
          reason: 'Custom combinations add design and testing work.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Confirm audience needs and review existing theme requirements.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Define reusable tokens for color typography and spacing',
      label: 'Recommended',
      reason: 'Tokens help teams apply visual decisions consistently.',
    },
    {
      text: 'List supported themes and review key screens in each',
      label: 'Standard practice',
      reason: 'The list makes theme coverage visible during design review.',
    },
  ],
} as const;

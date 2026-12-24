export default {
  agentKey: 'supply-shield',
  key: 'supply-shield-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project adds third-party packages, images or build actions.',
    'The project sets rules for dependency licenses or updates.',
  ],
  questions: [
    {
      prompt: 'How should new third-party dependencies be approved?',
      whyItMatters: 'An approval rule determines which components enter builds.',
      options: [
        {
          text: 'Review purpose, maintenance and known issues before adoption',
          label: 'Recommended',
          reason: 'This creates a repeatable decision for new components.',
        },
        {
          text: 'Use an existing approved dependency list',
          label: 'Standard practice',
          reason: 'This fits teams with a maintained catalog.',
        },
        {
          text: 'Allow additions without review',
          label: 'Caution',
          reason: 'Unreviewed components may bring unexpected maintenance risks.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory current dependencies and identify who approves additions.',
        },
      ],
    },
    {
      prompt: 'Which license identifiers are permitted or which authoritative allowlist applies?',
      whyItMatters: 'License choices affect notices and distribution plans.',
      options: [
        {
          text: 'Use the authoritative approved license allowlist',
          label: 'Recommended',
          reason: 'The existing list supplies the identifiers approved for this project.',
        },
        {
          text: 'Allow MIT and Apache-2.0',
          label: 'Standard practice',
          reason: 'This fits a project whose policy owner has approved those identifiers.',
        },
        {
          text: 'Accept licenses without checking their terms',
          label: 'Caution',
          reason: 'Terms may conflict with the intended distribution.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory license types and ask the policy owner to review them.',
        },
      ],
    },
    {
      prompt: 'How often should dependencies be reviewed for updates?',
      whyItMatters: 'A cadence determines how quickly fixes reach the project.',
      options: [
        {
          text: 'Review updates monthly and prioritize urgent fixes',
          label: 'Recommended',
          reason: 'A regular review keeps changes manageable.',
        },
        {
          text: 'Review updates each release',
          label: 'Standard practice',
          reason: 'This fits products with frequent releases.',
        },
        {
          text: 'Update only when a dependency breaks',
          label: 'Caution',
          reason: 'Known issues may remain unresolved for longer.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Check release frequency and available maintenance capacity.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document dependency approval criteria and owners',
      label: 'Recommended',
      reason: 'A named process makes new component reviews repeatable.',
    },
    {
      text: 'Maintain a license inventory and review update status monthly',
      label: 'Standard practice',
      reason: 'The inventory supports license decisions and planned maintenance.',
    },
  ],
} as const;

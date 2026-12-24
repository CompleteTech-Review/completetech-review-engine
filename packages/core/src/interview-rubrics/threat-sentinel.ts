export default {
  agentKey: 'threat-sentinel',
  key: 'threat-sentinel-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project accepts input from users or external systems',
    'The brief describes sensitive data or connections across trust boundaries',
  ],
  questions: [
    {
      prompt: 'Which sensitive inputs should this project review first?',
      whyItMatters:
        'Input categories guide handling decisions. Discuss other categories separately without sharing actual values.',
      options: [
        {
          text: 'Account credentials or access tokens',
          label: 'Recommended',
          reason: 'Review how authentication inputs enter the system and limit their exposure.',
        },
        {
          text: 'Personal or confidential business information',
          label: 'Standard practice',
          reason: 'Review collection and handling where these inputs support the project.',
        },
        {
          text: 'Unrestricted files or messages from external users',
          label: 'Caution',
          reason: 'These can contain sensitive material or unexpected content that needs handling.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Review planned inputs with the product team and identify their categories without providing values.',
        },
      ],
    },
    {
      prompt: 'How should the team identify trust boundaries in the data flow?',
      whyItMatters: 'Boundary crossings show where inputs and permissions need review.',
      options: [
        {
          text: 'Map external callers, services and data stores',
          label: 'Recommended',
          reason: 'A flow map exposes crossings where validation and authorization matter.',
        },
        {
          text: 'Extend an existing system boundary diagram',
          label: 'Standard practice',
          reason: 'An up to date diagram can capture new integrations efficiently.',
        },
        {
          text: 'Treat all internal traffic as trusted',
          label: 'Caution',
          reason: 'Compromised services can send unexpected requests across boundaries.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List components and who can send data to each one.',
        },
      ],
    },
    {
      prompt: 'Which threat should the project examine first in its threat model?',
      whyItMatters:
        'Priorities guide the first review. Discuss other threats and affected flows separately.',
      options: [
        {
          text: 'Unauthorized access to data or actions',
          label: 'Recommended',
          reason: 'Review who can reach each asset and how permissions are enforced.',
        },
        {
          text: 'Injection through requests or uploaded content',
          label: 'Standard practice',
          reason: 'Review how external input reaches queries, commands and rendered output.',
        },
        {
          text: 'Exposure of credentials through logs or errors',
          label: 'Caution',
          reason: 'Leaked credentials can give an unintended party access to services.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Review the system diagram, valuable assets and entry points to identify likely threats.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document trust boundaries and validate inputs at each crossing',
      label: 'Recommended',
      reason: 'Boundary checks make external assumptions explicit.',
    },
    {
      text: 'Revisit the threat model when data flows or integrations change',
      label: 'Standard practice',
      reason: 'Updated assumptions keep the review aligned with the design.',
    },
  ],
} as const;

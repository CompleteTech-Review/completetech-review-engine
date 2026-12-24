export default {
  agentKey: 'trust-keeper',
  key: 'trust-keeper-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product signs users in or maintains sessions',
    'People have different access roles or belong to separate organizations',
    'The product stores or processes personal data',
  ],
  questions: [
    {
      prompt: 'How should people sign in to the product?',
      whyItMatters: 'The sign-in method shapes account recovery and session controls.',
      options: [
        {
          text: 'Use an established identity provider with managed sessions',
          label: 'Recommended',
          reason: 'This gives the project a defined identity and session lifecycle.',
        },
        {
          text: 'Use organization-managed single sign-on',
          label: 'Standard practice',
          reason: 'This fits customers who already manage access centrally.',
        },
        {
          text: 'Build local accounts and session management',
          label: 'Caution',
          reason: 'Account recovery and session security require ongoing ownership.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the expected users and available identity providers first.',
        },
      ],
    },
    {
      prompt: 'How should access work across roles and organizations?',
      whyItMatters:
        'Role and tenant boundaries determine who can see and change each organization’s resources.',
      options: [
        {
          text: 'Assign roles within each organization and check access on every request',
          label: 'Recommended',
          reason: 'This gives each request a clear role and tenant boundary.',
        },
        {
          text: 'Give all members the same access within their organization',
          label: 'Standard practice',
          reason: 'This fits a small team with shared responsibilities.',
        },
        {
          text: 'Allow access across organizations by default',
          label: 'Caution',
          reason: 'Shared access needs explicit boundaries to avoid unintended exposure.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List the organizations, roles and actions that need access first.',
        },
      ],
    },
    {
      prompt:
        'Which personal data categories will the product handle, including any others specific to this project?',
      whyItMatters:
        'Data categories guide access, storage and retention decisions without collecting actual values.',
      options: [
        {
          text: 'Account identifiers and contact details needed for the service',
          label: 'Recommended',
          reason: 'Identifying essential account and contact data helps limit collection.',
        },
        {
          text: 'Account details plus optional profile information',
          label: 'Standard practice',
          reason: 'This fits a service that has a defined use for profile information.',
        },
        {
          text: 'Account details plus sensitive data such as health information',
          label: 'Caution',
          reason: 'Sensitive categories need careful access, storage and retention decisions.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map the data categories and intended uses without sharing actual values.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document roles and tenant boundaries for each resource',
      label: 'Recommended',
      reason: 'This guides access checks and cross-organization testing.',
    },
    {
      text: 'Record personal data categories and retention periods',
      label: 'Standard practice',
      reason: 'This makes storage and deletion decisions reviewable.',
    },
  ],
} as const;

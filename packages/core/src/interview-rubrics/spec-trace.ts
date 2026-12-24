export default {
  agentKey: 'spec-trace',
  key: 'spec-trace-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The brief describes business rules or validation decisions',
    'A workflow changes state or produces a business outcome',
    'The project needs measurable acceptance criteria',
  ],
  questions: [
    {
      prompt: 'Which rule applies to incomplete submissions, or where is your rule documented?',
      whyItMatters: 'Clear rules help teams implement and check the intended outcomes.',
      options: [
        {
          text: 'Reject submission until required fields are complete',
          label: 'Recommended',
          reason: 'Required fields can be checked before a request enters the workflow.',
        },
        {
          text: 'Allow an incomplete request to be saved as a draft',
          label: 'Standard practice',
          reason: 'Drafts fit workflows where users need to return later.',
        },
        {
          text: 'Accept incomplete requests for later review',
          label: 'Caution',
          reason: 'Reviewers may lack information needed to process requests.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask a domain owner for the applicable rule and its exceptions.',
        },
      ],
    },
    {
      prompt:
        'Which result must a successful submission produce, or where are your criteria documented?',
      whyItMatters:
        'Observable criteria give reviewers a shared basis for deciding whether work is complete.',
      options: [
        {
          text: 'Save the request and show a confirmation',
          label: 'Recommended',
          reason: 'A saved request and visible confirmation can both be verified.',
        },
        {
          text: 'Save the request and show its pending status',
          label: 'Standard practice',
          reason: 'A pending status fits workflows with a later review step.',
        },
        {
          text: 'Show a confirmation without checking the saved request',
          label: 'Caution',
          reason: 'A confirmation alone may not establish that the request was saved.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask the approver for a measurable result and an example.',
        },
      ],
    },
    {
      prompt:
        'Which request flow is essential for the first release, or where is your required flow documented?',
      whyItMatters:
        'A clear workflow boundary helps the team prioritize essential paths and transitions.',
      options: [
        {
          text: 'Create and submit a request through confirmation',
          label: 'Recommended',
          reason: 'This covers a complete path from user intent to an outcome.',
        },
        {
          text: 'Save a draft and return later to submit it',
          label: 'Standard practice',
          reason: 'This fits users who cannot complete a request in one session.',
        },
        {
          text: 'Provide request viewing without a submission path',
          label: 'Caution',
          reason: 'Users may need another channel to make a request.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask the product owner which user goal and steps are essential.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document business rules with examples and exceptions',
      label: 'Recommended',
      reason: 'Examples make domain decisions easier to verify.',
    },
    {
      text: 'Link acceptance criteria to essential workflows',
      label: 'Standard practice',
      reason: 'The links help reviewers see which outcomes each workflow must satisfy.',
    },
  ],
} as const;

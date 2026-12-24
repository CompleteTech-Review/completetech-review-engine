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
      prompt: 'What should happen when a business rule fails?',
      whyItMatters: 'A rule needs an explicit outcome for both valid inputs and exceptions.',
      options: [
        {
          text: 'Stop the action and explain how to correct the problem',
          label: 'Recommended',
          reason: 'A clear failure prevents invalid changes and gives the caller a next step.',
        },
        {
          text: 'Route the exception to an authorized decision maker',
          label: 'Standard practice',
          reason: 'Some rules allow an owner to approve an exception.',
        },
        {
          text: 'Continue and flag the exception for later review',
          label: 'Caution',
          reason: 'An invalid change may take effect before anyone reviews it.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask a domain owner for an example and the permitted exceptions.',
        },
      ],
    },
    {
      prompt: 'What evidence should the acceptance criteria require?',
      whyItMatters:
        'A measurable result lets reviewers check whether the work meets the intended goal.',
      options: [
        {
          text: 'Check observable outcomes for both success and failure',
          label: 'Recommended',
          reason: 'Examples of both outcomes reveal missing error handling.',
        },
        {
          text: 'Demonstrate the expected outcome for a representative case',
          label: 'Standard practice',
          reason: 'A concrete example helps stakeholders agree on the result.',
        },
        {
          text: 'Rely on an informal assessment of the result',
          label: 'Caution',
          reason: 'Different reviewers may apply different standards.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask the approver for an outcome they can verify.',
        },
      ],
    },
    {
      prompt: 'Which workflow paths must the first release support?',
      whyItMatters:
        'Release scope depends on which steps and recovery paths users need to reach their goal.',
      options: [
        {
          text: 'Complete the main workflow and recover from common errors',
          label: 'Recommended',
          reason: 'Users can reach the intended result even when a routine step fails.',
        },
        {
          text: 'Complete the main workflow with manual help for exceptions',
          label: 'Standard practice',
          reason: 'A support team can handle uncommon cases during rollout.',
        },
        {
          text: 'Deliver only one step of the workflow',
          label: 'Caution',
          reason: 'Users may need another tool to finish the task.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Ask the product owner to walk through the essential steps and exceptions.',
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

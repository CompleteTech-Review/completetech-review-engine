export default {
  agentKey: 'signal-watch',
  key: 'signal-watch-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The application runs as a service that needs operational monitoring',
    'The brief mentions logs metrics traces or incident response',
  ],
  questions: [
    {
      prompt: 'How should the team collect logs metrics and traces?',
      whyItMatters:
        'The observability stack determines what evidence is available when diagnosing problems.',
      options: [
        {
          text: 'Use the existing team monitoring stack for logs metrics and traces',
          label: 'Recommended',
          reason: 'A familiar stack can bring service signals together for investigation.',
        },
        {
          text: 'Adopt a managed observability service',
          label: 'Standard practice',
          reason: 'This fits teams that prefer a hosted service and its integrations.',
        },
        {
          text: 'Keep logs only on individual hosts',
          label: 'Caution',
          reason: 'Evidence can be difficult to find after a host is replaced.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory existing monitoring tools and the signals they can collect.',
        },
      ],
    },
    {
      prompt: 'Which events should trigger alerts?',
      whyItMatters:
        'Alert choices affect how quickly the team notices problems and how much noise it receives.',
      options: [
        {
          text: 'Alert on sustained user impact and key service failures',
          label: 'Recommended',
          reason: 'Actionable conditions focus attention on problems needing a response.',
        },
        {
          text: 'Alert on a broader set of infrastructure thresholds',
          label: 'Standard practice',
          reason: 'This fits teams that have tuned thresholds and response procedures.',
        },
        {
          text: 'Alert on every error event',
          label: 'Caution',
          reason: 'Frequent alerts may make important incidents harder to notice.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Review critical user journeys and likely failure signals before setting thresholds.',
        },
      ],
    },
    {
      prompt: 'What on call response should the service expect?',
      whyItMatters: 'Response expectations shape alert routing and incident handoffs.',
      options: [
        {
          text: 'Define an owner and escalation path for service alerts',
          label: 'Recommended',
          reason: 'A clear route helps alerts reach someone who can act.',
        },
        {
          text: 'Use a scheduled on call rotation',
          label: 'Standard practice',
          reason: 'This fits a team with agreed coverage and handoff arrangements.',
        },
        {
          text: 'Send alerts to a shared channel without an owner',
          label: 'Caution',
          reason: 'An alert may go unanswered if everyone assumes someone else will respond.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify service owners and the hours when a response is needed.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document the service signals and where to find them',
      label: 'Recommended',
      reason: 'A shared reference supports investigation during incidents.',
    },
    {
      text: 'Review alert routing and escalation with the service owners',
      label: 'Standard practice',
      reason: 'Owners can check that alerts reach an available responder.',
    },
  ],
} as const;

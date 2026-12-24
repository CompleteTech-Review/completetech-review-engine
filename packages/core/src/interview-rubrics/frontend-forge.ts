export default {
  agentKey: 'frontend-forge',
  key: 'frontend-forge-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project includes a browser interface with interactive components',
    'The brief describes client routing or shared interface state',
  ],
  questions: [
    {
      prompt: 'Which frontend framework should the team use for an existing interface?',
      whyItMatters:
        'The framework affects component reuse and the skills needed to maintain the interface.',
      options: [
        {
          text: 'Continue with the existing supported framework',
          label: 'Recommended',
          reason: 'It preserves established components and team knowledge.',
        },
        {
          text: 'Adopt a different framework for a new interface',
          label: 'Standard practice',
          reason: 'A separate interface may justify its own technology choice.',
        },
        {
          text: 'Use several frameworks in the same interface',
          label: 'Caution',
          reason: 'Check the integration and maintenance costs across components.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason:
            'Inventory the current interface and team experience before selecting a framework.',
        },
      ],
    },
    {
      prompt: 'How should the interface manage shared state?',
      whyItMatters: 'State ownership affects how reliably components update together.',
      options: [
        {
          text: 'Keep state local and share it where needed',
          label: 'Recommended',
          reason: 'Clear ownership keeps simple interactions easier to maintain.',
        },
        {
          text: 'Use a shared state library for complex workflows',
          label: 'Standard practice',
          reason: 'A library can coordinate state across many components.',
        },
        {
          text: 'Copy shared values into many components',
          label: 'Caution',
          reason: 'Copies can drift when updates happen in different places.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map which screens read and update the same information.',
        },
      ],
    },
    {
      prompt: 'How should pages render for the main user journeys?',
      whyItMatters: 'Rendering affects initial load, interactivity and hosting needs.',
      options: [
        {
          text: 'Render initial content on the server and add interactivity in the browser',
          label: 'Recommended',
          reason: 'This supports useful initial content for pages that need interactive controls.',
        },
        {
          text: 'Render in the browser for an authenticated application',
          label: 'Standard practice',
          reason: 'A client rendered interface can fit interactive signed in workflows.',
        },
        {
          text: 'Render every request on the server',
          label: 'Caution',
          reason: 'Check server capacity and response time for frequently visited pages.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Compare page visibility, interactivity and hosting needs first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document component and shared state ownership',
      label: 'Recommended',
      reason: 'Clear ownership helps prevent inconsistent updates.',
    },
    {
      text: 'Measure initial page load and interaction on representative devices',
      label: 'Standard practice',
      reason: 'Measurements inform the rendering choice.',
    },
  ],
} as const;

export default {
  agentKey: 'platform-scout',
  key: 'platform-scout-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The product has a browser or mobile interface',
    'The project depends on operating systems or runtime versions',
  ],
  questions: [
    {
      prompt: 'Which browsers should the web experience support?',
      whyItMatters: 'Browser support determines which features and tests the team must maintain.',
      options: [
        {
          text: 'Support current versions of major browsers used by the audience',
          label: 'Recommended',
          reason: 'This gives a practical starting set that can follow actual usage.',
        },
        {
          text: 'Support a named set of browser versions',
          label: 'Standard practice',
          reason: 'This fits customers with documented compatibility requirements.',
        },
        {
          text: 'Support only one browser',
          label: 'Caution',
          reason: 'People using other browsers may encounter broken workflows.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Review audience usage and customer requirements before naming versions.',
        },
      ],
    },
    {
      prompt: 'Which operating systems and devices should be supported?',
      whyItMatters: 'The device and operating system mix shapes layout and platform testing.',
      options: [
        {
          text: 'Support current desktop and mobile systems used by the audience',
          label: 'Recommended',
          reason: 'This covers common access patterns while keeping the test matrix bounded.',
        },
        {
          text: 'Support a named set of systems and devices',
          label: 'Standard practice',
          reason: 'This fits a product deployed to a controlled fleet.',
        },
        {
          text: 'Target desktop devices alone',
          label: 'Caution',
          reason: 'Mobile users may have an unusable experience.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify the devices and operating systems expected among early users.',
        },
      ],
    },
    {
      prompt: 'Which runtime versions should the application support?',
      whyItMatters: 'Runtime choices affect available APIs and deployment compatibility.',
      options: [
        {
          text: 'Choose a maintained runtime version used by the deployment environment',
          label: 'Recommended',
          reason: 'This aligns development and deployment with a supportable baseline.',
        },
        {
          text: 'Support several named runtime versions',
          label: 'Standard practice',
          reason: 'This fits libraries or deployments with different host requirements.',
        },
        {
          text: 'Allow any runtime version',
          label: 'Caution',
          reason: 'Untested versions can produce inconsistent behavior.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Inventory deployment hosts and their runtime constraints first.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Document a browser and device support matrix for the intended audience',
      label: 'Recommended',
      reason: 'A visible matrix directs compatibility checks.',
    },
    {
      text: 'Run representative tests against the chosen runtime and platforms',
      label: 'Standard practice',
      reason: 'A bounded matrix makes compatibility failures easier to find.',
    },
  ],
} as const;

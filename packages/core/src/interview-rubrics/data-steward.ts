export default {
  agentKey: 'data-steward',
  key: 'data-steward-interview-rubric',
  version: '0.1.0',
  scopeSignals: [
    'The project collects, stores or transforms customer data.',
    'The project defines data retention or deletion workflows.',
  ],
  questions: [
    {
      prompt: 'How should project data be classified?',
      whyItMatters: 'Classification guides handling decisions across data flows.',
      options: [
        {
          text: 'Classify data by sensitivity and record each category',
          label: 'Recommended',
          reason: 'A shared inventory gives teams a basis for handling choices.',
        },
        {
          text: 'Use an existing organization classification scheme',
          label: 'Standard practice',
          reason: 'This fits teams with an established policy.',
        },
        {
          text: 'Treat all data as one category',
          label: 'Caution',
          reason: 'Different handling needs may be overlooked.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Map the data types and consult the data owner.',
        },
      ],
    },
    {
      prompt:
        'What retention period applies to each data category or which approved schedule applies?',
      whyItMatters: 'Retention periods affect storage and deletion schedules.',
      options: [
        {
          text: 'Use the approved retention schedule for each data category',
          label: 'Recommended',
          reason: 'The schedule supplies periods that data owners have reviewed.',
        },
        {
          text: 'Keep operational logs for 30 days and account data for 90 days after closure',
          label: 'Standard practice',
          reason:
            'This fits when data owners approve those periods and account for other categories.',
        },
        {
          text: 'Keep data indefinitely by default',
          label: 'Caution',
          reason: 'Data may outlive its useful purpose and increase storage needs.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'List data purposes and ask owners for approved retention periods.',
        },
      ],
    },
    {
      prompt: 'How should deletion obligations be handled?',
      whyItMatters: 'Deletion planning identifies where data must be removed and tracked.',
      options: [
        {
          text: 'Map deletion requests to each data store and track completion',
          label: 'Recommended',
          reason: 'A store inventory helps teams follow each request through.',
        },
        {
          text: 'Use an existing deletion workflow for covered stores',
          label: 'Standard practice',
          reason: 'This fits stores already included in a maintained process.',
        },
        {
          text: 'Delete only from the primary database',
          label: 'Caution',
          reason: 'Copies and downstream stores may retain the data.',
        },
        {
          text: 'Not sure',
          label: 'Standard practice',
          reason: 'Identify data copies and ask owners which deletion obligations apply.',
        },
      ],
    },
  ],
  recommendations: [
    {
      text: 'Record data categories, owners and retention periods',
      label: 'Recommended',
      reason: 'A shared inventory supports consistent handling decisions.',
    },
    {
      text: 'Document deletion steps for primary and downstream stores',
      label: 'Standard practice',
      reason: 'A mapped workflow helps teams account for data copies.',
    },
  ],
} as const;

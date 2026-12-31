export type ExampleRequirement = {
  key: string;
  text: string;
  source: string;
  status: string;
};

export type ExampleDraft = {
  version: string;
  binding: string;
  summary: string;
  requirements: readonly ExampleRequirement[];
  assumptions: string;
  openQuestions: string;
  verifier?: { result: string; details: string } | undefined;
};

export type ExampleRegisterSession = {
  id: string;
  name: string;
  current: string;
  approved?: { version: string; binding: string };
  drafts: readonly ExampleDraft[];
};

const firstDraft: ExampleDraft = {
  version: '1',
  binding: 'example-binding-v1',
  summary: 'A catalog for the example team.',
  requirements: [
    {
      key: 'REQ-01',
      text: 'Keep a searchable catalog',
      source: 'Interview answer, round 1',
      status: 'Decided',
    },
  ],
  assumptions: 'The team maintains the catalog.',
  openQuestions: 'Who will maintain the entries?',
  verifier: {
    result: 'Recorded: checked',
    details: 'The recorded check found the decided requirement covered.',
  },
};

export const exampleRegisterSessions: readonly ExampleRegisterSession[] = [
  {
    id: 'history',
    name: 'Draft history',
    current: '2',
    approved: { version: '1', binding: 'example-binding-v1' },
    drafts: [
      firstDraft,
      {
        version: '2',
        binding: 'example-binding-v2',
        summary: 'A catalog with a proposed export.',
        // The register order changed, while REQ-01 retains its identity across revisions.
        requirements: [
          {
            key: 'REQ-02',
            text: 'Track catalog changes',
            source: 'Interview answer, round 2',
            status: 'Decided',
          },
          {
            key: 'REQ-01',
            text: 'Support catalog search by name',
            source: 'Interview answer, round 1',
            status: 'Proposed',
          },
          {
            key: 'REQ-03',
            text: 'Add export support',
            source: 'Specialist recommendation, round 2',
            status: 'Proposed',
          },
        ],
        assumptions: 'The team maintains the catalog.',
        openQuestions: 'Which export format is needed?',
        verifier: {
          result: 'Recorded: gaps found',
          details: 'Coverage gap: the decided requirement to track catalog changes has no task.',
        },
      },
    ],
  },
  {
    id: 'unapproved',
    name: 'No approval',
    current: '1',
    drafts: [
      {
        ...firstDraft,
        requirements: [
          {
            key: 'REQ-01',
            text: 'Find entries by category',
            source: 'Interview answer, round 1',
            status: 'Decided',
          },
        ],
      },
    ],
  },
  {
    id: 'missing-verifier',
    name: 'Missing verifier',
    current: '1',
    drafts: [{ ...firstDraft, verifier: undefined }],
  },
];

export function findExampleRequirement(
  sessionId: string,
  version: string,
  requirementKey: string,
): ExampleRequirement | undefined {
  return exampleRegisterSessions
    .find((session) => session.id === sessionId)
    ?.drafts.find((draft) => draft.version === version)
    ?.requirements.find((requirement) => requirement.key === requirementKey);
}

type TranscriptEntry = { role: 'user' | 'assistant'; text: string };
type FindingSummary = { id: string; title: string };
type PriorTurn = {
  transcript: readonly TranscriptEntry[];
  findings: readonly (FindingSummary & { draftNote: string })[];
};
type ContextPattern = 'fresh' | 'continued' | 'findings-only';
type FixtureInput = { context: ContextPattern; task: string; prior: PriorTurn };
type FixtureOutput = { task: string } & (
  | { context: 'fresh' }
  | { context: 'continued'; transcript: TranscriptEntry[] }
  | { context: 'findings-only'; findings: FindingSummary[] }
);

// Illustrative output for issue #98. The prior turn is supplied by the fixture.
// The runtime's context selection and wire format require their own contract.
export function projectFixtureContext({ context, task, prior }: FixtureInput): FixtureOutput {
  switch (context) {
    case 'fresh':
      return { context, task };
    case 'continued':
      return {
        context,
        task,
        transcript: prior.transcript.map(({ role, text }) => ({ role, text })),
      };
    case 'findings-only':
      return { context, task, findings: prior.findings.map(({ id, title }) => ({ id, title })) };
  }
}

const task = 'Review the fictional garden handbook.';
const sectionReview: PriorTurn = {
  transcript: [
    { role: 'user', text: 'Does the overview come first?' },
    { role: 'assistant', text: 'It currently follows the glossary.' },
  ],
  findings: [
    {
      id: 'overview-order',
      title: 'Move the overview before the glossary',
      draftNote: 'It currently follows the glossary.',
    },
    {
      id: 'heading-case',
      title: 'Use sentence case in headings',
      draftNote: 'One heading still uses title case.',
    },
  ],
};
const captionReview: PriorTurn = {
  transcript: [{ role: 'assistant', text: 'The illustrations already have captions.' }],
  findings: [],
};

export const contextPatternCases = [
  {
    name: 'fresh context excludes earlier findings and transcript',
    input: { context: 'fresh', task, prior: sectionReview },
    expected: { context: 'fresh', task },
  },
  {
    name: 'fresh context stays the same when the prior turn changes',
    input: { context: 'fresh', task, prior: captionReview },
    expected: { context: 'fresh', task },
  },
  {
    name: 'continued context carries the selected transcript in order',
    input: { context: 'continued', task, prior: sectionReview },
    expected: {
      context: 'continued',
      task,
      transcript: [
        { role: 'user', text: 'Does the overview come first?' },
        { role: 'assistant', text: 'It currently follows the glossary.' },
      ],
    },
  },
  {
    name: 'continued context uses the transcript from the other selected turn',
    input: { context: 'continued', task, prior: captionReview },
    expected: {
      context: 'continued',
      task,
      transcript: [{ role: 'assistant', text: 'The illustrations already have captions.' }],
    },
  },
  {
    name: 'findings-only context projects structured findings without transcripts or draft notes',
    input: { context: 'findings-only', task, prior: sectionReview },
    expected: {
      context: 'findings-only',
      task,
      findings: [
        { id: 'overview-order', title: 'Move the overview before the glossary' },
        { id: 'heading-case', title: 'Use sentence case in headings' },
      ],
    },
  },
  {
    name: 'findings-only context retains an empty list when a transcript exists',
    input: { context: 'findings-only', task, prior: captionReview },
    expected: { context: 'findings-only', task, findings: [] },
  },
] satisfies { name: string; input: FixtureInput; expected: FixtureOutput }[];

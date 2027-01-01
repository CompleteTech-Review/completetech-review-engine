import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  sanitizePublishedText,
  ShipReadySummarySchema,
  type Finding,
  type MandatoryToolInput,
  type ModelVote,
  type SpecialistResultInput,
  type SpendStopReason,
  type WorkflowState,
} from '../src/index.js';

const HEAD_SHA = 'a'.repeat(40);
const BLOCKING_REASON = 'finding meets the blocking policy';
const ADVISORY_REASON = 'advisory findings or abstentions recorded';
const safe = (text: string): string => sanitizePublishedText(text, { singleLine: true });

interface Names {
  specFailA: string;
  specFailB: string;
  specMiss: string;
  specSkip: string;
  specRoster: string;
  specPromoted: string;
  specOptFail: string;
  specOptSkip: string;
  specOptOk: string;
  toolFailA: string;
  toolFailB: string;
  toolMiss: string;
  toolSkip: string;
  toolOptFail: string;
  toolOptSkip: string;
  toolOk: string;
  findingBlockA: string;
  findingBlockB: string;
  findingAdvisory: string;
  voterA: string;
  voterB: string;
}

const PLAIN_NAMES: Names = {
  specFailA: 'spec-fail-a',
  specFailB: 'spec-fail-b',
  specMiss: 'spec-miss',
  specSkip: 'spec-skip',
  specRoster: 'spec-roster-missing',
  specPromoted: 'spec-roster-promoted',
  specOptFail: 'spec-opt-fail',
  specOptSkip: 'spec-opt-skip',
  specOptOk: 'spec-opt-ok',
  toolFailA: 'tool-fail-a',
  toolFailB: 'tool-fail-b',
  toolMiss: 'tool-miss',
  toolSkip: 'tool-skip',
  toolOptFail: 'tool-opt-fail',
  toolOptSkip: 'tool-opt-skip',
  toolOk: 'tool-ok',
  findingBlockA: 'finding-block-a',
  findingBlockB: 'finding-block-b',
  findingAdvisory: 'finding-advisory',
  voterA: 'verifier-a',
  voterB: 'verifier-b',
};

const UNTRUSTED_NAMES: Names = {
  specFailA: 'spec-fail-a <script>alert(1)</script> @owner',
  specFailB: 'spec-fail-b\n```ts',
  specMiss: 'spec-miss <img src=x> @reviewer',
  specSkip: 'spec-skip\n```md',
  specRoster: 'spec-roster <script> @team',
  specPromoted: 'spec-promoted <img src=x>',
  specOptFail: 'spec-opt-fail @opt-owner',
  specOptSkip: 'spec-opt-skip\n```sh',
  specOptOk: 'spec-opt-ok <script>ok</script>',
  toolFailA: 'tool-fail-a <img src=x> @ci',
  toolFailB: 'tool-fail-b\n```ts',
  toolMiss: 'tool-miss <script> @ops',
  toolSkip: 'tool-skip\n```js',
  toolOptFail: 'tool-opt-fail @helper',
  toolOptSkip: 'tool-opt-skip <img src=x>',
  toolOk: 'tool-ok @ci',
  findingBlockA: 'finding-block-a <script> @sec',
  findingBlockB: 'finding-block-b\n```ts',
  findingAdvisory: 'finding-advisory <img src=x> @dev',
  voterA: 'verifier-a @bot',
  voterB: 'verifier-b <script>',
};

function makeFinding(
  id: string,
  agentId: string,
  evidenceLevel: Finding['evidenceLevel'],
): Finding {
  return {
    id,
    fingerprint: `fp-${id}`,
    agentId,
    title: `Title for ${id}`,
    body: `Body for ${id}`,
    severity: 'blocker',
    evidenceLevel,
    confidence: 0.95,
    file: `src/${id}.ts`,
    line: 1,
    status: 'open',
    headSha: HEAD_SHA,
  };
}

function compareCodepoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface ScenarioSpec {
  name: string;
  expectedState: WorkflowState;
  expectedBlocking: boolean;
  expectedRequiresHuman: boolean;
  humanReviewRequested?: boolean;
  hasNotes?: boolean;
  budgetReasons?: SpendStopReason[];
  build: (names: Names) => {
    findings: Finding[];
    mandatoryTools: MandatoryToolInput[];
    votes: ModelVote[];
    specialists: SpecialistResultInput[];
    requiredSpecialists: string[];
    expectedNarrative: string;
    excludedFromNarrative: string[];
    expectedBlockers: string[];
    expectedIncomplete: string[];
    expectedCoverage: Array<{
      specialist: string;
      required: boolean;
      status: 'completed' | 'failed' | 'missing' | 'skipped';
    }>;
  };
}

const SCENARIOS: ScenarioSpec[] = [
  {
    name: 'failed required specialists take narrative precedence over incomplete specialists, tools, budget, blocking findings, and disputes',
    expectedState: 'failed',
    expectedBlocking: true,
    expectedRequiresHuman: false,
    humanReviewRequested: true,
    budgetReasons: ['run_cap', 'daily_cap'],
    build: (n) => {
      const narrativeReasons = [
        `failed required specialist: ${safe(n.specFailA)}`,
        `failed required specialist: ${safe(n.specFailB)}`,
      ];
      return {
        findings: [
          makeFinding(n.findingBlockA, n.specFailA, 'static_tool'),
          makeFinding(n.findingAdvisory, n.specOptOk, 'model_inferred'),
        ],
        mandatoryTools: [
          { tool: n.toolFailA, required: true, status: 'failed' },
          { tool: n.toolMiss, required: true, status: 'missing' },
          { tool: n.toolOptFail, required: false, status: 'failed' },
        ],
        votes: [
          { agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' },
          { agentId: n.voterB, findingId: n.findingAdvisory, vote: 'abstain' },
        ],
        specialists: [
          { agentId: n.specFailA, required: true, status: 'failed' },
          { agentId: n.specFailB, required: true, status: 'failed' },
          { agentId: n.specMiss, required: true, status: 'missing' },
          { agentId: n.specSkip, required: true, status: 'skipped' },
          { agentId: n.specOptFail, required: false, status: 'failed' },
          { agentId: n.specOptSkip, required: false, status: 'skipped' },
          { agentId: n.specOptOk, required: false, status: 'completed' },
        ],
        requiredSpecialists: [n.specRoster],
        expectedNarrative: `Workflow state: failed. ${narrativeReasons.join('; ')}`,
        excludedFromNarrative: [
          `missing required specialist: ${safe(n.specMiss)}`,
          `skipped required specialist: ${safe(n.specSkip)}`,
          `missing required specialist: ${safe(n.specRoster)}`,
          `failed required tool: ${safe(n.toolFailA)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
          'budget exhausted',
          BLOCKING_REASON,
          'model votes disagree',
          'human review requested',
          `failed optional specialist: ${safe(n.specOptFail)}`,
          `failed optional tool: ${safe(n.toolOptFail)}`,
        ],
        expectedBlockers: [
          safe('Budget exhausted: run_cap, daily_cap'),
          `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
          `failed required tool: ${safe(n.toolFailA)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
          `failed required specialist: ${safe(n.specFailA)}`,
          `failed required specialist: ${safe(n.specFailB)}`,
          `missing required specialist: ${safe(n.specMiss)}`,
          `missing required specialist: ${safe(n.specRoster)}`,
          `skipped required specialist: ${safe(n.specSkip)}`,
        ],
        expectedIncomplete: [
          `failed required tool: ${safe(n.toolFailA)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
          `failed optional tool: ${safe(n.toolOptFail)}`,
          `failed required specialist: ${safe(n.specFailA)}`,
          `failed required specialist: ${safe(n.specFailB)}`,
          `missing required specialist: ${safe(n.specMiss)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          `skipped optional specialist: ${safe(n.specOptSkip)}`,
          `missing required specialist: ${safe(n.specRoster)}`,
          `skipped required specialist: ${safe(n.specSkip)}`,
          safe('Budget exhausted: run_cap, daily_cap'),
        ],
        expectedCoverage: [
          { specialist: safe(n.specFailA), required: true, status: 'failed' },
          { specialist: safe(n.specFailB), required: true, status: 'failed' },
          { specialist: safe(n.specMiss), required: true, status: 'missing' },
          { specialist: safe(n.specOptFail), required: false, status: 'failed' },
          { specialist: safe(n.specOptOk), required: false, status: 'completed' },
          { specialist: safe(n.specOptSkip), required: false, status: 'skipped' },
          { specialist: safe(n.specRoster), required: true, status: 'missing' },
          { specialist: safe(n.specSkip), required: true, status: 'skipped' },
        ],
      };
    },
  },
  {
    name: 'missing and skipped required specialists (including roster promotion) take narrative precedence over failed tools, budget, and findings',
    expectedState: 'incomplete',
    expectedBlocking: true,
    expectedRequiresHuman: true,
    humanReviewRequested: true,
    budgetReasons: ['reservation_exhausted'],
    build: (n) => {
      const narrativeEntries = [
        {
          id: n.specMiss,
          line: `missing required specialist: ${safe(n.specMiss)}`,
        },
        {
          id: n.specPromoted,
          line: `skipped required specialist: ${safe(n.specPromoted)}`,
        },
        {
          id: n.specRoster,
          line: `missing required specialist: ${safe(n.specRoster)}`,
        },
      ].sort((a, b) => compareCodepoints(a.id, b.id));
      return {
        findings: [makeFinding(n.findingBlockA, n.specOptOk, 'static_tool')],
        mandatoryTools: [
          { tool: n.toolFailA, required: true, status: 'failed' },
          { tool: n.toolSkip, required: true, status: 'skipped' },
          { tool: n.toolOptSkip, required: false, status: 'skipped' },
        ],
        votes: [{ agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' }],
        specialists: [
          { agentId: n.specMiss, required: true, status: 'missing' },
          // Supplied as optional, but promoted to required by requiredSpecialists.
          { agentId: n.specPromoted, required: false, status: 'skipped' },
          { agentId: n.specOptFail, required: false, status: 'failed' },
          { agentId: n.specOptOk, required: false, status: 'completed' },
        ],
        requiredSpecialists: [n.specRoster, n.specPromoted],
        expectedNarrative: `Workflow state: incomplete. ${narrativeEntries.map((e) => e.line).join('; ')}`,
        excludedFromNarrative: [
          `failed required tool: ${safe(n.toolFailA)}`,
          `skipped required tool: ${safe(n.toolSkip)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          'budget exhausted',
          BLOCKING_REASON,
          'model votes disagree',
          'human review requested',
        ],
        expectedBlockers: [
          safe('Budget exhausted: reservation_exhausted'),
          `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
          `failed required tool: ${safe(n.toolFailA)}`,
          `skipped required tool: ${safe(n.toolSkip)}`,
          ...narrativeEntries.map((e) => e.line),
        ],
        expectedIncomplete: [
          `failed required tool: ${safe(n.toolFailA)}`,
          `skipped optional tool: ${safe(n.toolOptSkip)}`,
          `skipped required tool: ${safe(n.toolSkip)}`,
          ...[
            { id: n.specMiss, line: `missing required specialist: ${safe(n.specMiss)}` },
            { id: n.specOptFail, line: `failed optional specialist: ${safe(n.specOptFail)}` },
            { id: n.specPromoted, line: `skipped required specialist: ${safe(n.specPromoted)}` },
            { id: n.specRoster, line: `missing required specialist: ${safe(n.specRoster)}` },
          ]
            .sort((a, b) => compareCodepoints(a.id, b.id))
            .map((e) => e.line),
          safe('Budget exhausted: reservation_exhausted'),
        ],
        expectedCoverage: [
          {
            raw: n.specMiss,
            specialist: safe(n.specMiss),
            required: true,
            status: 'missing' as const,
          },
          {
            raw: n.specOptFail,
            specialist: safe(n.specOptFail),
            required: false,
            status: 'failed' as const,
          },
          {
            raw: n.specOptOk,
            specialist: safe(n.specOptOk),
            required: false,
            status: 'completed' as const,
          },
          {
            raw: n.specPromoted,
            specialist: safe(n.specPromoted),
            required: true,
            status: 'skipped' as const,
          },
          {
            raw: n.specRoster,
            specialist: safe(n.specRoster),
            required: true,
            status: 'missing' as const,
          },
        ]
          .sort((a, b) => compareCodepoints(a.raw, b.raw))
          .map(({ specialist, required, status }) => ({ specialist, required, status })),
      };
    },
  },
  {
    name: 'failed required tools take narrative precedence over incomplete tools, optional specialist failures, budget, blocking findings, and disputes',
    expectedState: 'failed',
    expectedBlocking: true,
    expectedRequiresHuman: false,
    humanReviewRequested: true,
    budgetReasons: ['monthly_cap'],
    build: (n) => {
      const narrativeReasons = [
        `failed required tool: ${safe(n.toolFailA)}`,
        `failed required tool: ${safe(n.toolFailB)}`,
      ];
      return {
        findings: [makeFinding(n.findingBlockA, n.specOptOk, 'static_tool')],
        mandatoryTools: [
          { tool: n.toolFailA, required: true, status: 'failed' },
          { tool: n.toolFailB, required: true, status: 'failed' },
          { tool: n.toolMiss, required: true, status: 'missing' },
          { tool: n.toolOptFail, required: false, status: 'failed' },
        ],
        votes: [{ agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' }],
        specialists: [
          { agentId: n.specOptOk, required: true, status: 'completed' },
          { agentId: n.specOptFail, required: false, status: 'failed' },
          { agentId: n.specOptSkip, required: false, status: 'skipped' },
        ],
        requiredSpecialists: [],
        expectedNarrative: `Workflow state: failed. ${narrativeReasons.join('; ')}`,
        excludedFromNarrative: [
          `missing required tool: ${safe(n.toolMiss)}`,
          `failed optional tool: ${safe(n.toolOptFail)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          'budget exhausted',
          BLOCKING_REASON,
          'model votes disagree',
          'human review requested',
        ],
        expectedBlockers: [
          safe('Budget exhausted: monthly_cap'),
          `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
          `failed required tool: ${safe(n.toolFailA)}`,
          `failed required tool: ${safe(n.toolFailB)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
        ],
        expectedIncomplete: [
          `failed required tool: ${safe(n.toolFailA)}`,
          `failed required tool: ${safe(n.toolFailB)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
          `failed optional tool: ${safe(n.toolOptFail)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          `skipped optional specialist: ${safe(n.specOptSkip)}`,
          safe('Budget exhausted: monthly_cap'),
        ],
        expectedCoverage: [
          { specialist: safe(n.specOptFail), required: false, status: 'failed' },
          { specialist: safe(n.specOptOk), required: true, status: 'completed' },
          { specialist: safe(n.specOptSkip), required: false, status: 'skipped' },
        ],
      };
    },
  },
  {
    name: 'missing and skipped required tools take narrative precedence over budget, blocking findings, human review, and disputes',
    expectedState: 'incomplete',
    expectedBlocking: true,
    expectedRequiresHuman: true,
    humanReviewRequested: true,
    budgetReasons: ['reservation_closed'],
    build: (n) => {
      const narrativeReasons = [
        `missing required tool: ${safe(n.toolMiss)}`,
        `skipped required tool: ${safe(n.toolSkip)}`,
      ];
      return {
        findings: [makeFinding(n.findingBlockA, n.specOptOk, 'static_tool')],
        mandatoryTools: [
          { tool: n.toolMiss, required: true, status: 'missing' },
          { tool: n.toolSkip, required: true, status: 'skipped' },
          { tool: n.toolOptFail, required: false, status: 'failed' },
        ],
        votes: [{ agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' }],
        specialists: [
          { agentId: n.specOptOk, required: true, status: 'completed' },
          { agentId: n.specOptFail, required: false, status: 'failed' },
        ],
        requiredSpecialists: [],
        expectedNarrative: `Workflow state: incomplete. ${narrativeReasons.join('; ')}`,
        excludedFromNarrative: [
          `failed optional tool: ${safe(n.toolOptFail)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          'budget exhausted',
          BLOCKING_REASON,
          'model votes disagree',
          'human review requested',
        ],
        expectedBlockers: [
          safe('Budget exhausted: reservation_closed'),
          `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
          `missing required tool: ${safe(n.toolMiss)}`,
          `skipped required tool: ${safe(n.toolSkip)}`,
        ],
        expectedIncomplete: [
          `missing required tool: ${safe(n.toolMiss)}`,
          `failed optional tool: ${safe(n.toolOptFail)}`,
          `skipped required tool: ${safe(n.toolSkip)}`,
          `failed optional specialist: ${safe(n.specOptFail)}`,
          safe('Budget exhausted: reservation_closed'),
        ],
        expectedCoverage: [
          { specialist: safe(n.specOptFail), required: false, status: 'failed' },
          { specialist: safe(n.specOptOk), required: true, status: 'completed' },
        ],
      };
    },
  },
  {
    name: 'exhausted budget takes narrative precedence over blocking findings, human review, and disputes while retaining them in blockers',
    expectedState: 'incomplete',
    expectedBlocking: true,
    expectedRequiresHuman: true,
    humanReviewRequested: true,
    budgetReasons: ['run_cap'],
    build: (n) => ({
      findings: [makeFinding(n.findingBlockA, n.specOptOk, 'static_tool')],
      mandatoryTools: [
        { tool: n.toolOk, required: true, status: 'passed' },
        { tool: n.toolOptSkip, required: false, status: 'skipped' },
      ],
      votes: [{ agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' }],
      specialists: [
        { agentId: n.specOptOk, required: true, status: 'completed' },
        { agentId: n.specOptFail, required: false, status: 'failed' },
      ],
      requiredSpecialists: [],
      expectedNarrative: `Workflow state: incomplete. ${safe('budget exhausted: run_cap')}`,
      excludedFromNarrative: [
        BLOCKING_REASON,
        'human review requested',
        'model votes disagree',
        `failed optional specialist: ${safe(n.specOptFail)}`,
        `skipped optional tool: ${safe(n.toolOptSkip)}`,
      ],
      expectedBlockers: [
        safe('Budget exhausted: run_cap'),
        `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
      ],
      expectedIncomplete: [
        `skipped optional tool: ${safe(n.toolOptSkip)}`,
        `failed optional specialist: ${safe(n.specOptFail)}`,
        safe('Budget exhausted: run_cap'),
      ],
      expectedCoverage: [
        { specialist: safe(n.specOptFail), required: false, status: 'failed' },
        { specialist: safe(n.specOptOk), required: true, status: 'completed' },
      ],
    }),
  },
  {
    name: 'blocking findings take narrative precedence over human review and disputed votes while keeping optional failures in incomplete',
    expectedState: 'changes_requested',
    expectedBlocking: true,
    expectedRequiresHuman: false,
    humanReviewRequested: true,
    build: (n) => ({
      findings: [
        makeFinding(n.findingBlockA, n.specOptOk, 'static_tool'),
        makeFinding(n.findingBlockB, n.specOptOk, 'static_tool'),
      ],
      mandatoryTools: [
        { tool: n.toolOk, required: true, status: 'passed' },
        { tool: n.toolOptFail, required: false, status: 'failed' },
      ],
      votes: [
        { agentId: n.voterA, findingId: n.findingBlockA, vote: 'disagree' },
        { agentId: n.voterB, findingId: n.findingBlockB, vote: 'disagree' },
      ],
      specialists: [
        { agentId: n.specOptOk, required: true, status: 'completed' },
        { agentId: n.specOptSkip, required: false, status: 'skipped' },
      ],
      requiredSpecialists: [],
      expectedNarrative: `Workflow state: changes_requested. ${BLOCKING_REASON}; ${BLOCKING_REASON}`,
      excludedFromNarrative: [
        'human review requested',
        'model votes disagree',
        `failed optional tool: ${safe(n.toolOptFail)}`,
        `skipped optional specialist: ${safe(n.specOptSkip)}`,
      ],
      expectedBlockers: [
        `${BLOCKING_REASON}: ${safe(n.findingBlockA)}`,
        `${BLOCKING_REASON}: ${safe(n.findingBlockB)}`,
      ],
      expectedIncomplete: [
        `failed optional tool: ${safe(n.toolOptFail)}`,
        `skipped optional specialist: ${safe(n.specOptSkip)}`,
      ],
      expectedCoverage: [
        { specialist: safe(n.specOptOk), required: true, status: 'completed' },
        { specialist: safe(n.specOptSkip), required: false, status: 'skipped' },
      ],
    }),
  },
  {
    name: 'disputed votes on advisory findings produce disputed state while optional failures stay in incomplete only',
    expectedState: 'disputed',
    expectedBlocking: true,
    expectedRequiresHuman: true,
    build: (n) => ({
      findings: [makeFinding(n.findingAdvisory, n.specOptOk, 'model_inferred')],
      mandatoryTools: [
        { tool: n.toolOk, required: true, status: 'passed' },
        { tool: n.toolOptSkip, required: false, status: 'skipped' },
      ],
      votes: [{ agentId: n.voterA, findingId: n.findingAdvisory, vote: 'disagree' }],
      specialists: [
        { agentId: n.specOptOk, required: true, status: 'completed' },
        { agentId: n.specOptFail, required: false, status: 'failed' },
      ],
      requiredSpecialists: [],
      expectedNarrative: 'Workflow state: disputed. model votes disagree: 1',
      excludedFromNarrative: [
        ADVISORY_REASON,
        `failed optional specialist: ${safe(n.specOptFail)}`,
        `skipped optional tool: ${safe(n.toolOptSkip)}`,
      ],
      expectedBlockers: [],
      expectedIncomplete: [
        `skipped optional tool: ${safe(n.toolOptSkip)}`,
        `failed optional specialist: ${safe(n.specOptFail)}`,
      ],
      expectedCoverage: [
        { specialist: safe(n.specOptFail), required: false, status: 'failed' },
        { specialist: safe(n.specOptOk), required: true, status: 'completed' },
      ],
    }),
  },
  {
    name: 'human review request takes narrative precedence over advisory findings and disputed votes',
    expectedState: 'human_review',
    expectedBlocking: true,
    expectedRequiresHuman: true,
    humanReviewRequested: true,
    hasNotes: true,
    build: (n) => ({
      findings: [makeFinding(n.findingAdvisory, n.specOptOk, 'model_inferred')],
      mandatoryTools: [{ tool: n.toolOk, required: true, status: 'passed' }],
      votes: [{ agentId: n.voterA, findingId: n.findingAdvisory, vote: 'disagree' }],
      specialists: [
        { agentId: n.specOptOk, required: true, status: 'completed' },
        { agentId: n.specOptSkip, required: false, status: 'skipped' },
      ],
      requiredSpecialists: [],
      expectedNarrative: 'Workflow state: human_review. human review requested',
      excludedFromNarrative: [ADVISORY_REASON, 'model votes disagree'],
      expectedBlockers: [],
      expectedIncomplete: [`skipped optional specialist: ${safe(n.specOptSkip)}`],
      expectedCoverage: [
        { specialist: safe(n.specOptOk), required: true, status: 'completed' },
        { specialist: safe(n.specOptSkip), required: false, status: 'skipped' },
      ],
    }),
  },
  {
    name: 'approved outcome with complete required and optional coverage emits no blockers or incomplete entries',
    expectedState: 'approved',
    expectedBlocking: false,
    expectedRequiresHuman: false,
    build: (n) => ({
      findings: [],
      mandatoryTools: [{ tool: n.toolOk, required: true, status: 'passed' }],
      votes: [],
      specialists: [
        { agentId: n.specOptOk, required: true, status: 'completed' },
        { agentId: n.specOptFail, required: false, status: 'completed' },
      ],
      requiredSpecialists: [],
      expectedNarrative: 'Workflow state: approved. No additional policy reasons recorded.',
      excludedFromNarrative: [n.specOptOk, n.toolOk],
      expectedBlockers: [],
      expectedIncomplete: [],
      expectedCoverage: [
        { specialist: safe(n.specOptFail), required: false, status: 'completed' },
        { specialist: safe(n.specOptOk), required: true, status: 'completed' },
      ],
    }),
  },
];

function runScenario(scenario: ScenarioSpec, names: Names, reverseInputs: boolean) {
  const built = scenario.build(names);
  const findings = reverseInputs ? [...built.findings].reverse() : built.findings;
  const mandatoryTools = reverseInputs ? [...built.mandatoryTools].reverse() : built.mandatoryTools;
  const votes = reverseInputs ? [...built.votes].reverse() : built.votes;
  const specialists = reverseInputs ? [...built.specialists].reverse() : built.specialists;
  const requiredSpecialists = reverseInputs
    ? [...built.requiredSpecialists].reverse()
    : built.requiredSpecialists;

  const decision = computeAgentDecision({
    findings,
    mandatoryTools,
    votes,
    ...(scenario.budgetReasons === undefined
      ? {}
      : { budget: { exhausted: true, reasons: scenario.budgetReasons } }),
  });
  const workflow = deriveWorkflowState({
    decision,
    specialists,
    requiredSpecialists,
    humanReviewRequested: scenario.humanReviewRequested ?? false,
    hasNotes: scenario.hasNotes ?? false,
  });
  const before = structuredClone({ decision, workflow });
  const rawSummary = createShipReadySummary({ decision, workflow });
  const parsedSummary = ShipReadySummarySchema.parse(rawSummary);

  return { built, decision, workflow, before, rawSummary, parsedSummary };
}

describe('ShipReady coverage reconciliation', () => {
  it.each(SCENARIOS)('$name', (scenario) => {
    const { built, decision, workflow, before, rawSummary, parsedSummary } = runScenario(
      scenario,
      PLAIN_NAMES,
      false,
    );

    expect(parsedSummary).toEqual(rawSummary);
    expect(parsedSummary.state).toBe(scenario.expectedState);
    expect(parsedSummary.blocking).toBe(scenario.expectedBlocking);
    expect(parsedSummary.requiresHuman).toBe(scenario.expectedRequiresHuman);

    expect(parsedSummary.state).toBe(workflow.state);
    expect(parsedSummary.blocking).toBe(workflow.blocking);
    expect(parsedSummary.requiresHuman).toBe(workflow.requiresHuman);

    expect(parsedSummary.narrative).toBe(built.expectedNarrative);
    for (const excluded of built.excludedFromNarrative) {
      expect(parsedSummary.narrative).not.toContain(excluded);
    }

    expect(parsedSummary.blockers).toEqual(built.expectedBlockers);
    expect(parsedSummary.incomplete).toEqual(built.expectedIncomplete);
    expect(parsedSummary.coverage).toEqual(built.expectedCoverage);
    expect({ decision, workflow }).toEqual(before);
  });

  it.each(SCENARIOS)('is invariant to reordered inputs: $name', (scenario) => {
    const forward = runScenario(scenario, PLAIN_NAMES, false);
    const reversed = runScenario(scenario, PLAIN_NAMES, true);

    expect(reversed.decision).toEqual(forward.decision);
    expect(reversed.workflow).toEqual(forward.workflow);
    expect(reversed.parsedSummary).toEqual(forward.parsedSummary);
    expect(reversed.parsedSummary.state).toBe(forward.workflow.state);
    expect(reversed.parsedSummary.blocking).toBe(forward.workflow.blocking);
    expect(reversed.parsedSummary.requiresHuman).toBe(forward.workflow.requiresHuman);
  });

  it.each(SCENARIOS)(
    'sanitizes untrusted names without altering state, flags, coverage, or reconciliation lists: $name',
    (scenario) => {
      const plain = runScenario(scenario, PLAIN_NAMES, false);
      const untrusted = runScenario(scenario, UNTRUSTED_NAMES, false);
      const untrustedReversed = runScenario(scenario, UNTRUSTED_NAMES, true);

      expect(untrusted.parsedSummary).toEqual(untrusted.rawSummary);
      expect(untrustedReversed.parsedSummary).toEqual(untrusted.parsedSummary);

      expect(untrusted.parsedSummary.state).toBe(plain.parsedSummary.state);
      expect(untrusted.parsedSummary.blocking).toBe(plain.parsedSummary.blocking);
      expect(untrusted.parsedSummary.requiresHuman).toBe(plain.parsedSummary.requiresHuman);
      expect(untrusted.parsedSummary.state).toBe(untrusted.workflow.state);
      expect(untrusted.parsedSummary.blocking).toBe(untrusted.workflow.blocking);
      expect(untrusted.parsedSummary.requiresHuman).toBe(untrusted.workflow.requiresHuman);

      expect(untrusted.parsedSummary.narrative).toBe(untrusted.built.expectedNarrative);
      for (const excluded of untrusted.built.excludedFromNarrative) {
        expect(untrusted.parsedSummary.narrative).not.toContain(excluded);
      }

      expect(untrusted.parsedSummary.blockers).toEqual(untrusted.built.expectedBlockers);
      expect(untrusted.parsedSummary.incomplete).toEqual(untrusted.built.expectedIncomplete);
      expect(untrusted.parsedSummary.coverage).toEqual(untrusted.built.expectedCoverage);

      expect(untrusted.parsedSummary.blockers).toHaveLength(plain.parsedSummary.blockers.length);
      expect(untrusted.parsedSummary.incomplete).toHaveLength(
        plain.parsedSummary.incomplete.length,
      );
      expect(untrusted.parsedSummary.coverage).toHaveLength(plain.parsedSummary.coverage.length);

      const serialized = JSON.stringify(untrusted.parsedSummary);
      expect(serialized).not.toContain('<script>');
      expect(serialized).not.toContain('<img');
      expect(serialized).not.toContain('@owner');
      expect(serialized).not.toContain('@reviewer');
      expect(serialized).not.toContain('@team');
      expect(serialized).not.toContain('@ci');
      expect(serialized).not.toContain('@ops');
      expect(serialized).not.toContain('@dev');
      expect(serialized).not.toContain('@bot');
      expect(serialized).not.toContain('```');
    },
  );
});

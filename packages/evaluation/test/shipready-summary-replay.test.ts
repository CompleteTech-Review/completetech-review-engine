import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  ShipReadySummarySchema,
  type Finding,
  type ModelVote,
  type ShipReadySummary,
} from '@ctr/core';
import { loadReadinessCorpus, type ReadinessCase } from '../src/readiness-corpus.js';
import { evaluateReadinessCorpus } from '../src/readiness-runtime.js';

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/readiness-policy-v1.json', import.meta.url),
);
const headSha = 'a'.repeat(40);
const findingId = 'readiness-synthetic-finding';

interface ExpectedPresentation {
  readonly coverage: ShipReadySummary['coverage'];
  readonly blockers: readonly string[];
  readonly incomplete: readonly string[];
  readonly narrativeIncludes: readonly string[];
}

// Independently authored literal expectations for every committed readiness case.
const expectedPresentationByCaseId: Record<string, ExpectedPresentation> = {
  'pass-default-comment': {
    coverage: [],
    blockers: [],
    incomplete: [],
    narrativeIncludes: ['Workflow state: approved.'],
  },
  'pass-preview-approve': {
    coverage: [],
    blockers: [],
    incomplete: [],
    narrativeIncludes: ['Workflow state: approved.'],
  },
  'advisory-static': {
    coverage: [],
    blockers: [],
    incomplete: [],
    narrativeIncludes: ['Workflow state: approved_with_notes.'],
  },
  'block-static-preview': {
    coverage: [],
    blockers: [`finding meets the blocking policy: ${findingId}`],
    incomplete: [],
    narrativeIncludes: ['Workflow state: changes_requested.', 'finding meets the blocking policy'],
  },
  'consensus-inconclusive': {
    coverage: [],
    blockers: [],
    incomplete: [],
    narrativeIncludes: ['Workflow state: disputed.'],
  },
  'sticky-inconclusive-accepted': {
    coverage: [],
    blockers: [],
    incomplete: [],
    narrativeIncludes: ['Workflow state: disputed.'],
  },
  'missing-required-specialist': {
    coverage: [{ specialist: 'synthetic-required', required: true, status: 'missing' }],
    blockers: ['missing required specialist: synthetic-required'],
    incomplete: ['missing required specialist: synthetic-required'],
    narrativeIncludes: [
      'Workflow state: incomplete.',
      'missing required specialist: synthetic-required',
    ],
  },
  'failed-required-specialist': {
    coverage: [{ specialist: 'synthetic-required', required: true, status: 'failed' }],
    blockers: ['failed required specialist: synthetic-required'],
    incomplete: ['failed required specialist: synthetic-required'],
    narrativeIncludes: [
      'Workflow state: failed.',
      'failed required specialist: synthetic-required',
    ],
  },
  'missing-required-tool': {
    coverage: [],
    blockers: ['missing required tool: synthetic-required-tool'],
    incomplete: ['missing required tool: synthetic-required-tool'],
    narrativeIncludes: [
      'Workflow state: incomplete.',
      'missing required tool: synthetic-required-tool',
    ],
  },
  'failed-required-tool': {
    coverage: [],
    blockers: ['failed required tool: synthetic-required-tool'],
    incomplete: ['failed required tool: synthetic-required-tool'],
    narrativeIncludes: ['Workflow state: failed.', 'failed required tool: synthetic-required-tool'],
  },
};

function syntheticFinding(kind: ReadinessCase['input']['finding'], id = findingId): Finding {
  return {
    id,
    fingerprint: id,
    agentId: 'synthetic-agent',
    title: 'Independently authored synthetic readiness signal',
    body: 'Offline policy fixture; no provider inference was performed.',
    severity: kind === 'advisory' ? 'low' : 'blocker',
    evidenceLevel: kind === 'model_inferred_blocker' ? 'model_inferred' : 'static_tool',
    confidence: 1,
    file: 'synthetic.ts',
    line: 1,
    status: 'open',
    headSha,
  };
}

// Mirror readiness-runtime.ts synthetic inputs without reading case.expected.
// deriveWorkflowState consumes voteSummary rather than consensusSignals directly,
// so inconclusive consensus is represented as a disagreeing arbiter vote.
function consensusToVotes(signals: ReadinessCase['input']['consensus']): ModelVote[] {
  return signals.map((outcome) => ({
    agentId: 'synthetic-arbiter',
    findingId,
    vote: outcome === 'accepted' ? 'agree' : 'disagree',
  }));
}

function buildCoreInputs(c: ReadinessCase) {
  const work = c.input.requiredWork;
  const findings = c.input.finding === 'none' ? [] : [syntheticFinding(c.input.finding)];
  const mandatoryTools = work.endsWith('_tool')
    ? [
        {
          tool: 'synthetic-required-tool',
          required: true,
          status: work === 'failed_tool' ? ('failed' as const) : ('missing' as const),
        },
      ]
    : [];
  const requiredSpecialists = work.endsWith('_specialist') ? ['synthetic-required'] : [];
  const specialists =
    work === 'failed_specialist'
      ? [{ agentId: 'synthetic-required', required: true, status: 'failed' as const }]
      : [];
  return {
    findings,
    mandatoryTools,
    votes: consensusToVotes(c.input.consensus),
    requiredSpecialists,
    specialists,
  };
}

describe('ShipReady summary fidelity over the readiness corpus (offline narrative and coverage evidence only)', () => {
  it('renders committed readiness cases faithfully against both literal expectations and the existing replay', async () => {
    const [{ corpus }, replay] = await Promise.all([
      loadReadinessCorpus(corpusPath),
      evaluateReadinessCorpus(corpusPath),
    ]);
    expect(replay.policyFloor.status).toBe('passed');
    expect(replay.modelQuality).toEqual({ status: 'not_measured', precision: null, recall: null });
    expect(new Set(corpus.cases.map((c) => c.class))).toEqual(
      new Set(['pass', 'advisory', 'block', 'inconclusive', 'fail_closed']),
    );

    const replayById = new Map(replay.cases.map((entry) => [entry.caseId, entry]));
    for (const c of corpus.cases) {
      const replayCase = replayById.get(c.id);
      const expectedSummary = expectedPresentationByCaseId[c.id];
      expect(replayCase).toBeDefined();
      expect(expectedSummary).toBeDefined();

      const inputs = buildCoreInputs(c);
      const decision = computeAgentDecision({
        findings: inputs.findings,
        mandatoryTools: inputs.mandatoryTools,
        votes: inputs.votes,
      });
      const workflow = deriveWorkflowState({
        decision,
        specialists: inputs.specialists,
        requiredSpecialists: inputs.requiredSpecialists,
      });
      const before = structuredClone({ decision, workflow });
      const summary = createShipReadySummary({ decision, workflow });

      expect(ShipReadySummarySchema.parse(summary)).toEqual(summary);
      expect({ decision, workflow }).toEqual(before);

      expect(summary.state).toBe(c.expected.workflowState);
      expect(summary.blocking).toBe(c.expected.blocking);
      expect(summary.requiresHuman).toBe(c.expected.requiresHuman);

      expect(summary.state).toBe(replayCase!.actual.workflowState);
      expect(summary.blocking).toBe(replayCase!.actual.blocking);
      expect(summary.requiresHuman).toBe(replayCase!.actual.requiresHuman);

      expect(summary.coverage).toEqual(expectedSummary!.coverage);
      expect(summary.blockers).toEqual(expectedSummary!.blockers);
      expect(summary.incomplete).toEqual(expectedSummary!.incomplete);
      for (const fragment of expectedSummary!.narrativeIncludes) {
        expect(summary.narrative).toContain(fragment);
      }
    }
  });

  it('keeps all failed and unresolved required work visible when precedence picks one narrative reason', () => {
    const decision = computeAgentDecision({
      findings: [syntheticFinding('blocker', 'blocking-finding')],
      mandatoryTools: [
        { tool: 'required-tool-failed', required: true, status: 'failed' },
        { tool: 'required-tool-missing', required: true, status: 'missing' },
      ],
    });
    const workflow = deriveWorkflowState({
      decision,
      requiredSpecialists: ['required-specialist-missing'],
      specialists: [
        { agentId: 'required-specialist-failed', required: true, status: 'failed' },
        { agentId: 'optional-specialist-skipped', required: false, status: 'skipped' },
      ],
    });
    const before = structuredClone({ decision, workflow });
    const summary = createShipReadySummary({ decision, workflow });

    expect(ShipReadySummarySchema.parse(summary)).toEqual(summary);
    expect({ decision, workflow }).toEqual(before);
    expect(summary.state).toBe('failed');
    expect(summary.blocking).toBe(true);
    expect(summary.requiresHuman).toBe(false);
    expect(summary.narrative).toContain('failed required specialist: required-specialist-failed');
    expect(summary.blockers).toEqual([
      'finding meets the blocking policy: blocking-finding',
      'failed required tool: required-tool-failed',
      'missing required tool: required-tool-missing',
      'failed required specialist: required-specialist-failed',
      'missing required specialist: required-specialist-missing',
    ]);
    expect(summary.incomplete).toEqual([
      'failed required tool: required-tool-failed',
      'missing required tool: required-tool-missing',
      'skipped optional specialist: optional-specialist-skipped',
      'failed required specialist: required-specialist-failed',
      'missing required specialist: required-specialist-missing',
    ]);
    expect(summary.coverage).toEqual([
      { specialist: 'optional-specialist-skipped', required: false, status: 'skipped' },
      { specialist: 'required-specialist-failed', required: true, status: 'failed' },
      { specialist: 'required-specialist-missing', required: true, status: 'missing' },
    ]);
  });

  it('respects the non-blocking rule for model-only evidence even with relaxed policy', () => {
    const finding = syntheticFinding('model_inferred_blocker', 'model-only-blocker');
    for (const policy of [undefined, { minimumEvidenceLevel: 'model_inferred' as const }]) {
      const decision = computeAgentDecision({
        findings: [finding],
        ...(policy ? { policy } : {}),
      });
      const workflow = deriveWorkflowState({ decision });
      const before = structuredClone({ decision, workflow });
      const summary = createShipReadySummary({ decision, workflow });

      expect(ShipReadySummarySchema.parse(summary)).toEqual(summary);
      expect({ decision, workflow }).toEqual(before);
      expect(decision.outcome).toBe('non_blocking');
      expect(decision.blocking).toBe(false);
      expect(decision.findingEvaluations).toEqual([
        {
          findingId: 'model-only-blocker',
          blocking: false,
          reason: 'evidence model_inferred is below static_tool',
        },
      ]);
      expect(summary.state).toBe('approved_with_notes');
      expect(summary.blocking).toBe(false);
      expect(summary.requiresHuman).toBe(false);
      expect(summary.blockers).toEqual([]);
      expect(summary.incomplete).toEqual([]);
      expect(summary.coverage).toEqual([]);
    }
  });

  it('sanitizes unsafe diagnostic text across rendered fields without mutating decisions', () => {
    const decision = computeAgentDecision({
      findings: [syntheticFinding('blocker', 'risk\n```ts <img src=x> @person')],
      mandatoryTools: [{ tool: 'tool <script>alert(1)</script> @person\n```', status: 'failed' }],
    });
    const workflow = deriveWorkflowState({
      decision,
      specialists: [{ agentId: 'spec <img src=x> @person\n```js', status: 'missing' }],
    });
    const before = structuredClone({ decision, workflow });
    const summary = createShipReadySummary({ decision, workflow });
    const serialized = JSON.stringify(summary);

    expect(ShipReadySummarySchema.parse(summary)).toEqual(summary);
    expect({ decision, workflow }).toEqual(before);
    expect(serialized).not.toContain('<script');
    expect(serialized).not.toContain('<img');
    expect(serialized).not.toContain('@person');
    expect(serialized).not.toContain('```');
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('finding meets the blocking policy:'),
        expect.stringContaining('failed required tool:'),
        expect.stringContaining('missing required specialist:'),
      ]),
    );
  });
});

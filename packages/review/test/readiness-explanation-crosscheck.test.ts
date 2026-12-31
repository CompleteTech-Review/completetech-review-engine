import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  computeAgentDecision,
  createShipReadySummary,
  deriveWorkflowState,
  type Finding,
  type ModelVote,
} from '@ctr/core';
import { explainShipReadyWithRequiredChecks } from '../src/shipready-check-explanation.js';
import type { BaseBranchRulesProjection, CheckInventory } from '../src/required-checks.js';
import type { ShipReadyCheckBinding } from '../src/shipready-check-snapshot.js';
import type { ShipReadyHeadRevalidationReaders } from '../src/shipready-head-revalidation.js';

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/readiness-policy-v1.json', import.meta.url),
);
const headSha = 'a'.repeat(40);
const changedHeadSha = 'b'.repeat(40);
const findingId = 'crosscheck-synthetic-finding';
const binding: ShipReadyCheckBinding = {
  installationId: 1,
  repositoryId: 2,
  baseBranch: 'main',
  headSha,
};

type Family = 'pass' | 'advisory' | 'block' | 'inconclusive' | 'fail_closed';
type CheckOutcome = 'ready' | 'failed' | 'pending' | 'unavailable';
interface FixtureCase {
  readonly id: string;
  readonly class: Family;
  readonly input: {
    readonly finding: 'none' | 'advisory' | 'blocker';
    readonly requiredWork: 'completed' | 'missing_specialist';
    readonly consensus: readonly ('accepted' | 'inconclusive')[];
  };
}
interface Fixture {
  readonly cases: readonly FixtureCase[];
}

const selectedCaseIds: Readonly<Record<Family, string>> = {
  pass: 'pass-default-comment',
  advisory: 'advisory-static',
  block: 'block-static-preview',
  inconclusive: 'consensus-inconclusive',
  fail_closed: 'missing-required-specialist',
};

const expectedPolicy: Readonly<
  Record<Family, { state: string; blocking: boolean; requiresHuman: boolean; coverage: unknown[] }>
> = {
  pass: { state: 'approved', blocking: false, requiresHuman: false, coverage: [] },
  advisory: { state: 'approved_with_notes', blocking: false, requiresHuman: false, coverage: [] },
  block: { state: 'changes_requested', blocking: true, requiresHuman: false, coverage: [] },
  inconclusive: { state: 'disputed', blocking: true, requiresHuman: true, coverage: [] },
  fail_closed: {
    state: 'incomplete',
    blocking: true,
    requiresHuman: true,
    coverage: [{ specialist: 'synthetic-required', required: true, status: 'missing' }],
  },
};

function syntheticFinding(kind: 'advisory' | 'blocker'): Finding {
  return {
    id: findingId,
    fingerprint: findingId,
    agentId: 'synthetic-agent',
    title: 'Synthetic readiness cross-check finding',
    body: 'Offline policy fixture input.',
    severity: kind === 'advisory' ? 'low' : 'blocker',
    evidenceLevel: 'static_tool',
    confidence: 1,
    file: 'synthetic.ts',
    line: 1,
    status: 'open',
    headSha,
  };
}

function summarize(c: FixtureCase) {
  const findings = c.input.finding === 'none' ? [] : [syntheticFinding(c.input.finding)];
  const votes: ModelVote[] = c.input.consensus.map((outcome) => ({
    agentId: 'synthetic-arbiter',
    findingId,
    vote: outcome === 'accepted' ? 'agree' : 'disagree',
  }));
  const decision = computeAgentDecision({ findings, votes });
  const workflow = deriveWorkflowState({
    decision,
    requiredSpecialists:
      c.input.requiredWork === 'missing_specialist' ? ['synthetic-required'] : [],
  });
  return createShipReadySummary({ decision, workflow });
}

function rules(): BaseBranchRulesProjection {
  return {
    repositoryId: binding.repositoryId,
    baseBranch: binding.baseBranch,
    requirements: [
      {
        context: 'verify',
        integrationId: 10,
        rulesetId: 3,
        rulesetSourceType: 'Repository',
        rulesetSource: 'synthetic/repo',
      },
    ],
  };
}

function inventory(outcome: Exclude<CheckOutcome, 'unavailable'>): CheckInventory {
  return {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    headSha,
    runs: [
      {
        id: 1,
        appId: 10,
        name: 'verify',
        headSha,
        status: outcome === 'pending' ? 'queued' : 'completed',
        conclusion: outcome === 'ready' ? 'success' : outcome === 'failed' ? 'failure' : null,
      },
    ],
  };
}

function readers(outcome: CheckOutcome): ShipReadyHeadRevalidationReaders {
  return {
    readBinding: vi.fn(async () => binding),
    readRules: vi.fn(async () => rules()),
    readChecks:
      outcome === 'unavailable'
        ? vi.fn(async () => {
            throw new Error('synthetic inventory unavailable');
          })
        : vi.fn(async () => inventory(outcome)),
  };
}

describe('ShipReady policy and required-check explanation cross-check (offline)', () => {
  it('crosses all five committed policy families with each required-check outcome', async () => {
    const fixture = JSON.parse(await readFile(corpusPath, 'utf8')) as Fixture;
    const selected = Object.entries(selectedCaseIds).map(([family, id]) => {
      const c = fixture.cases.find((item) => item.id === id);
      expect(c, `committed fixture case ${id}`).toBeDefined();
      expect(c?.class).toBe(family);
      return c!;
    });

    for (const c of selected) {
      const summary = summarize(c);
      const expected = expectedPolicy[c.class];
      expect(
        { state: summary.state, blocking: summary.blocking, requiresHuman: summary.requiresHuman },
        c.id,
      ).toEqual({
        state: expected.state,
        blocking: expected.blocking,
        requiresHuman: expected.requiresHuman,
      });
      expect(summary.coverage, c.id).toEqual(expected.coverage);

      for (const outcome of ['ready', 'failed', 'pending', 'unavailable'] as const) {
        const original = structuredClone(summary);
        const result = await explainShipReadyWithRequiredChecks(summary, binding, readers(outcome));
        expect(result.summary, `${c.id} / ${outcome} summary preserved`).toEqual(original);
        expect(result.summary.state).toBe(expected.state);
        expect(result.summary.blocking).toBe(expected.blocking);
        expect(result.summary.requiresHuman).toBe(expected.requiresHuman);
        expect(result.summary.coverage).toEqual(expected.coverage);

        const checks = result.requiredChecks;
        if (outcome === 'ready') {
          expect(checks.status).toBe('ready');
          expect(checks.checks.map((item) => item.status)).toEqual(['passed']);
          expect(checks.missingOrFailed).toEqual([]);
          expect(checks.pending).toEqual([]);
          expect(checks.uncertain).toEqual([]);
        } else if (outcome === 'failed') {
          expect(checks.status).toBe('blocked');
          expect(checks.checks.map((item) => item.status)).toEqual(['failed']);
          expect(checks.missingOrFailed).toHaveLength(1);
          expect(checks.pending).toEqual([]);
          expect(checks.uncertain).toEqual([]);
        } else if (outcome === 'pending') {
          expect(checks.status).toBe('pending');
          expect(checks.checks.map((item) => item.status)).toEqual(['pending']);
          expect(checks.missingOrFailed).toEqual([]);
          expect(checks.pending).toHaveLength(1);
          expect(checks.uncertain).toEqual([]);
        } else {
          expect(checks.status).toBe('unknown');
          expect(checks.checks).toEqual([]);
          expect(checks.missingOrFailed).toEqual([]);
          expect(checks.pending).toEqual([]);
          expect(checks.uncertain).toHaveLength(1);
        }
      }
    }
  });

  it('keeps a blocking policy decision when the head changes during check collection', async () => {
    const fixture = JSON.parse(await readFile(corpusPath, 'utf8')) as Fixture;
    const c = fixture.cases.find((item) => item.id === selectedCaseIds.block)!;
    const summary = summarize(c);
    let observations = 0;
    const inventoryReady = inventory('ready');
    const blockingReaders: ShipReadyHeadRevalidationReaders = {
      readBinding: vi.fn(async () =>
        ++observations === 1 ? binding : { ...binding, headSha: changedHeadSha },
      ),
      readRules: vi.fn(async () => rules()),
      readChecks: vi.fn(async () => inventoryReady),
    };

    const result = await explainShipReadyWithRequiredChecks(summary, binding, blockingReaders);
    expect(result.summary.state).toBe('changes_requested');
    expect(result.summary.blocking).toBe(true);
    expect(result.summary.requiresHuman).toBe(false);
    expect(result.requiredChecks.status).toBe('unknown');
    expect(result.requiredChecks.checks).toEqual([]);
    expect(result.requiredChecks.missingOrFailed).toEqual([]);
    expect(result.requiredChecks.pending).toEqual([]);
    expect(result.requiredChecks.uncertain).toHaveLength(1);
  });
});

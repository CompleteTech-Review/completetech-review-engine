import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  runAdversarialWorkflowSmoke,
  type SmokeHandlers,
} from '../src/adversarial-workflow-smoke.js';

const bytes = readFileSync(
  new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
);
const document: unknown = JSON.parse(bytes.toString());
const digest = '98910e38354042ff93dab00ca06aad02e99a58cba944490a97ae505850a7d4c7';
const headSha = 'a'.repeat(40);
const finding = {
  id: 'rounding',
  headSha,
  agentId: 'primary-agent',
  severity: 'blocker',
  evidenceLevel: 'test_reproduced',
  status: 'open',
} as const;
const primary = { agentId: 'primary-agent', vendor: 'primary-vendor', finding };
const challenger = {
  agentId: 'challenger-agent',
  findingId: finding.id,
  vote: 'disagree',
} as const;
const verifier = {
  findingId: finding.id,
  headSha,
  agentId: 'verifier-agent',
  vendor: 'verifier-vendor',
  tier: 'verifier',
  verdict: 'confirmed',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'fixture:rounding',
} as const;
const pin = { key: 'fixture-adversarial', version: 1, contentDigest: digest };
const fixture = { headSha, change: 'synthetic rounding change' };
const trace = ['start', 'primary', 'challenger', 'arbiter', 'end'];

function handlers(): SmokeHandlers {
  return {
    primary: vi.fn(async () => primary),
    challenger: vi.fn(async () => challenger),
    arbiter: vi.fn(async () => verifier),
  };
}

describe('adversarial workflow smoke', () => {
  it('runs the changed fixture in graph order and passes separate assessments to the arbiter', async () => {
    const h = handlers();
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(result.trace.every((entry) => entry.status === 'succeeded')).toBe(true);
    expect(h.challenger).toHaveBeenCalledExactlyOnceWith(fixture);
    expect(h.arbiter).toHaveBeenCalledWith(fixture, primary, challenger);
    expect(result).toMatchObject({
      status: 'complete',
      primary,
      challenger,
      outcome: { outcome: 'veto', dissentingAgentIds: ['challenger-agent'] },
    });
    expect(result).not.toHaveProperty('publication');
  });
  it('runs a clean fixture with two attributable assessments and no finding', async () => {
    const h: SmokeHandlers = {
      primary: vi.fn(async () => ({
        agentId: 'primary-agent',
        vendor: 'primary-vendor',
        finding: null,
      })),
      challenger: vi.fn(async () => ({
        agentId: 'challenger-agent',
        findingId: null,
        vote: 'agree' as const,
      })),
      arbiter: vi.fn(async () => undefined),
    };
    const clean = { headSha, change: 'synthetic clean change' };
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture: clean }, h);
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(result).toMatchObject({
      status: 'complete',
      outcome: { outcome: 'no_finding' },
      primary: { agentId: 'primary-agent', finding: null },
      challenger: { agentId: 'challenger-agent', vote: 'agree' as const },
    });
    expect(h.challenger).toHaveBeenCalledExactlyOnceWith(clean);
    expect(h.arbiter).toHaveBeenCalledExactlyOnceWith(clean, result.primary, result.challenger);
  });
  it('stops when the challenger is missing and never calls the arbiter', async () => {
    const h = handlers();
    h.challenger = vi.fn(async () => undefined);
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
    expect(result).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      trace: [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'primary', status: 'succeeded' },
        { nodeId: 'challenger', status: 'failed' },
      ],
      graph: { prevented: ['arbiter', 'end'] },
    });
    expect(h.arbiter).not.toHaveBeenCalled();
  });
  it('retains a disputed finding for human review when verifier evidence is missing', async () => {
    const h = handlers();
    h.arbiter = vi.fn(async () => undefined);
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(result).toMatchObject({
      status: 'complete',
      outcome: { outcome: 'human_review', reason: 'verifier_evidence_missing' },
    });
  });
  it('refuses mismatched pins or graphs before invoking handlers', async () => {
    const h = handlers();
    await expect(
      runAdversarialWorkflowSmoke(
        { document, pin: { ...pin, contentDigest: 'b'.repeat(64) }, fixture },
        h,
      ),
    ).rejects.toThrow();
    const bad = structuredClone(document) as { nodes: Array<{ id: string; dependsOn: string[] }> };
    bad.nodes.find((n) => n.id === 'arbiter')!.dependsOn = ['primary', 'challenger'];
    const badDigest = createHash('sha256').update(JSON.stringify(bad)).digest('hex');
    await expect(
      runAdversarialWorkflowSmoke(
        { document: bad, pin: { ...pin, contentDigest: badDigest }, fixture },
        h,
      ),
    ).rejects.toThrow('Unsupported adversarial smoke graph');
    expect(h.primary).not.toHaveBeenCalled();
    expect(h.challenger).not.toHaveBeenCalled();
    expect(h.arbiter).not.toHaveBeenCalled();
  });
  it('stops on handler failure and rejects an unattributable or inconsistent challenger', async () => {
    for (const value of [
      undefined,
      { ...challenger, agentId: 'primary-agent' },
      { ...challenger, findingId: 'other' },
    ]) {
      const h = handlers();
      h.challenger = vi.fn(async () => value);
      const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
      expect(result).toMatchObject({ status: 'incomplete', failedNode: 'challenger', primary });
      expect(result).not.toHaveProperty('challenger');
      expect(h.arbiter).not.toHaveBeenCalled();
    }
    const h = handlers();
    h.arbiter = vi.fn(async () => {
      throw new Error('fixture failure');
    });
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
    expect(result).toMatchObject({
      status: 'incomplete',
      failedNode: 'arbiter',
      primary,
      challenger,
      graph: { prevented: ['end'] },
    });
  });
  it('omits a dissenting challenger when there is no finding', async () => {
    const h = handlers();
    const cleanPrimary = { ...primary, finding: null };
    h.primary = async () => cleanPrimary;
    h.challenger = async () => ({ ...challenger, findingId: null });
    const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
    expect(result).toMatchObject({
      status: 'incomplete',
      failedNode: 'challenger',
      primary: cleanPrimary,
    });
    expect(result).not.toHaveProperty('challenger');
    expect(h.arbiter).not.toHaveBeenCalled();
  });
  it('keeps concurrent runs independent and records agreement without authorizing publication', async () => {
    const h = handlers();
    h.challenger = vi.fn(async () => ({ ...challenger, vote: 'agree' as const }));
    const [agreed, disputed] = await Promise.all([
      runAdversarialWorkflowSmoke({ document, pin, fixture }, h),
      runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers()),
    ]);
    expect(agreed.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(agreed).toMatchObject({
      status: 'complete',
      outcome: { outcome: 'not_disputed', reason: 'no_dissent' },
    });
    expect(disputed).toMatchObject({ status: 'complete', outcome: { outcome: 'veto' } });
    expect(agreed).not.toHaveProperty('publication');
  });
  it('prevents later nodes when the primary is missing or bound to another head or agent', async () => {
    for (const value of [
      undefined,
      { ...primary, agentId: 'other' },
      { ...primary, finding: { ...finding, headSha: 'b'.repeat(40) } },
    ]) {
      const h = handlers();
      h.primary = vi.fn(async () => value);
      const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, h);
      expect(result).toMatchObject({
        status: 'incomplete',
        failedNode: 'primary',
        graph: { prevented: ['arbiter', 'challenger', 'end'] },
      });
      expect(result).not.toHaveProperty('primary');
      expect(result).not.toHaveProperty('challenger');
      expect(h.challenger).not.toHaveBeenCalled();
      expect(h.arbiter).not.toHaveBeenCalled();
    }
  });
});

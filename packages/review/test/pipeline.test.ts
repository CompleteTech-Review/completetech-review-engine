import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  MOCK_AGENT,
  MAX_REVIEW_BODY_LENGTH,
  MockModelGateway,
  ReviewBodyTooLargeError,
  assertReviewBodyWithinLimit,
  buildRunId,
  composeConsolidatedReview as composeWithContext,
  renderDryRunPayload as renderWithContext,
  runMockReview,
  storeDryRunPayload,
  type MockGatewayResponse,
  type ReviewInput,
} from '../src/index.js';
import { MAX_PUBLISHED_TEXT_LIMIT, POLICY_SETTING_REFERENCE, deriveWorkflowState } from '@ctr/core';
import { reportCliError, runCli } from '../src/cli.js';

import { syntheticDiffContext } from './support/synthetic-diff-context.js';

// Renderer cases explicitly supply synthetic diff evidence for their inline assertions.
const renderDryRunPayload = (result: Parameters<typeof renderWithContext>[0]) =>
  renderWithContext(result, syntheticDiffContext(result));
const composeConsolidatedReview = (result: Parameters<typeof composeWithContext>[0]) =>
  composeWithContext(result, syntheticDiffContext(result));

const headSha = 'a'.repeat(40);

function input(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    tenantId: 'tenant-1',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 7,
    headSha,
    files: [
      { path: 'src/eval.ts', content: 'export const run = (value: string) => eval(value);\n' },
      { path: 'src/index.ts', content: 'export const answer = 42;\n' },
    ],
    ...overrides,
  };
}

class StaticToolGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    const finding = {
      id: 'static-low',
      fingerprint: 'static-low',
      agentId: MOCK_AGENT.key,
      title: 'Low severity finding',
      body: 'A low severity finding.',
      severity: 'low' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.5,
      file: 'src/low.ts',
      line: 1,
      status: 'open' as const,
      headSha,
    };
    return { findings: [finding], usage: { inputTokens: 1, outputTokens: 1 } };
  }
}

class TwoStaticToolGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    const make = (id: string, title: string) => ({
      id,
      fingerprint: id,
      agentId: MOCK_AGENT.key,
      title,
      body: `${title} body.`,
      severity: 'low' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.5,
      file: 'src/low.ts',
      line: 1,
      status: 'open' as const,
      headSha,
    });
    return {
      findings: [make('static-a', 'Static A'), make('static-b', 'Static B')],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

class CodepointOrderGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    const make = (id: string, file: string, title: string) => ({
      id,
      fingerprint: id,
      agentId: MOCK_AGENT.key,
      title,
      body: `${title} body.`,
      severity: 'blocker' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.9,
      file,
      line: 1,
      status: 'open' as const,
      headSha,
    });
    return {
      findings: [make('a', 'src/a.ts', 'Lowercase a'), make('B', 'src/B.ts', 'Uppercase B')],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

class DivergentDuplicateGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    const make = (severity: 'low' | 'blocker', file: string, title: string) => ({
      id: 'duplicate-id',
      fingerprint: 'duplicate-id',
      agentId: MOCK_AGENT.key,
      title,
      body: `${title} body.`,
      severity,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.9,
      file,
      line: 1,
      status: 'open' as const,
      headSha,
    });
    return {
      findings: [
        make('low', 'src/low.ts', 'Ineligible duplicate'),
        make('blocker', 'src/eval.ts', 'Eligible duplicate'),
      ],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

class MaliciousGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: [
        {
          id: 'malicious',
          fingerprint: 'malicious',
          agentId: MOCK_AGENT.key,
          title: '<img src=x onerror=alert(1)> @octocat 1https://evil.example/title\nsecond line',
          body: `[click](https://evil.example) _www.evil.example/body ghp_${'a'.repeat(36)} password=hunter2 | pipe`,
          severity: 'blocker' as const,
          evidenceLevel: 'static_tool' as const,
          confidence: 0.99,
          file: 'src/<script>.ts',
          line: 1,
          status: 'open' as const,
          headSha,
        },
      ],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

class LargeGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: Array.from({ length: 400 }, (_, index) => ({
        id: `large-${index}`,
        fingerprint: `large-${index}`,
        agentId: MOCK_AGENT.key,
        title: 'x'.repeat(200),
        body: 'A large finding.',
        severity: 'low' as const,
        evidenceLevel: 'static_tool' as const,
        confidence: 0.5,
        file: 'src/large.ts',
        line: index + 1,
        status: 'open' as const,
        headSha,
      })),
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

describe('mock review pipeline', () => {
  // Two sequential workers each retain their five-second production deadline.
  it('produces deterministic findings and a stable run id', async () => {
    const first = await runMockReview(input());
    const second = await runMockReview(input());

    expect(first.runId).toBe(second.runId);
    expect(first.findings).toEqual(second.findings);
    expect(first.decision).toEqual(second.decision);
    expect(first.runId).toHaveLength(32);
  }, 15_000);

  it('records execution status separately from the blocking decision', async () => {
    const result = await runMockReview(input());

    expect(result.execution.status).toBe('completed');
    expect(result.execution.agent).toEqual({ key: 'mock-reviewer', version: '1.0.0' });
    expect(result.decision.blocking).toBe(true);
    expect(result.decision.reasons.length).toBeGreaterThan(0);
    expect(result.findings.some((finding) => finding.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('records documented platform defaults when the review includes a policy file change', async () => {
    const result = await runMockReview(
      input({
        files: [
          {
            path: '.github/multi-agent-review.yml',
            content: 'schemaVersion: 1\nthresholds:\n  maxInlineComments: 3\n',
          },
        ],
      }),
    );

    expect(result.policy).toEqual({
      values: Object.fromEntries(
        POLICY_SETTING_REFERENCE.map(({ key, defaultValue }) => [key, defaultValue]),
      ),
      provenance: Object.fromEntries(POLICY_SETTING_REFERENCE.map(({ key }) => [key, 'platform'])),
      layers: [{ scope: 'platform', version: 'builtin-1' }],
    });
  });

  it('never blocks on a model-inferred finding under the default policy', async () => {
    const result = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.decision.blocking).toBe(false);
    expect(result.decision.evaluations[0]?.reason).toContain('evidence');
  });

  it('blocks when a required mandatory tool failed', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
      }),
    );

    expect(result.decision.outcome).toBe('blocking');
    expect(result.decision.blocking).toBe(true);
    expect(result.decision.mandatoryTools[0]).toMatchObject({
      tool: 'typecheck',
      blocking: true,
    });
  });

  it('marks a missing required tool incomplete while still blocking', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        mandatoryTools: [{ tool: 'tests', status: 'missing' }],
      }),
    );

    expect(result.decision.outcome).toBe('incomplete');
    expect(result.decision.blocking).toBe(true);
  });

  it('records model votes without letting them decide', async () => {
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const baseline = await runMockReview(input({ files }));
    const findingId = baseline.findings[0]?.id ?? '';
    expect(findingId).not.toBe('');
    const agree = await runMockReview(
      input({ files, votes: [{ agentId: 'verifier', findingId, vote: 'agree' }] }),
    );
    const disagree = await runMockReview(
      input({ files, votes: [{ agentId: 'verifier', findingId, vote: 'disagree' }] }),
    );

    expect(agree.decision.outcome).toBe('non_blocking');
    expect(disagree.decision.outcome).toBe('non_blocking');
    expect(agree.decision.voteSummary).toEqual({ agree: 1, disagree: 0, abstain: 0, total: 1 });
    expect(disagree.decision.voteSummary).toEqual({ agree: 0, disagree: 1, abstain: 0, total: 1 });
  }, 20_000);

  it('does not let disagree votes clear a blocking finding', async () => {
    const baseline = await runMockReview(input());
    const blockingFinding = baseline.findings.find(
      (finding) => finding.evidenceLevel === 'static_tool',
    );
    expect(blockingFinding).toBeDefined();
    const voted = await runMockReview(
      input({
        votes: [{ agentId: 'verifier', findingId: blockingFinding?.id ?? '', vote: 'disagree' }],
      }),
    );

    expect(baseline.decision.outcome).toBe('blocking');
    expect(voted.decision.outcome).toBe('blocking');
    expect(voted.decision.voteSummary).toEqual({ agree: 0, disagree: 1, abstain: 0, total: 1 });
    expect(voted.decision.voteSummaries).toEqual([
      { findingId: blockingFinding?.id ?? '', agree: 0, disagree: 1, abstain: 0, total: 1 },
    ]);
    expect(voted.workflowState.state).toBe('changes_requested');
    expect(voted.workflowState.blocking).toBe(true);
    expect(
      voted.lifecycles.find((lifecycle) => lifecycle.findingId === blockingFinding?.id)?.state,
    ).toBe('disputed');
    expect(renderDryRunPayload(voted).lifecycleEvents).toEqual([]);
  }, 15_000);

  it('rejects a null mandatory-tools payload', async () => {
    await expect(runMockReview(input({ mandatoryTools: null as never }))).rejects.toThrow();
  });

  it('rejects an unknown review input key', async () => {
    await expect(runMockReview({ ...input(), mandatoryTool: [] } as never)).rejects.toThrow();
  });

  it('reports changes_requested when a blocking finding exists', async () => {
    const result = await runMockReview(input());
    expect(result.workflowState.state).toBe('changes_requested');
    expect(result.workflowState.blocking).toBe(true);
  });

  it('reports approved_with_notes for a model-inferred-only run', async () => {
    const result = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
    );
    expect(result.workflowState.state).toBe('approved_with_notes');
    expect(result.workflowState.blocking).toBe(false);
  });

  it('reports approved for a clean review with no findings', async () => {
    const result = await runMockReview(
      input({ files: [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }] }),
    );
    expect(result.findings).toHaveLength(0);
    expect(result.workflowState.state).toBe('approved');
    expect(result.workflowState.blocking).toBe(false);
  });

  it('reports disputed when model votes disagree', async () => {
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const baseline = await runMockReview(input({ files }));
    const findingId = baseline.findings[0]?.id ?? '';
    const result = await runMockReview(
      input({ files, votes: [{ agentId: 'verifier', findingId, vote: 'disagree' }] }),
    );
    expect(result.workflowState.state).toBe('disputed');
    expect(result.workflowState.requiresHuman).toBe(true);
  }, 15_000);

  it('reports incomplete when a required specialist is missing', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        specialists: [{ agentId: 'security', status: 'missing' }],
      }),
    );
    expect(result.workflowState.state).toBe('incomplete');
    expect(result.workflowState.blocking).toBe(true);
  });

  it('reports incomplete when a policy-mandatory specialist is absent', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        policyLayers: [
          {
            scope: 'repository',
            version: 'repo-mandatory-1',
            values: { mandatoryAgents: ['security'] },
          },
        ],
      }),
    );
    expect(result.workflowState.state).toBe('incomplete');
    expect(result.workflowState.blocking).toBe(true);
    expect(result.workflowState.specialistResults[0]).toMatchObject({
      agentId: 'security',
      required: true,
      status: 'missing',
    });
  });

  it('reports failed when a required specialist failed', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        specialists: [{ agentId: 'security', status: 'failed' }],
      }),
    );
    expect(result.workflowState.state).toBe('failed');
    expect(result.workflowState.blocking).toBe(true);
  });

  it('reports human_review when requested', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        humanReviewRequested: true,
      }),
    );
    expect(result.workflowState.state).toBe('human_review');
    expect(result.workflowState.requiresHuman).toBe(true);
  });

  it('rejects a malformed head SHA', async () => {
    await expect(runMockReview(input({ headSha: 'main' }))).rejects.toThrow('headSha');
  });

  it('freezes the agent manifest used by the run', () => {
    expect(Object.isFrozen(MOCK_AGENT)).toBe(true);
    expect(MOCK_AGENT.version).toBe('1.0.0');
  });

  it('resolves and records the policy layers on the run', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [
          { scope: 'request', version: 'req-1', values: { maxInlineComments: 3 } },
          { scope: 'platform', version: 'floor-1', values: { minimumSeverity: 'high' } },
          { scope: 'repository', version: 'repo-4', values: { requireVerifier: true } },
        ],
      }),
    );

    expect(result.policy.layers.map((layer) => layer.scope)).toEqual([
      'platform',
      'repository',
      'request',
    ]);
    expect(result.policy.values).toMatchObject({
      minimumSeverity: 'high',
      requireVerifier: true,
      maxInlineComments: 3,
    });
    expect(result.policy.provenance.maxInlineComments).toBe('request');
  });

  it('records evidence-backed and advisory lifecycles', async () => {
    const result = await runMockReview(input());
    const evidence = result.findings.find((finding) => finding.evidenceLevel === 'static_tool');
    const advisory = result.findings.find((finding) => finding.evidenceLevel === 'model_inferred');
    expect(evidence).toBeDefined();
    expect(advisory).toBeDefined();

    const evidenceLifecycle = result.lifecycles.find(
      (lifecycle) => lifecycle.findingId === evidence?.id,
    );
    const advisoryLifecycle = result.lifecycles.find(
      (lifecycle) => lifecycle.findingId === advisory?.id,
    );

    expect(evidenceLifecycle?.state).toBe('confirmed');
    expect(evidenceLifecycle?.events.map((event) => event.eventType)).toEqual([
      'detected',
      'verification_started',
      'confirmed',
    ]);
    expect(advisoryLifecycle?.state).toBe('verification');
  });

  it('moves a confirmed lifecycle to disputed on dissenting votes', async () => {
    const result = await runMockReview(
      input({
        votes: [{ agentId: 'verifier', findingId: 'static-low', vote: 'disagree' }],
      }),
      new StaticToolGateway(),
    );

    expect(result.fingerprintIdentity).toBeNull();
    expect(renderDryRunPayload(result).fingerprintIdentity).toBeNull();
    expect(result.workflowState.state).toBe('disputed');
    expect(result.lifecycles[0]?.state).toBe('disputed');
    expect(renderDryRunPayload(result).lifecycleEvents).toEqual([]);
  });

  it('applies feedback signals to the finding lifecycle', async () => {
    const resolved = await runMockReview(
      input({
        feedbackSignals: [
          { findingId: 'static-low', signal: 'resolve', actorType: 'user', actorId: 'developer' },
        ],
      }),
      new StaticToolGateway(),
    );
    expect(resolved.lifecycles[0]?.state).toBe('resolved');
    expect(renderDryRunPayload(resolved).lifecycleEvents).toEqual([]);

    const dismissed = await runMockReview(
      input({
        feedbackSignals: [
          { findingId: 'static-low', signal: 'dismiss', actorType: 'user', actorId: 'developer' },
        ],
      }),
      new StaticToolGateway(),
    );
    expect(dismissed.lifecycles[0]?.state).toBe('rejected');
  });

  it('applies consensus accepted and rejected outcomes per finding', async () => {
    const accepted = await runMockReview(
      input({
        votes: [{ agentId: 'verifier', findingId: 'static-low', vote: 'disagree' }],
        consensusSignals: [
          { findingId: 'static-low', outcome: 'accepted', actorType: 'agent', actorId: 'arbiter' },
        ],
      }),
      new StaticToolGateway(),
    );
    expect(accepted.lifecycles[0]?.state).toBe('confirmed');
    // An accepted consensus can confirm the finding for publication while the run
    // remains disputed; lifecycleEvents, not summary.workflowState, is the publication plan.
    expect(accepted.workflowState.state).toBe('disputed');
    const acceptedPayload = renderDryRunPayload(accepted);
    expect(acceptedPayload.summary.workflowState).toBe('disputed');
    expect(acceptedPayload.lifecycleEvents).toHaveLength(1);

    const rejectedConsensus = await runMockReview(
      input({
        consensusSignals: [
          { findingId: 'static-low', outcome: 'rejected', actorType: 'agent', actorId: 'arbiter' },
        ],
      }),
      new StaticToolGateway(),
    );
    expect(rejectedConsensus.lifecycles[0]?.state).toBe('rejected');
    expect(renderDryRunPayload(rejectedConsensus).lifecycleEvents).toEqual([]);
  });

  it('applies dissenting votes only to the affected finding', async () => {
    const result = await runMockReview(
      input({
        votes: [{ agentId: 'verifier', findingId: 'static-a', vote: 'disagree' }],
      }),
      new TwoStaticToolGateway(),
    );

    expect(result.workflowState.state).toBe('disputed');
    expect(result.lifecycles).toHaveLength(2);
    expect(result.lifecycles.find((lifecycle) => lifecycle.findingId === 'static-a')?.state).toBe(
      'disputed',
    );
    expect(result.lifecycles.find((lifecycle) => lifecycle.findingId === 'static-b')?.state).toBe(
      'confirmed',
    );

    const payload = renderDryRunPayload(result);
    expect(payload.lifecycleEvents).toHaveLength(1);
    expect(payload.lifecycleEvents[0]?.findingId).toBe('static-b');
  });

  it('reopens a resolved finding into a new lifecycle epoch', async () => {
    const reopened = await runMockReview(
      input({
        feedbackSignals: [
          {
            findingId: 'static-low',
            signal: 'resolve',
            actorType: 'user',
            actorId: 'developer',
          },
          {
            findingId: 'static-low',
            signal: 'reopen',
            actorType: 'user',
            actorId: 'developer',
            reason: 'Still reproducible.',
          },
        ],
      }),
      new StaticToolGateway(),
    );

    const lifecycle = reopened.lifecycles[0];
    expect(lifecycle?.state).toBe('detected');
    expect(lifecycle?.epoch).toBe(2);
    expect(lifecycle?.events.at(-1)).toMatchObject({
      eventType: 'detected',
      fromState: null,
      toState: 'detected',
      epoch: 2,
      reason: 'Still reproducible.',
    });
    expect(lifecycle?.events.at(-2)).toMatchObject({
      eventType: 'resolved',
      epoch: 1,
    });
  });

  it('rejects reopening a finding that is not resolved or rejected', async () => {
    await expect(
      runMockReview(
        input({
          feedbackSignals: [
            {
              findingId: 'static-low',
              signal: 'reopen',
              actorType: 'user',
              actorId: 'developer',
            },
          ],
        }),
        new StaticToolGateway(),
      ),
    ).rejects.toThrow('cannot transition finding lifecycle from confirmed to detected');
  });

  it('rejects feedback for an unknown finding', async () => {
    await expect(
      runMockReview(
        input({
          feedbackSignals: [
            { findingId: 'missing', signal: 'resolve', actorType: 'user', actorId: 'developer' },
          ],
        }),
        new StaticToolGateway(),
      ),
    ).rejects.toThrow('unknown finding');
  });
});

describe('publisher dry run', () => {
  it('keeps normalized fictional finding text inside one summary table row', async () => {
    const base = await runMockReview(input(), new MaliciousGateway());
    const result = {
      ...base,
      policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments: 0 } },
      findings: base.findings.slice(0, 1).map((finding) => ({
        ...finding,
        file: 'src/fictional.ts',
        title: 'First line\r\nSecond\tpart\u0001 | Last',
      })),
    };
    const payload = renderDryRunPayload(result);
    const rows = payload.review.body.split('\n').filter((line) => line.includes('First line'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toBe(
      '| blocker | static_tool | src/fictional.ts:1 | First line Second\tpart  \\| Last |',
    );
    expect(rows[0]).not.toContain('\r');
    expect(rows[0]).not.toContain('\u0001');
    expect(payload.check.output.text).toBe(payload.review.body);
  });

  it('sanitizes finding-derived text before publication', async () => {
    const result = await runMockReview(
      input({
        repository: 'evil/<img>@octocat',
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        policyLayers: [{ scope: 'request', version: '1https://evil.example/version', values: {} }],
      }),
      new MaliciousGateway(),
    );
    const payload = renderDryRunPayload(result);
    const publishedText = [
      payload.review.body,
      ...payload.review.comments.map((comment) => comment.body),
    ].join('\n');

    expect(publishedText).not.toContain('<img');
    expect(publishedText).not.toContain('<script>');
    expect(publishedText).not.toContain('https://evil.example');
    expect(publishedText).not.toContain('www.evil.example');
    expect(payload.check.output.text).toBe(payload.review.body);
    expect(payload.review.body).toMatch(/^\| blocker \| static_tool \| [^\n]*second line \|$/m);
    expect(publishedText).not.toContain('ghp_');
    expect(publishedText).not.toContain('hunter2');
    expect(publishedText).not.toContain('@octocat');
    expect(publishedText).not.toContain('&lt;img');
    expect(publishedText).toContain('REDACTED');
    expect(publishedText).toContain('\\| pipe');
    expect(payload.review.comments[0]?.path).toBe('src/<script>.ts');
    expect(payload.review.body).toContain('src/\\[html removed\\].ts');
    expect(payload.review.body).not.toContain('`src/');
  });

  it('protects composed text after decoding and preserves agent display', async () => {
    const base = await runMockReview(
      input({ policyLayers: [{ scope: 'request', version: 'evil.example', values: {} }] }),
      new MaliciousGateway(),
    );
    const result = {
      ...base,
      execution: { ...base.execution, agent: { ...base.execution.agent, key: 'agent_name' } },
      findings: base.findings.map((finding) => ({
        ...finding,
        title: 'c742728 www.(evil.example',
        body: 'pass&#x200b;word=hunter2 x@_evil.example `for (i=0;i<n;i++)`',
      })),
    };
    const payload = renderDryRunPayload(result);
    const text = [
      payload.review.body,
      ...payload.review.comments.map((comment) => comment.body),
    ].join('\n');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('www.(evil.example');
    expect(text).not.toContain('x@_evil.example');
    expect(text).not.toContain('c742728');
    expect(text).toContain('request@\u200Bevil.example');
    expect(text).toContain('i&lt;n');
    expect(payload.review.body).toContain('agent agent\\_name');
    expect(payload.review.body).not.toContain('agent `agent');
    expect(payload.check.output.text).toBe(payload.review.body);
  });

  it('marks deep omission and neutralizes math and links on composed surfaces', async () => {
    for (const maxInlineComments of [0, 1]) {
      const base = await runMockReview(
        input({
          policyLayers: [{ scope: 'request', version: 'x@_a.b', values: { maxInlineComments } }],
        }),
        new MaliciousGateway(),
      );
      const result = {
        ...base,
        findings: base.findings.map((finding) => ({
          ...finding,
          title: '> '.repeat(40) + 'Important',
          body: 'See[guide](confidentialroute) x@_a.1b $$\\href{//evil.example}{x}$$',
        })),
      };
      const payload = renderDryRunPayload(result);
      const text = [
        payload.review.body,
        ...payload.review.comments.map((comment) => comment.body),
      ].join('\n');
      expect(payload.review.body).toContain('content omitted');
      expect(text).toContain('link removed');
      expect(text).not.toContain('_a.b');
      expect(text).not.toContain('_a.1b');
      expect(text).not.toContain('$');
      expect(payload.check.output.text).toBe(payload.review.body);
      if (maxInlineComments > 0) {
        expect(text).not.toContain('confidentialroute');
        expect(text).toContain('＄＄');
        expect(text).not.toContain('evil.example');
      }
    }
  });

  it('removes multiline HTML and neutralizes punctuation-led email in composed text', async () => {
    for (const maxInlineComments of [0, 1]) {
      const base = await runMockReview(
        input({
          policyLayers: [{ scope: 'request', version: 'x@.b', values: { maxInlineComments } }],
        }),
        new MaliciousGateway(),
      );
      const result = {
        ...base,
        findings: base.findings.map((finding) => ({
          ...finding,
          title: '<iframe\nsrc="//evil.example/path">\nExplanation x@-1.b\n</iframe>',
          body: '<div\nclass="safe">\nBody explanation x@-.b\n</div>',
          file: 'src/inline-sanitizer.ts',
        })),
      };
      const payload = renderDryRunPayload(result);
      const text = [
        payload.review.body,
        ...payload.review.comments.map((comment) => comment.body),
      ].join('\n');
      expect(text).not.toContain('evil.example');
      expect(text).not.toMatch(/@[-.]/);
      expect(text).toContain('html removed');
      expect(text).toContain('Explanation');
      expect(payload.check.output.text).toBe(payload.review.body);
      if (maxInlineComments) {
        expect(payload.review.comments[0]?.path).toBe('src/inline-sanitizer.ts');
        expect(text).toContain('Body explanation');
      }
    }
  });

  it('removes special and unfinished HTML from composed findings', async () => {
    for (const maxInlineComments of [0, 1]) {
      const base = await runMockReview(
        input({
          policyLayers: [{ scope: 'request', version: 'v1', values: { maxInlineComments } }],
        }),
        new MaliciousGateway(),
      );
      for (const markup of [
        '<div title="a > b" src="//evil.example">\nEvidence\n</div>',
        '<div data-x=it\'s>\nEvidence\n<img src="//evil.example">\n</div>',
        '<div title=\'unfinished>\nEvidence\n<iframe src="//evil.example"></iframe>\n</div>',
        '<!-- comment -->\nEvidence\n</div>',
        '<!-->important evidence',
        '<!--->important evidence',
        '<?pi href="//evil.example"?>\nEvidence',
        '<!DOCTYPE html SYSTEM "//evil.example">\nEvidence',
        '<![CDATA[//evil.example]]>\nEvidence',
        '<div>\n<img\nsrc="//evil.example',
      ]) {
        const payload = renderDryRunPayload({
          ...base,
          findings: base.findings.map((finding) => ({ ...finding, title: markup, body: markup })),
        });
        const text = [payload.review.body, ...payload.review.comments.map((c) => c.body)].join(
          '\n',
        );
        expect(text).not.toContain('evil.example');
        expect(text).toContain('html removed');
        if (markup.includes('Evidence')) expect(text).toContain('Evidence');
        if (markup.includes('important evidence')) expect(text).toContain('important evidence');
        expect(payload.check.output.text).toBe(payload.review.body);
      }
    }
  });

  it('removes unfinished constructs from inline and file display while keeping routing exact', async () => {
    const forms = [
      'Path <img\nsrc="//evil.example/image"',
      'Path <iframe src="//evil.example/frame"',
      'Path <?pi href="//evil.example/pi"',
      'Path <![CDATA[//evil.example/data',
      'The file starts with <?php. Final evidence follows.',
      "<div>\n<img alt='>' src=\"//evil.example/open\" title='unfinished\n</div>",
      'Path <IMG\nSRC="//evil.example/upper"',
      'Path <IfRaMe title="*description*"\nSrC="//evil.example/mixed"',
      'Path <img alt="**description**"\nsrc="//evil.example/strong"',
      'Path <video src="//evil.example/video"',
      'Path <embed src="//evil.example/embed"',
      'Path <a href="//evil.example/link"',
      'Path <!DOCTYPE html SYSTEM "//evil.example/doctype"',
      'Replace <img with an Image. Important evidence follows.',
      'The <iframe element is unsandboxed. More evidence follows.',
    ];
    for (const maxInlineComments of [0, 10]) {
      const base = await runMockReview(
        input({
          policyLayers: [{ scope: 'request', version: 'v1', values: { maxInlineComments } }],
        }),
        new MaliciousGateway(),
      );
      const findings = Array.from({ length: 15 }, (_, i) => {
        const form = forms[i % forms.length]!;
        return {
          ...base.findings[0]!,
          id: `synthetic-${i}`,
          title: form,
          body: form,
          file: `src/sanitizer-${i}.ts`,
        };
      });
      const payload = renderDryRunPayload({ ...base, findings });
      const text = [payload.review.body, ...payload.review.comments.map((c) => c.body)].join('\n');
      expect(text).not.toContain('evil.example');
      expect(text).toContain('Path');
      expect(text).toContain('src/');
      expect(text).toContain('html removed');
      expect(text).toContain('Important evidence follows.');
      expect(text).toContain('More evidence follows.');
      expect(text).toContain('Final evidence follows.');
      expect(payload.summary.findings).toEqual({
        total: 15,
        inline: maxInlineComments,
        summaryOnly: 15 - maxInlineComments,
      });
      expect(payload.review.comments).toHaveLength(maxInlineComments);
      for (const comment of payload.review.comments) {
        expect(findings.some((finding) => finding.file === comment.path)).toBe(true);
      }
      expect(payload.review.commit_id).toBe(headSha);
      expect(payload.check.head_sha).toBe(headSha);
      expect(payload.check.output.text).toBe(payload.review.body);
      const hostilePaths = findings.map((finding, i) => ({
        ...finding,
        file: `src/${forms[i % forms.length]!}.ts`,
      }));
      const summaryPayload = renderWithContext({ ...base, findings: hostilePaths });
      expect(summaryPayload.review.comments).toEqual([]);
      expect(summaryPayload.summary.findings.summaryOnly).toBe(15);
      expect(summaryPayload.review.body).toContain('html removed');
      expect(summaryPayload.review.body).not.toContain('evil.example');
    }
  });

  it('keeps depth-19 evidence without claiming omission', async () => {
    const base = await runMockReview(input(), new MaliciousGateway());
    const result = {
      ...base,
      findings: base.findings.map((finding) => ({
        ...finding,
        title: '> '.repeat(19) + '# heading',
        body: '> '.repeat(19) + '*kept nineteen*',
      })),
    };
    const payload = renderDryRunPayload(result);
    expect(payload.review.body).not.toContain('content omitted');
    expect(payload.review.body).toContain('heading');
    expect(payload.review.comments[0]?.body).toContain('kept nineteen');
  });

  it('removes untrusted markup from summary-only output', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [
          {
            scope: 'request',
            version: '_www.evil.example/policy',
            values: { maxInlineComments: 0 },
          },
        ],
      }),
      new MaliciousGateway(),
    );
    const payload = renderDryRunPayload(result);
    expect(payload.review.comments).toEqual([]);
    expect(payload.review.body).not.toMatch(/evil\.example|&lt;img|<img/);
    expect(payload.check.output.text).toBe(payload.review.body);
    expect(payload.review.body).toMatch(/^\| blocker \| static_tool \| [^\n]*second line \|$/m);
  });

  it('fails closed when the composed review body exceeds the publication bound', async () => {
    const result = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
      new LargeGateway(),
    );
    try {
      renderDryRunPayload(result);
      expect.unreachable('the oversized body must be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(ReviewBodyTooLargeError);
      const guard = error as ReviewBodyTooLargeError;
      expect(guard.length).toBeGreaterThan(guard.limit);
      expect(guard.limit).toBe(MAX_REVIEW_BODY_LENGTH);
    }
  });

  it('shares one publication bound and accepts exactly that many code points', () => {
    expect(MAX_REVIEW_BODY_LENGTH).toBe(65535);
    expect(MAX_REVIEW_BODY_LENGTH).toBe(MAX_PUBLISHED_TEXT_LIMIT);
    expect(() => assertReviewBodyWithinLimit('a'.repeat(MAX_REVIEW_BODY_LENGTH))).not.toThrow();
  });

  it('rejects exactly one code point above the publication bound', () => {
    expect(() => assertReviewBodyWithinLimit('a'.repeat(MAX_REVIEW_BODY_LENGTH + 1))).toThrow(
      ReviewBodyTooLargeError,
    );

    const error = (() => {
      try {
        assertReviewBodyWithinLimit('a'.repeat(MAX_REVIEW_BODY_LENGTH + 1));
      } catch (caught) {
        return caught as ReviewBodyTooLargeError;
      }
      return undefined;
    })();

    expect(error).toBeInstanceOf(ReviewBodyTooLargeError);
    expect(error?.length).toBe(MAX_REVIEW_BODY_LENGTH + 1);
    expect(error?.limit).toBe(MAX_REVIEW_BODY_LENGTH);
    expect(error?.length).toBeGreaterThan(error?.limit ?? 0);
    expect(error?.message).toContain('code points');
  });

  it('counts non-BMP characters as single code points at the publication bound', () => {
    const atLimit = '😀'.repeat(MAX_REVIEW_BODY_LENGTH);
    expect(atLimit.length).toBe(MAX_REVIEW_BODY_LENGTH * 2);
    expect(() => assertReviewBodyWithinLimit(atLimit)).not.toThrow();

    const overLimit = '😀'.repeat(MAX_REVIEW_BODY_LENGTH + 1);
    expect(() => assertReviewBodyWithinLimit(overLimit)).toThrow(ReviewBodyTooLargeError);

    const error = (() => {
      try {
        assertReviewBodyWithinLimit(overLimit);
      } catch (caught) {
        return caught as ReviewBodyTooLargeError;
      }
      return undefined;
    })();

    expect(error?.length).toBe(MAX_REVIEW_BODY_LENGTH + 1);
    expect(error?.limit).toBe(MAX_REVIEW_BODY_LENGTH);
    expect(error?.length).toBeGreaterThan(error?.limit ?? 0);
  });

  it('reports an oversized review body as a clean CLI failure', () => {
    const previousExitCode = process.exitCode;
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const error = new ReviewBodyTooLargeError(MAX_REVIEW_BODY_LENGTH + 1, MAX_REVIEW_BODY_LENGTH);
      expect(reportCliError(error)).toBe(true);
      expect(process.exitCode).toBe(1);
      expect(stderr).toHaveBeenCalledWith(`ctr review: ${error.message}\n`);
    } finally {
      stderr.mockRestore();
      process.exitCode = previousExitCode;
    }
  });

  it('leaves unexpected CLI errors for the caller to rethrow', () => {
    expect(reportCliError(new Error('unexpected'))).toBe(false);
  });

  it('exits cleanly for an oversized fixture through the CLI entrypoint', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const fixtureDirectory = mkdtempSync(join(tmpdir(), 'ctr-review-cli-'));
    const fixturePath = join(fixtureDirectory, 'oversized.json');
    const oversizedHeadSha = 'b'.repeat(40);
    const fixture: ReviewInput = {
      tenantId: 'tenant-1',
      repository: 'CompleteTech-Review/sandbox',
      pullRequestNumber: 7,
      headSha: oversizedHeadSha,
      files: Array.from({ length: 100 }, (_, index) => ({
        path: `src/generated-${index}-${'x'.repeat(800)}.ts`,
        content: `export function run${index}(input: string) { return eval(input); }\n`,
      })),
    };
    writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');
    const artifactPath = join(root, '.artifacts/mock-review', `run-${buildRunId(fixture)}.json`);

    try {
      const child = spawnSync(
        process.execPath,
        ['--import', 'tsx', join(root, 'packages/review/src/cli.ts'), fixturePath],
        {
          cwd: join(root, 'packages/review'),
          encoding: 'utf8',
          env: { ...process.env },
          timeout: 30_000,
        },
      );
      expect(child.error).toBeUndefined();
      expect(child.status).toBe(1);
      expect(child.stdout).toBe('');
      expect(child.stderr.trim()).toMatch(
        /^ctr review: composed review body is \d+ code points, above the 65535-code-point limit$/,
      );
      expect(existsSync(artifactPath)).toBe(false);
    } finally {
      rmSync(fixtureDirectory, { recursive: true, force: true });
      rmSync(artifactPath, { force: true });
    }
  }, 40_000);

  it('reports an oversized source anchor without a stack in the source CLI', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
    const fixtureDirectory = mkdtempSync(join(tmpdir(), 'ctr-anchor-cli-'));
    const fixturePath = join(fixtureDirectory, 'input.json');
    const fixture = {
      ...input(),
      files: [{ path: 'src/a.js', content: `eval([${'1,'.repeat(40000)}1])` }],
    };
    writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');
    try {
      const child = spawnSync(
        process.execPath,
        ['--import', 'tsx', join(root, 'packages/review/src/cli.ts'), fixturePath],
        { cwd: join(root, 'packages/review'), encoding: 'utf8', timeout: 30000 },
      );
      expect(child.error).toBeUndefined();
      expect(child.status).toBe(1);
      expect(child.stdout).toBe('');
      expect(child.stderr.trim()).toBe('ctr review: Fingerprint anchor error: RESOURCE_LIMIT');
    } finally {
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
  }, 40000);

  it('renders a COMMENT review and an aggregate check bound to the head SHA', async () => {
    const result = await runMockReview(input());
    const payload = renderDryRunPayload(result);

    expect(payload.dryRun).toBe(true);
    expect(payload.writes).toEqual([]);
    expect(payload.headSha).toBe(result.headSha);
    expect(payload.review.event).toBe('COMMENT');
    expect(payload.review.commit_id).toBe(result.headSha);
    expect(payload.check.head_sha).toBe(result.headSha);
    expect(payload.check.conclusion).toBe('failure');
    expect(payload.reviewEventPolicy).toBe('comment_only');
    expect(payload.failureMode).toBe('fail_closed');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.review.body).toContain(result.runId);
    expect(payload.review.body).toContain(result.headSha);
  });

  it('composes exactly one review with a truthful completion summary', async () => {
    const result = await runMockReview(input());
    const payload = composeConsolidatedReview(result);

    expect(payload.summary.reviewKey).toBe(`run:${result.runId}`);
    expect(payload.summary.runId).toBe(result.runId);
    expect(payload.summary.headSha).toBe(result.headSha);
    expect(payload.summary.workflowState).toBe('changes_requested');
    expect(payload.summary.completion).toBe('complete');
    expect(payload.summary.blocking).toBe(true);
    expect(payload.summary.findings.total).toBe(result.findings.length);
    expect(payload.summary.findings.inline).toBe(payload.review.comments.length);
    expect(payload.summary.findings.inline + payload.summary.findings.summaryOnly).toBe(
      payload.summary.findings.total,
    );
    expect(payload.summary.reviewEvent).toBe(payload.review.event);
    expect(payload.summary.checkConclusion).toBe(payload.check.conclusion);
    expect(payload.review.body).toContain('completion complete');
    expect(payload.review.body).toContain(`Findings: ${result.findings.length}`);
    expect(payload.review.body.match(/^Findings:/gm)).toHaveLength(1);
    expect(payload.review.body).not.toMatch(/^Inline comments:/m);
  });

  // Each scenario starts up to two workers, each bounded to five seconds.
  const completionFiles = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];

  it('reports human review completion', async () => {
    const files = completionFiles;
    const human = await runMockReview(input({ files, humanReviewRequested: true }));
    expect(renderDryRunPayload(human).summary.completion).toBe('awaiting_human');
  }, 15_000);

  it('reports incomplete completion', async () => {
    const files = completionFiles;
    const incomplete = await runMockReview(
      input({ files, specialists: [{ agentId: 'security', status: 'missing' }] }),
    );
    const incompletePayload = renderDryRunPayload(incomplete);
    expect(incompletePayload.summary.completion).toBe('incomplete');
    expect(incompletePayload.check.output.summary).toContain('Incomplete run');
    expect(incompletePayload.review.body).toContain('Decision: incomplete');
  }, 15_000);

  it('reports failed completion', async () => {
    const files = completionFiles;
    const failed = await runMockReview(
      input({ files, specialists: [{ agentId: 'security', status: 'failed' }] }),
    );
    const failedPayload = renderDryRunPayload(failed);
    expect(failedPayload.summary.completion).toBe('failed');
    expect(failedPayload.check.output.summary).toContain('completion failed');
  }, 15_000);

  it('reports incomplete completion under fail-open', async () => {
    const files = completionFiles;
    const failOpenIncomplete = await runMockReview(
      input({
        files,
        specialists: [{ agentId: 'security', status: 'missing' }],
        failureMode: 'fail_open',
      }),
    );
    const failOpenIncompletePayload = renderDryRunPayload(failOpenIncomplete);
    expect(failOpenIncompletePayload.summary.completion).toBe('incomplete');
    expect(failOpenIncompletePayload.failureMode).toBe('fail_open');
    expect(failOpenIncompletePayload.effectiveFailureMode).toBe('fail_closed');
    expect(failOpenIncompletePayload.check.conclusion).toBe('action_required');
    expect(failOpenIncompletePayload.check.output.summary).toContain('completion incomplete');
    expect(failOpenIncompletePayload.check.output.summary).toContain('fail-open not applied');
    expect(failOpenIncompletePayload.check.output.summary).not.toContain(
      'check passed under fail-open',
    );
  }, 15_000);

  it('reports failed completion under fail-open', async () => {
    const files = completionFiles;
    const failOpenFailed = await runMockReview(
      input({
        files,
        specialists: [{ agentId: 'security', status: 'failed' }],
        failureMode: 'fail_open',
      }),
    );
    const failOpenFailedPayload = renderDryRunPayload(failOpenFailed);
    expect(failOpenFailedPayload.summary.completion).toBe('failed');
    expect(failOpenFailedPayload.effectiveFailureMode).toBe('fail_closed');
    expect(failOpenFailedPayload.check.conclusion).toBe('failure');
    expect(failOpenFailedPayload.check.output.summary).toContain('completion failed');
    expect(failOpenFailedPayload.check.output.summary).toContain('fail-open not applied');
  }, 15_000);

  it('reports complete with notes', async () => {
    const files = completionFiles;
    const notes = await runMockReview(input({ files }));
    expect(renderDryRunPayload(notes).summary.completion).toBe('complete');
  }, 15_000);

  it('reports disputed completion', async () => {
    const files = completionFiles;
    const baseline = await runMockReview(input({ files }));
    const findingId = baseline.findings[0]?.id ?? '';
    const disputed = await runMockReview(
      input({ files, votes: [{ agentId: 'verifier', findingId, vote: 'disagree' }] }),
    );
    expect(renderDryRunPayload(disputed).summary.completion).toBe('awaiting_human');
  }, 15_000);

  it('reports complete with blocking changes', async () => {
    const changes = await runMockReview(input());
    expect(renderDryRunPayload(changes).summary.completion).toBe('complete');
  }, 15_000);

  it('reports complete without findings', async () => {
    const clean = await runMockReview(
      input({ files: [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }] }),
    );
    expect(renderDryRunPayload(clean).summary.completion).toBe('complete');
  }, 15_000);

  it('labels human-review outcome truthfully', async () => {
    const files = completionFiles;

    const human = await runMockReview(input({ files, humanReviewRequested: true }));
    const humanPayload = renderDryRunPayload(human);
    expect(humanPayload.review.body).toContain('Decision: human review required');
    expect(humanPayload.check.output.summary).toContain('Human review required');
  }, 15_000);

  it('labels disputed outcome truthfully', async () => {
    const files = completionFiles;
    const baseline = await runMockReview(input({ files }));
    const disputed = await runMockReview(
      input({
        files,
        votes: [
          { agentId: 'verifier', findingId: baseline.findings[0]?.id ?? '', vote: 'disagree' },
        ],
      }),
    );
    const disputedPayload = renderDryRunPayload(disputed);
    expect(disputedPayload.review.body).toContain('Decision: disputed');
    expect(disputedPayload.check.output.summary).toContain('Disputed');
  }, 15_000);

  it('labels incomplete outcome truthfully', async () => {
    const files = completionFiles;
    const incomplete = await runMockReview(
      input({ files, specialists: [{ agentId: 'security', status: 'missing' }] }),
    );
    const incompletePayload = renderDryRunPayload(incomplete);
    expect(incompletePayload.review.body).toContain('Decision: incomplete');
    expect(incompletePayload.review.body).toContain('missing, skipped, or inconsistent');
    expect(incompletePayload.check.output.summary).toContain('missing, skipped, or inconsistent');
  }, 15_000);

  it('keeps a specialist-driven failed run red under fail_open', async () => {
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const result = await runMockReview(
      input({
        files,
        specialists: [{ agentId: 'security', status: 'failed' }],
        failureMode: 'fail_open',
      }),
    );
    expect(result.workflowState.state).toBe('failed');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('failure');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.check.output.summary).toContain('Failed run');
    expect(payload.check.output.summary).toContain('fail-open not applied');
    expect(payload.check.output.summary).not.toContain('check passed under fail-open');
  });

  it('states when optional-only incomplete work passes under fail-open', async () => {
    // Only required work blocks a fail-open pass. No required work is affected here, so
    // this exercises the optional-only wording path on a real run's shape.
    const base = await runMockReview(input({ files: completionFiles, failureMode: 'fail_open' }));
    const payload = renderDryRunPayload({
      ...base,
      workflowState: {
        ...base.workflowState,
        state: 'incomplete',
        blocking: true,
        requiresHuman: true,
      },
    });
    expect(payload.check.conclusion).toBe('success');
    expect(payload.effectiveFailureMode).toBe('fail_open');
    expect(payload.check.output.summary).toContain('check passed under fail-open');
    expect(payload.check.output.summary).not.toContain('fail-open not applied');
  }, 15_000);

  it('counts duplicate finding IDs exactly once across inline and summary', async () => {
    const file = {
      path: 'src/eval.ts',
      content: 'export const run = (value: string) => eval(value);\n',
    };
    const mock = new MockModelGateway();
    const duplicateGateway = {
      async complete(request: Parameters<MockModelGateway['complete']>[0]) {
        const response = await mock.complete(request);
        return { ...response, findings: [...response.findings, ...response.findings] };
      },
    };
    const result = await runMockReview(
      input({
        files: [file],
        policyLayers: [{ scope: 'request', version: 'dup-1', values: { maxInlineComments: 1 } }],
      }),
      duplicateGateway,
    );
    const payload = composeConsolidatedReview(result);

    expect(payload.summary.findings.total).toBe(4);
    expect(payload.summary.findings.inline).toBe(1);
    expect(payload.summary.findings.summaryOnly).toBe(3);
    expect(payload.summary.findings.inline + payload.summary.findings.summaryOnly).toBe(4);
    const ids = [
      ...payload.noiseBudget.inlineFindingIds,
      ...payload.noiseBudget.summaryFindingIds,
    ].sort();
    expect(ids).toEqual(result.findings.map((finding) => finding.id).sort());

    const uniqueIds = new Set(result.findings.map((finding) => finding.id));
    expect(result.lifecycles).toHaveLength(uniqueIds.size);
    expect(payload.lifecycleEvents).toHaveLength(1);
  });

  it('attributes duplicate IDs to the selected occurrence when eligibility differs', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [
          {
            scope: 'request',
            version: 'dup-2',
            values: { maxInlineComments: 1, minimumSeverity: 'high' },
          },
        ],
      }),
      new DivergentDuplicateGateway(),
    );
    const payload = renderDryRunPayload(result);

    expect(payload.summary.findings).toEqual({ total: 2, inline: 1, summaryOnly: 1 });
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.path).toBe('src/eval.ts');
    const summarySection = payload.review.body.split('### Summary-only findings')[1] ?? '';
    expect(summarySection).toContain('src/low.ts');
    expect(summarySection).not.toContain('src/eval.ts');
  });

  it('keeps a real blocker red when a failed run requests fail_open', async () => {
    const result = await runMockReview(
      input({
        specialists: [{ agentId: 'security', status: 'failed' }],
        failureMode: 'fail_open',
      }),
    );
    expect(result.workflowState.state).toBe('failed');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('failure');
    expect(payload.summary.blocking).toBe(true);
    expect(payload.check.output.summary).toContain('Failed run');
    expect(payload.check.output.summary).toContain('blocking findings present');
    expect(payload.check.output.summary).not.toContain('No blocking findings');
    expect(payload.review.body).toContain('blocking findings present');
  });

  it('plans publication lifecycle events for confirmed findings only', async () => {
    const result = await runMockReview(input());
    const payload = renderDryRunPayload(result);
    expect(payload.lifecycleEvents).toHaveLength(1);
    expect(payload.lifecycleEvents[0]).toMatchObject({
      eventType: 'published',
      fromState: 'confirmed',
      toState: 'published',
    });

    const advisory = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
    );
    expect(renderDryRunPayload(advisory).lifecycleEvents).toEqual([]);
  }, 15_000);

  it('reports success for a non-blocking run', async () => {
    const result = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
    );
    const payload = renderDryRunPayload(result);

    expect('decision' in payload).toBe(false);
    expect(payload.check.conclusion).toBe('success');
    expect(payload.reviewEventPolicy).toBe('comment_only');
    expect(payload.failureMode).toBe('fail_closed');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
  });

  it('fails the check for a human-review or incomplete workflow state', async () => {
    const human = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        humanReviewRequested: true,
      }),
    );
    expect(human.decision.blocking).toBe(false);
    expect(human.workflowState.state).toBe('human_review');
    const humanPayload = renderDryRunPayload(human);
    expect(humanPayload.check.conclusion).toBe('action_required');
    expect(humanPayload.review.event).toBe('COMMENT');

    const incomplete = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        specialists: [{ agentId: 'security', status: 'missing' }],
      }),
    );
    expect(incomplete.decision.blocking).toBe(false);
    expect(incomplete.workflowState.state).toBe('incomplete');
    const incompletePayload = renderDryRunPayload(incomplete);
    expect(incompletePayload.check.conclusion).toBe('action_required');
    expect(incompletePayload.review.event).toBe('COMMENT');
  }, 15_000);

  it('keeps COMMENT by default and uses state-driven events only on opt-in', async () => {
    const cleanFiles = [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }];
    const approved = await runMockReview(input({ files: cleanFiles }));
    expect(approved.workflowState.state).toBe('approved');
    const approvedPayload = renderDryRunPayload(approved);
    expect(approvedPayload.review.event).toBe('COMMENT');
    expect(approvedPayload.check.conclusion).toBe('success');
    expect(approvedPayload.reviewEventPolicy).toBe('comment_only');
    expect(approvedPayload.failureMode).toBe('fail_closed');
    expect(approvedPayload.effectiveFailureMode).toBe('fail_closed');

    const notes = await runMockReview(
      input({ files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }] }),
    );
    expect(notes.workflowState.state).toBe('approved_with_notes');
    const notesPayload = renderDryRunPayload(notes);
    expect(notesPayload.review.event).toBe('COMMENT');
    expect(notesPayload.check.conclusion).toBe('success');
    expect(notesPayload.reviewEventPolicy).toBe('comment_only');

    const stateDriven = await runMockReview(
      input({ files: cleanFiles, reviewEventPolicy: 'state_driven' }),
    );
    const stateDrivenPayload = renderDryRunPayload(stateDriven);
    expect(stateDrivenPayload.reviewEventPolicy).toBe('state_driven');
    expect(stateDrivenPayload.review.event).toBe('APPROVE');

    const blockingStateDriven = await runMockReview(input({ reviewEventPolicy: 'state_driven' }));
    const blockingStateDrivenPayload = renderDryRunPayload(blockingStateDriven);
    expect(blockingStateDrivenPayload.reviewEventPolicy).toBe('state_driven');
    expect(blockingStateDrivenPayload.review.event).toBe('REQUEST_CHANGES');
  }, 25_000);

  it('maps a failed specialist to a failing check with COMMENT', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        specialists: [{ agentId: 'security', status: 'failed' }],
      }),
    );
    expect(result.workflowState.state).toBe('failed');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('failure');
    expect(payload.review.event).toBe('COMMENT');
    expect(payload.failureMode).toBe('fail_closed');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.reviewEventPolicy).toBe('comment_only');
  });

  it('fails closed for a mandatory tool under fail_closed_for_mandatory', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
        mandatoryTools: [{ tool: 'typecheck', status: 'missing' }],
        failureMode: 'fail_closed_for_mandatory',
      }),
    );
    expect(result.workflowState.state).toBe('incomplete');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('action_required');
    expect(payload.failureMode).toBe('fail_closed_for_mandatory');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.reviewEventPolicy).toBe('comment_only');
  });

  it('does not fail closed for an optional specialist', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }],
        specialists: [{ agentId: 'security', required: false, status: 'missing' }],
        failureMode: 'fail_closed_for_mandatory',
      }),
    );
    expect(result.workflowState.state).toBe('approved');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('success');
    expect(payload.failureMode).toBe('fail_closed_for_mandatory');
    expect(payload.effectiveFailureMode).toBe('fail_open');
    expect(payload.reviewEventPolicy).toBe('comment_only');
  });

  it('keeps required incomplete work red under fail_open and fail_closed_for_mandatory', async () => {
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const failOpen = await runMockReview(
      input({
        files,
        specialists: [{ agentId: 'security', status: 'missing' }],
        failureMode: 'fail_open',
      }),
    );
    expect(failOpen.workflowState.state).toBe('incomplete');
    const failOpenPayload = renderDryRunPayload(failOpen);
    expect(failOpenPayload.check.conclusion).toBe('action_required');
    expect(failOpenPayload.review.event).toBe('COMMENT');
    expect(failOpenPayload.failureMode).toBe('fail_open');
    expect(failOpenPayload.effectiveFailureMode).toBe('fail_closed');
    expect(failOpenPayload.reviewEventPolicy).toBe('comment_only');

    const mandatoryClosed = await runMockReview(
      input({
        files,
        specialists: [{ agentId: 'security', status: 'missing' }],
        failureMode: 'fail_closed_for_mandatory',
      }),
    );
    expect(mandatoryClosed.workflowState.state).toBe('incomplete');
    const mandatoryClosedPayload = renderDryRunPayload(mandatoryClosed);
    expect(mandatoryClosedPayload.check.conclusion).toBe('action_required');
    expect(mandatoryClosedPayload.failureMode).toBe('fail_closed_for_mandatory');
    expect(mandatoryClosedPayload.effectiveFailureMode).toBe('fail_closed');
    expect(mandatoryClosedPayload.reviewEventPolicy).toBe('comment_only');
  }, 15_000);

  it('keeps an unexplained non-approved decision red under fail_open, whatever optional work is present', async () => {
    // The core guard forces `incomplete` when the decision reports a non-approved outcome
    // that no specific signal explains. Optional work never changes the aggregate, so an
    // optional failed, missing or skipped entry must not stop the publisher treating the
    // run as mandatory-affected. Ordinary optional runs keep their non_blocking pass.
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const variants: { label: string; overrides: Partial<ReviewInput> }[] = [
      { label: 'no optional work', overrides: {} },
      {
        label: 'optional tool failed',
        overrides: { mandatoryTools: [{ tool: 'lint', required: false, status: 'failed' }] },
      },
      {
        label: 'optional tool skipped',
        overrides: { mandatoryTools: [{ tool: 'lint', required: false, status: 'skipped' }] },
      },
      {
        label: 'optional specialist missing',
        overrides: { specialists: [{ agentId: 'security', required: false, status: 'missing' }] },
      },
      {
        label: 'optional specialist failed',
        overrides: { specialists: [{ agentId: 'security', required: false, status: 'failed' }] },
      },
      {
        label: 'optional specialist skipped',
        overrides: { specialists: [{ agentId: 'security', required: false, status: 'skipped' }] },
      },
    ];
    const inconsistentForms = [
      { outcome: 'blocking' as const, blocking: true },
      { outcome: 'incomplete' as const, blocking: false },
      { outcome: 'non_blocking' as const, blocking: true },
    ];

    for (const variant of variants) {
      const base = await runMockReview(
        input({ files, failureMode: 'fail_open', ...variant.overrides }),
      );
      // Optional-only work must still produce an ordinary non-blocking pass.
      const ordinary = renderDryRunPayload(base);
      expect(ordinary.check.conclusion, variant.label).toBe('success');
      expect(ordinary.effectiveFailureMode, variant.label).toBe('fail_open');

      for (const form of inconsistentForms) {
        const decision = { ...base.decision, ...form };
        const workflowState = deriveWorkflowState({
          decision: {
            outcome: form.outcome,
            blocking: form.blocking,
            reasons: base.decision.reasons,
            findingEvaluations: base.decision.evaluations,
            mandatoryTools: base.decision.mandatoryTools,
            voteSummary: base.decision.voteSummary,
            voteSummaries: base.decision.voteSummaries,
          },
          specialists: variant.overrides.specialists ?? [],
          requiredSpecialists: [],
          humanReviewRequested: false,
        });
        const label = `${variant.label} / ${form.outcome} blocking=${form.blocking}`;
        expect(workflowState.state, label).toBe('incomplete');
        expect(workflowState.reasons.join(' '), label).toContain('without a specific signal');

        const payload = renderDryRunPayload({ ...base, decision, workflowState });
        expect(payload.failureMode, label).toBe('fail_open');
        expect(payload.effectiveFailureMode, label).toBe('fail_closed');
        expect(payload.check.conclusion, label).toBe('action_required');
        expect(payload.summary.blocking, label).toBe(true);
        expect(payload.check.output.summary, label).not.toContain('check passed under fail-open');
        expect(payload.check.output.summary, label).toContain('fail-open not applied');
      }
    }
  }, 15_000);

  it('passes optional missing work under fail_open without changing the effective mode', async () => {
    const result = await runMockReview(
      input({
        files: [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }],
        specialists: [{ agentId: 'security', required: false, status: 'missing' }],
        failureMode: 'fail_open',
      }),
    );
    expect(result.workflowState.state).toBe('approved');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('success');
    expect(payload.failureMode).toBe('fail_open');
    expect(payload.effectiveFailureMode).toBe('fail_open');
  }, 15_000);

  it('passes optional failed or skipped tool work under fail_open without changing the effective mode', async () => {
    // Regression pin: the publisher must honour tool.required, so optional tool results
    // never mark mandatory work as affected. Without this guard the effective mode
    // would read fail_closed for optional work.
    for (const status of ['failed', 'skipped'] as const) {
      const result = await runMockReview(
        input({
          files: completionFiles,
          mandatoryTools: [{ tool: 'lint', required: false, status }],
          failureMode: 'fail_open',
        }),
      );
      expect(['incomplete', 'failed']).not.toContain(result.workflowState.state);
      const payload = renderDryRunPayload(result);
      expect(payload.check.conclusion).toBe('success');
      expect(payload.failureMode).toBe('fail_open');
      expect(payload.effectiveFailureMode).toBe('fail_open');
      expect(payload.summary.effectiveFailureMode).toBe('fail_open');
      expect(payload.check.output.summary).not.toContain('fail-open not applied');
    }
  }, 15_000);

  it('keeps a required failed tool red under fail_open', async () => {
    const result = await runMockReview(
      input({
        files: completionFiles,
        mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
        failureMode: 'fail_open',
      }),
    );
    expect(result.workflowState.state).toBe('failed');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('failure');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.check.output.summary).toContain('fail-open not applied');
    expect(payload.check.output.summary).not.toContain('check passed under fail-open');
  }, 15_000);

  it('keeps required skipped specialist or tool work non-passing under fail_open', async () => {
    const skippedSpecialist = await runMockReview(
      input({
        files: completionFiles,
        specialists: [{ agentId: 'security', status: 'skipped' }],
        failureMode: 'fail_open',
      }),
    );
    expect(skippedSpecialist.workflowState.state).toBe('incomplete');
    expect(renderDryRunPayload(skippedSpecialist).check.conclusion).toBe('action_required');
    expect(renderDryRunPayload(skippedSpecialist).effectiveFailureMode).toBe('fail_closed');

    const skippedTool = await runMockReview(
      input({
        files: completionFiles,
        mandatoryTools: [{ tool: 'typecheck', status: 'skipped' }],
        failureMode: 'fail_open',
      }),
    );
    expect(skippedTool.workflowState.state).toBe('incomplete');
    expect(renderDryRunPayload(skippedTool).check.conclusion).toBe('action_required');
    expect(renderDryRunPayload(skippedTool).effectiveFailureMode).toBe('fail_closed');
  }, 15_000);

  it('keeps a policy-mandatory specialist that never reported non-passing under fail_open', async () => {
    const result = await runMockReview(
      input({
        files: completionFiles,
        policyLayers: [
          {
            scope: 'repository',
            version: 'repo-mandatory-fail-open-1',
            values: { mandatoryAgents: ['security'] },
          },
        ],
        failureMode: 'fail_open',
      }),
    );
    expect(result.workflowState.state).toBe('incomplete');
    const payload = renderDryRunPayload(result);
    expect(payload.check.conclusion).toBe('action_required');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
    expect(payload.check.output.summary).toContain('fail-open not applied');
  }, 15_000);

  it('keeps a completed run with failed required work distinct from a gateway failure', async () => {
    const result = await runMockReview(
      input({
        files: completionFiles,
        specialists: [{ agentId: 'security', status: 'failed' }],
        failureMode: 'fail_open',
      }),
    );
    expect(result.execution.status).toBe('completed');
    expect(renderDryRunPayload(result).check.conclusion).toBe('failure');

    // A gateway that throws produces no completed review, so fail_open cannot turn it green.
    class ThrowingGateway extends MockModelGateway {
      override async complete(): Promise<MockGatewayResponse> {
        throw new Error('gateway unavailable');
      }
    }
    await expect(
      runMockReview(
        input({ files: completionFiles, failureMode: 'fail_open' }),
        new ThrowingGateway(),
      ),
    ).rejects.toThrow('gateway unavailable');
  }, 15_000);

  it('maps a dispute to human-actionable output', async () => {
    const files = [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }];
    const baseline = await runMockReview(input({ files }));
    const findingId = baseline.findings[0]?.id ?? '';
    const disputed = await runMockReview(
      input({ files, votes: [{ agentId: 'verifier', findingId, vote: 'disagree' }] }),
    );
    expect(disputed.workflowState.state).toBe('disputed');
    const payload = renderDryRunPayload(disputed);
    expect(payload.review.event).toBe('COMMENT');
    expect(payload.check.conclusion).toBe('action_required');
    expect(payload.reviewEventPolicy).toBe('comment_only');
    expect(payload.failureMode).toBe('fail_closed');
    expect(payload.effectiveFailureMode).toBe('fail_closed');
  }, 15_000);

  it('stores the payload under the review key without writing to GitHub', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-dry-run-'));
    try {
      const result = await runMockReview(input());
      const payload = renderDryRunPayload(result);
      const path = storeDryRunPayload(payload, directory);

      expect(path.endsWith(`run-${result.runId}.json`)).toBe(true);
      const stored = JSON.parse(readFileSync(path, 'utf8')) as typeof payload;
      expect(stored).toEqual(payload);
      expect(stored.writes).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('applies the inline budget and sends lower findings to the summary', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [{ scope: 'request', version: 'req-1', values: { maxInlineComments: 1 } }],
      }),
    );
    const payload = renderDryRunPayload(result);

    expect(payload.noiseBudget.maxInlineComments).toBe(1);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.path).toBe('src/eval.ts');
    expect(payload.review.comments[0]?.body).toContain('static_tool');
    expect(payload.noiseBudget.summaryFindingIds).toHaveLength(result.findings.length - 1);
    expect(payload.check.output.text).toContain('Summary-only findings');
  });

  it('orders equal-ranked inline findings by codepoint, not locale', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [
          { scope: 'request', version: 'codepoint-1', values: { maxInlineComments: 1 } },
        ],
      }),
      new CodepointOrderGateway(),
    );
    const payload = renderDryRunPayload(result);

    expect(payload.review.comments).toHaveLength(1);
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['B']);
    expect(payload.review.comments[0]?.path).toBe('src/B.ts');
  });

  it('allows a zero inline-comment budget while keeping every finding in the summary', async () => {
    const result = await runMockReview(
      input({
        policyLayers: [{ scope: 'request', version: 'req-0', values: { maxInlineComments: 0 } }],
      }),
    );
    const payload = renderDryRunPayload(result);

    expect(payload.review.comments).toEqual([]);
    expect(payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(payload.noiseBudget.summaryFindingIds).toHaveLength(result.findings.length);
  });

  it('drives the CLI composer end to end and writes the review-key artifact', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-cli-'));
    try {
      const fixture = join(directory, 'mock-pr.json');
      writeFileSync(fixture, JSON.stringify(input()), 'utf8');
      const artifacts = join(directory, 'artifacts');
      const summary = await runCli(fixture, artifacts);

      expect(summary.dryRun).toBe(true);
      expect(summary.writes).toBe(0);
      expect(summary.findings).toBeGreaterThan(0);
      expect(summary.workflowState).toBe('changes_requested');
      expect(summary.completion).toBe('complete');
      expect(summary.outcome).toBe('blocking');
      expect(summary.mergeBlocking).toBe(true);
      expect(summary.artifact).toBe(join(artifacts, `run-${summary.runId}.json`));
      expect(existsSync(summary.artifact)).toBe(true);

      const stored = JSON.parse(readFileSync(summary.artifact, 'utf8')) as {
        summary: { reviewKey: string };
        fingerprintIdentity: { algorithm: string };
      };
      expect(stored.fingerprintIdentity.algorithm).toBe('ctr-finding/v2');
      expect(stored.summary.reviewKey).toBe(`run:${summary.runId}`);

      const incompleteFixture = join(directory, 'incomplete.json');
      writeFileSync(
        incompleteFixture,
        JSON.stringify(
          input({
            files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
            mandatoryTools: [{ tool: 'tests', status: 'missing' }],
          }),
        ),
        'utf8',
      );
      const incompleteSummary = await runCli(incompleteFixture, artifacts);
      expect(incompleteSummary.outcome).toBe('incomplete');
      expect(incompleteSummary.completion).toBe('incomplete');

      const storedIncomplete = JSON.parse(readFileSync(incompleteSummary.artifact, 'utf8')) as {
        check: { output: { summary: string } };
        review: { body: string };
      };
      expect(storedIncomplete.check.output.summary).toContain('Incomplete run');
      expect(storedIncomplete.review.body).toContain('Decision: incomplete');

      const failedFixture = join(directory, 'failed-specialist.json');
      writeFileSync(
        failedFixture,
        JSON.stringify(
          input({
            files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
            specialists: [{ agentId: 'security', status: 'failed' }],
          }),
        ),
        'utf8',
      );
      const failedSummary = await runCli(failedFixture, artifacts);
      expect(failedSummary.workflowState).toBe('failed');
      expect(failedSummary.completion).toBe('failed');
      expect(failedSummary.mergeBlocking).toBe(true);

      const failOpenFixture = join(directory, 'fail-open.json');
      writeFileSync(
        failOpenFixture,
        JSON.stringify(
          input({
            files: [{ path: 'src/index.ts', content: 'export const answer = 42;\n' }],
            mandatoryTools: [{ tool: 'tests', status: 'missing' }],
            failureMode: 'fail_open',
          }),
        ),
        'utf8',
      );
      const failOpenSummary = await runCli(failOpenFixture, artifacts);
      expect(failOpenSummary.workflowState).toBe('incomplete');
      expect(failOpenSummary.outcome).toBe('incomplete');
      // Required work is never fail-opened, so the merge-blocking flag stays set.
      expect(failOpenSummary.mergeBlocking).toBe(true);
      const storedFailOpen = JSON.parse(readFileSync(failOpenSummary.artifact, 'utf8')) as {
        failureMode: string;
        effectiveFailureMode: string;
        check: { conclusion: string };
      };
      expect(storedFailOpen.failureMode).toBe('fail_open');
      expect(storedFailOpen.effectiveFailureMode).toBe('fail_closed');
      expect(storedFailOpen.check.conclusion).toBe('action_required');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 40_000);
});

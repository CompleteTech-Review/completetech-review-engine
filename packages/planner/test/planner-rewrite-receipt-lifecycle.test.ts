import { describe, expect, it } from 'vitest';
import {
  reviseDraftFromAnswer,
  type AnswerDraftHistory,
  type AnswerDraftRevision,
  type OwnedDraftVersion,
} from '../src/answer-draft-revision.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from '../src/partial-write-receipt.js';
import { planObjectDiff, type InventorySnapshot } from '../src/plan-object-diff.js';
import {
  calculatePlanningQuote,
  renderPlanningSessionStartComment,
} from '../src/planning-quote.js';
import type { PlanningTerminal } from '../src/planning-unit-accounting.js';
import {
  adaptRewriteAccountingHistory,
  type ChargeableRewriteIdentity,
} from '../src/rewrite-accounting-history.js';
import { renderVerifiedReceiptComment } from '../src/verified-receipt-comment.js';

const interviewMinutes = 30;
const receiptRepository = 'repo:acme/project';
const accountingScope = {
  tenantId: 'tenant-9',
  repositoryId: 'repo-42',
  sessionKey: 'session-42',
} as const;

// Explicit fixture scope mapping between receipt bindings and accounting scope.
// This is offline test data, not a production identity or authorization bridge.
const fixtureScopeMap = {
  repository: new Map<string, string>([[receiptRepository, accountingScope.repositoryId]]),
  session: new Map<string, string>([[accountingScope.sessionKey, accountingScope.sessionKey]]),
  tenantForRepository: new Map<string, string>([[receiptRepository, accountingScope.tenantId]]),
};

const answerOne = parsePlannerCommand('/answer 1 add CSV export') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;
const answerTwo = parsePlannerCommand('/answer 2 clarify help text') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;

const approvedCounts = { issue: 1, label: 1, milestone: 0, sub_issue: 0, blocked_by: 0 } as const;

function createInitialHistory(): AnswerDraftHistory {
  const assembled = assembleDraftRegister({
    summary: 'Initial planning scope',
    statements: [
      { id: 'search', statement: 'Full-text search', source: 'interview', status: 'decided' },
    ],
    assumptions: ['Single repository'],
    openQuestions: ['Export format?'],
  });
  const sealed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: assembled.summary,
      requirements: assembled.requirements,
      items: [{ key: 'TASK-01', title: 'Search task', body: '', requirements: ['REQ-01'] }],
      assumptions: assembled.assumptions,
      openQuestions: assembled.openQuestions,
    }),
  );
  return {
    sessionKey: accountingScope.sessionKey,
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey: accountingScope.sessionKey,
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function createOwnedRevisionLifecycle(): {
  readonly history: AnswerDraftRevision;
  readonly duplicateReplay: AnswerDraftRevision;
  readonly chargeableRewrites: readonly ChargeableRewriteIdentity[];
  readonly current: OwnedDraftVersion;
  readonly priorRewrite: OwnedDraftVersion;
} {
  const v1 = createInitialHistory();

  // v2: committed chargeable rewrite from answer-1
  const v2Input = {
    previous: v1,
    expectedPreviousVersion: v1.version,
    answer: {
      sessionKey: accountingScope.sessionKey,
      ref: 'answer-1',
      command: answerOne,
    },
    revision: {
      summary: 'Scope with CSV export',
      statements: [
        {
          id: 'search',
          statement: 'Full-text search',
          source: 'interview',
          status: 'decided' as const,
        },
        { id: 'export', statement: 'CSV export', source: 'answer-1', status: 'decided' as const },
      ],
      tasks: [
        { key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search'] },
        { key: 'TASK-02', title: 'CSV export task', body: '', requirementIds: ['export'] },
      ],
      assumptions: ['Single repository'],
      openQuestions: [],
    },
  };
  const v2 = reviseDraftFromAnswer(v2Input);

  // Duplicate answer delivery for answer-1 converges without adding a version
  const duplicateReplay = reviseDraftFromAnswer({
    ...v2Input,
    previous: v2,
    expectedPreviousVersion: v2.version,
  });

  // v3: trailing uncharged edit from answer-2 (not attested as chargeable)
  const v3 = reviseDraftFromAnswer({
    previous: duplicateReplay,
    expectedPreviousVersion: duplicateReplay.version,
    answer: {
      sessionKey: accountingScope.sessionKey,
      ref: 'answer-2',
      command: answerTwo,
    },
    revision: {
      summary: 'Scope with CSV export and help copy tweak',
      statements: [
        {
          id: 'search',
          statement: 'Full-text search',
          source: 'interview',
          status: 'decided' as const,
        },
        { id: 'export', statement: 'CSV export', source: 'answer-1', status: 'decided' as const },
        {
          id: 'copy',
          statement: 'Clarify search help text',
          source: 'answer-2',
          status: 'decided' as const,
        },
      ],
      tasks: [
        { key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search', 'copy'] },
        { key: 'TASK-02', title: 'CSV export task', body: '', requirementIds: ['export'] },
      ],
      assumptions: ['Single repository'],
      openQuestions: [],
    },
  });

  const priorRewrite = v3.versions[1]!;
  if (!priorRewrite.answerRef || !priorRewrite.answerFingerprint) {
    throw new Error('Expected rewrite answer identity on v2');
  }
  const chargeableRewrites: ChargeableRewriteIdentity[] = [
    {
      answerRef: priorRewrite.answerRef,
      answerFingerprint: priorRewrite.answerFingerprint,
    },
  ];
  return {
    history: v3,
    duplicateReplay,
    chargeableRewrites,
    current: v3.versions[v3.versions.length - 1]!,
    priorRewrite,
  };
}

function bindingForOwnedVersion(owned: OwnedDraftVersion): ReceiptBinding {
  return {
    repository: receiptRepository,
    session: owned.sessionKey,
    version: owned.version,
    digest: owned.hash,
  };
}

function createPlanAndEvidence(binding: ReceiptBinding) {
  const approved = [
    { key: 'issue:setup', digest: `issue-content-${binding.digest.slice(0, 12)}` },
    { key: 'label:ready', digest: `label-content-${binding.digest.slice(0, 12)}` },
  ] as const;
  const inventory: InventorySnapshot = {
    repository: binding.repository,
    complete: true,
    objects: [{ key: 'label:ready', digest: 'old-label-content', id: 'label-88' }],
  };
  const plan = planObjectDiff(binding.repository, approved, inventory);
  const evidence: ReceiptEvidence[] = [
    { binding, key: 'issue:setup', type: 'begin_write', atMs: 100 },
    {
      binding,
      key: 'issue:setup',
      type: 'read_back',
      observation: {
        key: 'issue:setup',
        id: 'issue-301',
        digest: approved[0].digest,
      },
    },
    { binding, key: 'label:ready', type: 'begin_write', atMs: 200 },
    {
      binding,
      key: 'label:ready',
      type: 'read_back',
      observation: {
        key: 'label:ready',
        id: 'label-88',
        digest: approved[1].digest,
      },
    },
  ];
  return { plan, evidence };
}

function mappedScopeForBinding(binding: ReceiptBinding) {
  const tenantId = fixtureScopeMap.tenantForRepository.get(binding.repository);
  const repositoryId = fixtureScopeMap.repository.get(binding.repository);
  const sessionKey = fixtureScopeMap.session.get(binding.session);
  if (!tenantId || !repositoryId || !sessionKey) {
    throw new Error('Missing explicit fixture scope mapping');
  }
  return { tenantId, repositoryId, sessionKey };
}

function terminalFromVerifiedReceipt(
  binding: ReceiptBinding,
  plan: ReturnType<typeof planObjectDiff>,
  evidence: readonly ReceiptEvidence[],
  sink?: string[],
): PlanningTerminal | undefined {
  const projected = projectPartialWriteReceipt(binding, plan, evidence);
  if (
    projected.firstUnresolved ||
    projected.pending.length > 0 ||
    projected.remaining.length > 0 ||
    projected.verified.length !== plan.length
  ) {
    return undefined;
  }
  const comment = renderVerifiedReceiptComment({
    binding,
    approvedBinding: binding,
    plan,
    evidence,
    approvedCounts,
    issueNumbers: [{ key: 'issue:setup', number: 301 }],
    ready: 1,
    projectUrl: 'https://github.com/acme/projects/7',
    firstViewUrl: 'https://github.com/acme/projects/7/views/1',
  });
  sink?.push(comment);
  return {
    kind: 'receipt',
    scope: mappedScopeForBinding(binding),
    draftVersion: `draft-${projected.binding.version}`,
    receiptId: `${projected.binding.session}:${projected.binding.version}:${projected.binding.digest}`,
    verified: true,
  };
}

describe('planner owned draft rewrite and receipt accounting lifecycle', () => {
  it('links the opening quote to adaptRewriteAccountingHistory and keeps partial readback open', () => {
    const { history, duplicateReplay, chargeableRewrites, current } =
      createOwnedRevisionLifecycle();
    expect(duplicateReplay.versions).toHaveLength(2);
    expect(history.versions.map((v) => v.version)).toEqual([1, 2, 3]);

    const openingQuote = calculatePlanningQuote(interviewMinutes);
    const openingComment = renderPlanningSessionStartComment(interviewMinutes);
    expect(openingComment).toContain(
      `Planned interview: ${openingQuote.interviewMinutes} minutes. Quote: ${openingQuote.planningUnits} planning units.`,
    );
    expect(openingComment).toContain('Unused units are not charged.');

    const binding = bindingForOwnedVersion(current);
    const { plan, evidence } = createPlanAndEvidence(binding);
    const partialEvidence = evidence.slice(0, 2);

    const projected = projectPartialWriteReceipt(binding, plan, partialEvidence);
    expect(projected.verified).toHaveLength(1);
    expect(projected.remaining.map(({ key }) => key)).toEqual(['label:ready']);
    expect(projected.firstUnresolved).toEqual({
      entry: expect.objectContaining({ key: 'label:ready' }),
      status: 'remaining',
    });

    const sink: string[] = [];
    const terminal = terminalFromVerifiedReceipt(binding, plan, partialEvidence, sink);
    expect(terminal).toBeUndefined();
    expect(sink).toEqual([]);

    const result = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites,
      ...(terminal ? { terminal } : {}),
    });
    expect(result.quote).toEqual(openingQuote);
    expect(result.intents.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', openingQuote.planningUnits],
      ['reserve', 1],
    ]);
    expect(
      result.intents.some((intent) => intent.kind === 'settle' || intent.kind === 'release'),
    ).toBe(false);
  });

  it('rejects stale draft versions and mismatched readback evidence without side effects', () => {
    const { history, chargeableRewrites, current, priorRewrite } = createOwnedRevisionLifecycle();
    const currentBinding = bindingForOwnedVersion(current);
    const staleBinding = bindingForOwnedVersion(priorRewrite);
    const { plan: currentPlan, evidence: currentEvidence } = createPlanAndEvidence(currentBinding);
    const { plan: stalePlan, evidence: staleEvidence } = createPlanAndEvidence(staleBinding);

    // Complete readback for the earlier draft (v2) cannot settle the current draft (v3)
    const staleSink: string[] = [];
    const staleTerminal = terminalFromVerifiedReceipt(
      staleBinding,
      stalePlan,
      staleEvidence,
      staleSink,
    );
    expect(staleTerminal).toMatchObject({
      kind: 'receipt',
      draftVersion: 'draft-2',
      verified: true,
    });
    expect(() =>
      adaptRewriteAccountingHistory({
        scope: accountingScope,
        interviewMinutes,
        versions: history.versions,
        chargeableRewrites,
        terminal: staleTerminal!,
      }),
    ).toThrow(/latest draft/u);

    // Evidence bound to the stale draft digest cannot be projected against the current binding
    expect(() => projectPartialWriteReceipt(currentBinding, currentPlan, staleEvidence)).toThrow(
      /binding mismatch/u,
    );

    // Readback with a stale object digest leaves the entry pending and emits no terminal or comment
    const mismatchedDigestEvidence = currentEvidence.map((event, index) =>
      index === currentEvidence.length - 1 && event.type === 'read_back'
        ? { ...event, observation: { ...event.observation!, digest: 'stale-label-digest' } }
        : event,
    );
    const mismatchSink: string[] = [];
    expect(
      terminalFromVerifiedReceipt(
        currentBinding,
        currentPlan,
        mismatchedDigestEvidence,
        mismatchSink,
      ),
    ).toBeUndefined();
    expect(() => {
      const comment = renderVerifiedReceiptComment({
        binding: currentBinding,
        approvedBinding: currentBinding,
        plan: currentPlan,
        evidence: mismatchedDigestEvidence,
        approvedCounts,
        issueNumbers: [{ key: 'issue:setup', number: 301 }],
        ready: 1,
        projectUrl: 'https://github.com/acme/projects/7',
        firstViewUrl: 'https://github.com/acme/projects/7/views/1',
      });
      mismatchSink.push(comment);
    }).toThrow(/incomplete readback/u);
    expect(mismatchSink).toEqual([]);
  });

  it('settles quote plus only the attested rewrite on complete readback and replays deterministically', () => {
    const { history, chargeableRewrites, current } = createOwnedRevisionLifecycle();
    const binding = bindingForOwnedVersion(current);
    const { plan, evidence } = createPlanAndEvidence(binding);
    const sink: string[] = [];
    const terminal = terminalFromVerifiedReceipt(binding, plan, evidence, sink);

    expect(sink).toHaveLength(1);
    expect(terminal).toEqual({
      kind: 'receipt',
      scope: accountingScope,
      draftVersion: `draft-${current.version}`,
      receiptId: `${current.sessionKey}:${current.version}:${current.hash}`,
      verified: true,
    });

    const first = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites,
      terminal: terminal!,
    });
    // Replay with the same evidence and a duplicate attestation of the chargeable rewrite
    const replayTerminal = terminalFromVerifiedReceipt(binding, plan, evidence);
    expect(replayTerminal).toBeDefined();
    const replay = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites: [...chargeableRewrites, chargeableRewrites[0]!],
      terminal: replayTerminal!,
    });

    expect(replay).toEqual(first);
    expect(first.intents.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', 2],
      ['reserve', 1],
      ['settle', 3],
    ]);
    expect(new Set(first.intents.map(({ key }) => key)).size).toBe(first.intents.length);
    expect(first.intents.map(({ key }) => key)).toEqual([
      JSON.stringify([
        'planning-units-v1',
        accountingScope.tenantId,
        accountingScope.repositoryId,
        accountingScope.sessionKey,
        'base',
      ]),
      JSON.stringify([
        'planning-units-v1',
        accountingScope.tenantId,
        accountingScope.repositoryId,
        accountingScope.sessionKey,
        'rewrite',
        'draft-2',
      ]),
      JSON.stringify([
        'planning-units-v1',
        accountingScope.tenantId,
        accountingScope.repositoryId,
        accountingScope.sessionKey,
        'terminal',
      ]),
    ]);
  });

  it('releases the full reservation on abandonment under the same terminal key as settlement', () => {
    const { history, chargeableRewrites, current } = createOwnedRevisionLifecycle();
    const binding = bindingForOwnedVersion(current);
    const { plan, evidence } = createPlanAndEvidence(binding);

    const settledTerminal = terminalFromVerifiedReceipt(binding, plan, evidence);
    expect(settledTerminal).toBeDefined();
    const settled = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites,
      terminal: settledTerminal!,
    });
    const abandoned = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites,
      terminal: { kind: 'abandoned', scope: accountingScope },
    });
    const abandonedReplay = adaptRewriteAccountingHistory({
      scope: accountingScope,
      interviewMinutes,
      versions: history.versions,
      chargeableRewrites,
      terminal: { kind: 'abandoned', scope: accountingScope },
    });

    expect(abandonedReplay).toEqual(abandoned);
    expect(abandoned.intents.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', 2],
      ['reserve', 1],
      ['release', 3],
    ]);
    expect(abandoned.intents.at(-1)?.key).toBe(settled.intents.at(-1)?.key);
  });
});

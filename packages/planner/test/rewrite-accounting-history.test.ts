import { describe, expect, it } from 'vitest';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import {
  reviseDraftFromAnswer,
  type AnswerDraftHistory,
  type AnswerDraftRevision,
} from '../src/answer-draft-revision.js';
import { adaptRewriteAccountingHistory } from '../src/rewrite-accounting-history.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session-a' };
const answerCommand = (() => {
  const command = parsePlannerCommand('/answer 1 add export');
  if (command.kind !== 'answer_text') throw new Error('Expected parsed answer text');
  return command;
})();

function initialHistory(): AnswerDraftHistory {
  const assembled = assembleDraftRegister({
    summary: 'Initial scope',
    statements: [{ id: 'search', statement: 'Search', source: 'interview', status: 'decided' }],
    assumptions: [],
    openQuestions: [],
  });
  const sealed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: 'Initial scope',
      requirements: assembled.requirements,
      items: [{ key: 'TASK-01', title: 'Search task', body: '', requirements: ['REQ-01'] }],
      assumptions: [],
      openQuestions: [],
    }),
  );
  return {
    sessionKey: scope.sessionKey,
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey: scope.sessionKey,
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function revise(previous: AnswerDraftHistory, n: number): AnswerDraftRevision {
  const answerRef = `answer-${n}`;
  return reviseDraftFromAnswer({
    previous,
    expectedPreviousVersion: previous.version,
    answer: { sessionKey: scope.sessionKey, ref: answerRef, command: answerCommand },
    revision: {
      summary: `Revision ${n}`,
      statements: [
        { id: 'search', statement: `Search revision ${n}`, source: answerRef, status: 'decided' },
      ],
      tasks: [{ key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search'] }],
      assumptions: [],
      openQuestions: [],
    },
  });
}

function explicit(history: AnswerDraftRevision) {
  return history.versions.slice(1).map(({ answerRef, answerFingerprint }) => {
    if (!answerRef || !answerFingerprint) throw new Error('Expected rewrite identity');
    return { answerRef, answerFingerprint };
  });
}

describe('adaptRewriteAccountingHistory', () => {
  it('quotes by interview duration and does not charge the initial draft as a rewrite', () => {
    const history = initialHistory();
    const result = adaptRewriteAccountingHistory({
      scope,
      interviewMinutes: 30,
      versions: history.versions,
      chargeableRewrites: [],
    });
    expect(result.quote).toEqual({ interviewMinutes: 30, planningUnits: 2 });
    expect(result.intents).toEqual([expect.objectContaining({ kind: 'reserve', units: 2 })]);
  });

  it('accounts for several committed revisions and converges duplicate answer delivery', () => {
    const first = revise(initialHistory(), 1);
    const replay = reviseDraftFromAnswer({
      previous: first,
      expectedPreviousVersion: first.version,
      answer: {
        sessionKey: scope.sessionKey,
        ref: 'answer-1',
        command: parsePlannerCommand('/answer 1 add export') as typeof answerCommand,
      },
      revision: {
        summary: 'Revision 1',
        statements: [
          { id: 'search', statement: 'Search revision 1', source: 'answer-1', status: 'decided' },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search'] }],
        assumptions: [],
        openQuestions: [],
      },
    });
    expect(replay).toEqual(first);
    const second = revise(first, 2);
    const delivered = explicit(second);
    const result = adaptRewriteAccountingHistory({
      scope,
      interviewMinutes: 31,
      versions: second.versions,
      chargeableRewrites: [...delivered, delivered[0]!],
    });
    expect(result.intents.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', 3],
      ['reserve', 1],
      ['reserve', 1],
    ]);
    expect(
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 31,
        versions: second.versions,
        chargeableRewrites: delivered,
      }),
    ).toEqual(result);
  });

  it('does not infer chargeability from a committed preview alone', () => {
    const revised = revise(initialHistory(), 1);
    const result = adaptRewriteAccountingHistory({
      scope,
      interviewMinutes: 15,
      versions: revised.versions,
      chargeableRewrites: [],
    });
    expect(result.intents.map(({ kind, units }) => [kind, units])).toEqual([['reserve', 1]]);
  });

  it('settles only the latest verified version and supports abandonment', () => {
    const second = revise(revise(initialHistory(), 1), 2);
    const chargeableRewrites = explicit(second);
    const receipt = {
      kind: 'receipt' as const,
      scope,
      draftVersion: 'draft-3',
      receiptId: 'receipt-3',
      verified: true,
    };
    const settled = adaptRewriteAccountingHistory({
      scope,
      interviewMinutes: 15,
      versions: second.versions,
      chargeableRewrites,
      terminal: receipt,
    });
    expect(settled.intents.at(-1)).toMatchObject({ kind: 'settle', units: 3 });
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: second.versions,
        chargeableRewrites,
        terminal: { ...receipt, draftVersion: 'draft-2' },
      }),
    ).toThrow(/latest draft/u);
    expect(
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: second.versions,
        chargeableRewrites,
        terminal: { kind: 'abandoned', scope },
      }).intents.at(-1),
    ).toMatchObject({ kind: 'release', units: 3 });
  });

  it('settles the latest committed draft when trailing rewrites are not chargeable', () => {
    const history = revise(revise(initialHistory(), 1), 2);
    const chargeableRewrites = explicit(history).slice(0, 1);
    const latestReceipt = {
      kind: 'receipt' as const,
      scope,
      draftVersion: 'draft-3',
      receiptId: 'receipt-3',
      verified: true,
    };

    expect(
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: history.versions,
        chargeableRewrites,
        terminal: latestReceipt,
      }).intents.at(-1),
    ).toMatchObject({ kind: 'settle', units: 2 });
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: history.versions,
        chargeableRewrites,
        terminal: { ...latestReceipt, draftVersion: 'draft-2' },
      }),
    ).toThrow(/latest draft/u);
  });

  it('settles the latest committed draft when no rewrites are chargeable', () => {
    const history = revise(initialHistory(), 1);
    const latestReceipt = {
      kind: 'receipt' as const,
      scope,
      draftVersion: 'draft-2',
      receiptId: 'receipt-2',
      verified: true,
    };

    expect(
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: history.versions,
        chargeableRewrites: [],
        terminal: latestReceipt,
      }).intents.at(-1),
    ).toMatchObject({ kind: 'settle', units: 1 });
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: history.versions,
        chargeableRewrites: [],
        terminal: { ...latestReceipt, draftVersion: 'draft-1' },
      }),
    ).toThrow(/latest draft/u);
  });

  it('rejects gaps, session mismatches, missing or conflicting identities and preview-only chargeability', () => {
    const second = revise(revise(initialHistory(), 1), 2);
    const chargeableRewrites = explicit(second);
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: [second.versions[0]!, second.versions[2]!],
        chargeableRewrites,
      }),
    ).toThrow(/sequence/u);
    expect(() =>
      adaptRewriteAccountingHistory({
        scope: { ...scope, sessionKey: 'elsewhere' },
        interviewMinutes: 15,
        versions: second.versions,
        chargeableRewrites,
      }),
    ).toThrow(/session/u);
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: second.versions,
        chargeableRewrites: [{ ...chargeableRewrites[0]!, answerFingerprint: 'different' }],
      }),
    ).toThrow(/conflicting|match/u);
    expect(() =>
      adaptRewriteAccountingHistory({
        scope,
        interviewMinutes: 15,
        versions: second.versions,
        chargeableRewrites: [
          chargeableRewrites[0]!,
          { ...chargeableRewrites[0]!, answerFingerprint: 'different' },
        ],
      }),
    ).toThrow(/Conflicting/u);
  });
});

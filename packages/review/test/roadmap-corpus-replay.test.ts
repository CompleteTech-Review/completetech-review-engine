import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  runArchitectureRoadmapSmoke,
  type SmokeInput,
} from '../src/architecture-roadmap-workflow-smoke.js';

const committedGraph: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-architecture-roadmap-v1.json', import.meta.url),
    'utf8',
  ),
);

const projectRecordSchema = z.strictObject({
  id: z.string().min(1),
  changeId: z.string().min(1),
  kind: z.enum(['issue', 'roadmap']),
  text: z.string().min(1),
});

const joinedEntrySchema = z.strictObject({
  specialist: z.enum(['arch-guard', 'spec-trace']),
  evidenceIds: z.array(z.string().min(1)),
  summary: z.string().min(1),
});

const ledgerRecordSchema = z.strictObject({
  nodeId: z.string().min(1),
  status: z.enum(['succeeded', 'failed']),
});

const corpusCaseSchema = z.strictObject({
  id: z.string().min(1),
  category: z.enum([
    'identical-text-unrelated',
    'issue-roadmap-pair',
    'corrected-revision',
    'missing-linkage',
    'failed-branch',
  ]),
  simulateFailure: z.enum(['arch-guard', 'spec-trace']).optional(),
  change: z.strictObject({
    id: z.string().min(1),
    description: z.string().min(1),
  }),
  projectRecords: z.array(projectRecordSchema).min(1),
  expected: z.strictObject({
    outcome: z.enum(['completed', 'failed']),
    evidenceIds: z.array(z.string().min(1)),
    ledger: z.array(ledgerRecordSchema).min(1),
    prevented: z.array(z.string().min(1)),
    invokedSpecialists: z.array(z.enum(['arch-guard', 'spec-trace'])),
    joined: z.array(joinedEntrySchema).nullable(),
  }),
});

const corpusSchema = z.strictObject({
  schemaVersion: z.literal(1),
  corpusId: z.literal('roadmap-corpus-replay-v1'),
  graphPath: z.literal('docs/examples/workflow-architecture-roadmap-v1.json'),
  cases: z.array(corpusCaseSchema).min(1),
});

type CorpusCase = z.infer<typeof corpusCaseSchema>;
type ExpectedLabel = CorpusCase['expected'];
type SmokeResult = Awaited<ReturnType<typeof runArchitectureRoadmapSmoke>>;
type SpecialistInput = { change: SmokeInput['change']; evidence: SmokeInput['projectRecords'] };

const corpus = corpusSchema.parse(
  JSON.parse(
    readFileSync(
      new URL('../../../fixtures/evaluation/roadmap-corpus-replay-v1/corpus.json', import.meta.url),
      'utf8',
    ),
  ),
);

const deriveArchGuard = (input: SpecialistInput) => {
  const ids = input.evidence.map((item) => `${item.id}:${item.kind}`).join(', ');
  return {
    summary: `arch-guard | ${input.change.id} | ${input.change.description} | evidence: ${ids}`,
  };
};

const deriveSpecTrace = (input: SpecialistInput) => {
  const entries = input.evidence.map((item) => `${item.id}[${item.kind}]=${item.text}`).join(' ; ');
  return {
    summary: `spec-trace | ${input.change.id} | ${entries}`,
  };
};

const sortLedger = (records: Array<{ nodeId: string; status: 'succeeded' | 'failed' }>) =>
  [...records].sort((a, b) => a.nodeId.localeCompare(b.nodeId));

const evaluateAgainstLabel = (
  result: SmokeResult,
  label: ExpectedLabel,
  observedEvidenceIds: string[],
  invokedSpecialists: string[],
) => {
  const mismatches: string[] = [];

  if (result.outcome !== label.outcome) {
    mismatches.push(`outcome: expected ${label.outcome}, got ${result.outcome}`);
  }
  if (JSON.stringify(observedEvidenceIds) !== JSON.stringify(label.evidenceIds)) {
    mismatches.push(
      `evidenceIds: expected ${JSON.stringify(label.evidenceIds)}, got ${JSON.stringify(observedEvidenceIds)}`,
    );
  }
  if (
    JSON.stringify(sortLedger(result.ledger.records)) !== JSON.stringify(sortLedger(label.ledger))
  ) {
    mismatches.push(
      `ledger: expected ${JSON.stringify(sortLedger(label.ledger))}, got ${JSON.stringify(sortLedger(result.ledger.records))}`,
    );
  }
  if (JSON.stringify(result.graph.prevented) !== JSON.stringify(label.prevented)) {
    mismatches.push(
      `prevented: expected ${JSON.stringify(label.prevented)}, got ${JSON.stringify(result.graph.prevented)}`,
    );
  }
  const sortedInvoked = [...invokedSpecialists].sort();
  const sortedExpectedInvoked = [...label.invokedSpecialists].sort();
  if (JSON.stringify(sortedInvoked) !== JSON.stringify(sortedExpectedInvoked)) {
    mismatches.push(
      `invokedSpecialists: expected ${JSON.stringify(sortedExpectedInvoked)}, got ${JSON.stringify(sortedInvoked)}`,
    );
  }
  const actualJoined = result.joined ?? null;
  if (JSON.stringify(actualJoined) !== JSON.stringify(label.joined)) {
    mismatches.push(
      `joined: expected ${JSON.stringify(label.joined)}, got ${JSON.stringify(actualJoined)}`,
    );
  }

  return { matched: mismatches.length === 0, mismatches };
};

const runCase = async (
  item: CorpusCase,
  firstToComplete: 'arch-guard' | 'spec-trace' = 'arch-guard',
) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const invokedSpecialists: Array<'arch-guard' | 'spec-trace'> = [];
  let observedEvidenceIds: string[] = [];

  const makeHandler = (
    nodeId: 'arch-guard' | 'spec-trace',
    derive: (input: SpecialistInput) => { summary: string },
  ) =>
    vi.fn(async (input: SpecialistInput) => {
      invokedSpecialists.push(nodeId);
      if (observedEvidenceIds.length === 0) {
        observedEvidenceIds = input.evidence.map((record) => record.id);
      } else {
        expect(input.evidence.map((record) => record.id)).toEqual(observedEvidenceIds);
      }
      if (nodeId === firstToComplete) {
        release();
      } else {
        await gate;
      }
      if (item.simulateFailure === nodeId) {
        throw new Error(`simulated failure in ${nodeId}`);
      }
      return derive(input);
    });

  const result = await runArchitectureRoadmapSmoke(
    {
      document: committedGraph,
      change: item.change,
      projectRecords: item.projectRecords,
    },
    {
      archGuard: makeHandler('arch-guard', deriveArchGuard),
      specTrace: makeHandler('spec-trace', deriveSpecTrace),
    },
  );

  return { result, observedEvidenceIds, invokedSpecialists };
};

describe('roadmap corpus replay evaluation', () => {
  it('loads a valid versioned corpus covering all required scenarios', () => {
    const ids = corpus.cases.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    const categories = new Set(corpus.cases.map((item) => item.category));
    expect(categories).toEqual(
      new Set([
        'identical-text-unrelated',
        'issue-roadmap-pair',
        'corrected-revision',
        'missing-linkage',
        'failed-branch',
      ]),
    );
  });

  for (const item of corpus.cases) {
    if (item.expected.outcome === 'completed') {
      it(`matches joined assessment and ledger for ${item.id} in both completion orders`, async () => {
        const forward = await runCase(item, 'arch-guard');
        const reversed = await runCase(item, 'spec-trace');

        expect(forward.result.trace).toEqual([
          'start',
          'project-evidence',
          'parallel',
          'arch-guard',
          'spec-trace',
          'join',
          'finish',
        ]);
        expect(reversed.result.trace).toEqual([
          'start',
          'project-evidence',
          'parallel',
          'spec-trace',
          'arch-guard',
          'join',
          'finish',
        ]);

        const forwardScore = evaluateAgainstLabel(
          forward.result,
          item.expected,
          forward.observedEvidenceIds,
          forward.invokedSpecialists,
        );
        const reversedScore = evaluateAgainstLabel(
          reversed.result,
          item.expected,
          reversed.observedEvidenceIds,
          reversed.invokedSpecialists,
        );

        expect(forwardScore).toEqual({ matched: true, mismatches: [] });
        expect(reversedScore).toEqual({ matched: true, mismatches: [] });

        expect(reversed.result.joined).toEqual(forward.result.joined);
        expect(reversed.result.ledger.key).toBe(forward.result.ledger.key);
        expect(reversed.result.ledger.version).toBe(forward.result.ledger.version);
        expect(reversed.result.ledger.contentDigest).toBe(forward.result.ledger.contentDigest);
        expect(sortLedger(reversed.result.ledger.records)).toEqual(
          sortLedger(forward.result.ledger.records),
        );
        expect(reversed.result.graph.completed).toEqual(forward.result.graph.completed);
        expect(reversed.result.graph.prevented).toEqual(forward.result.graph.prevented);
      });
    } else {
      it(`matches expected failure ledger and prevented nodes for ${item.id}`, async () => {
        const run = await runCase(item, 'arch-guard');
        const score = evaluateAgainstLabel(
          run.result,
          item.expected,
          run.observedEvidenceIds,
          run.invokedSpecialists,
        );
        expect(score).toEqual({ matched: true, mismatches: [] });
        expect(run.result.joined).toBeUndefined();
      });
    }
  }

  it('keeps unrelated records with identical text separate', async () => {
    const caseA = corpus.cases.find((item) => item.id === 'identical-text-change-a')!;
    const caseB = corpus.cases.find((item) => item.id === 'identical-text-change-b')!;
    const runA = await runCase(caseA, 'arch-guard');
    const runB = await runCase(caseB, 'arch-guard');

    expect(runA.observedEvidenceIds).toEqual(['alpha-issue-1']);
    expect(runB.observedEvidenceIds).toEqual(['beta-issue-1', 'beta-roadmap-1']);
    expect(runA.result.joined).not.toEqual(runB.result.joined);
  });

  it('detects a miss when a label is deliberately misattributed', async () => {
    const caseA = corpus.cases.find((item) => item.id === 'identical-text-change-a')!;
    const caseB = corpus.cases.find((item) => item.id === 'identical-text-change-b')!;
    const pair = corpus.cases.find((item) => item.id === 'issue-roadmap-pair')!;
    const failedArch = corpus.cases.find((item) => item.id === 'failed-arch-guard')!;

    const runA = await runCase(caseA, 'arch-guard');
    const swappedLabel = evaluateAgainstLabel(
      runA.result,
      caseB.expected,
      runA.observedEvidenceIds,
      runA.invokedSpecialists,
    );
    expect(swappedLabel.matched).toBe(false);
    expect(swappedLabel.mismatches.length).toBeGreaterThan(0);

    const runPair = await runCase(pair, 'arch-guard');
    const reorderedLabel: ExpectedLabel = {
      ...pair.expected,
      evidenceIds: [...pair.expected.evidenceIds].reverse(),
      joined: pair.expected.joined!.map((entry) => ({
        ...entry,
        evidenceIds: [...entry.evidenceIds].reverse(),
      })),
    };
    const reorderedScore = evaluateAgainstLabel(
      runPair.result,
      reorderedLabel,
      runPair.observedEvidenceIds,
      runPair.invokedSpecialists,
    );
    expect(reorderedScore.matched).toBe(false);
    expect(reorderedScore.mismatches.some((entry) => entry.startsWith('evidenceIds:'))).toBe(true);
    expect(reorderedScore.mismatches.some((entry) => entry.startsWith('joined:'))).toBe(true);

    const runFailed = await runCase(failedArch, 'arch-guard');
    const mislabeledOutcome: ExpectedLabel = {
      ...failedArch.expected,
      outcome: 'completed',
      ledger: failedArch.expected.ledger.map((record) =>
        record.nodeId === 'arch-guard' ? { ...record, status: 'succeeded' } : record,
      ),
    };
    const ledgerMiss = evaluateAgainstLabel(
      runFailed.result,
      mislabeledOutcome,
      runFailed.observedEvidenceIds,
      runFailed.invokedSpecialists,
    );
    expect(ledgerMiss.matched).toBe(false);
    expect(ledgerMiss.mismatches.some((entry) => entry.startsWith('outcome:'))).toBe(true);
    expect(ledgerMiss.mismatches.some((entry) => entry.startsWith('ledger:'))).toBe(true);
  });
});

import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import { evaluationDocumentDigest, type TenantDatabase } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';

const state = vi.hoisted(() => ({
  runs: new Map<string, unknown>(),
  begin: vi.fn(),
  finish: vi.fn(),
  failBegin: false,
  failFinish: false,
}));
vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => ({ begin: state.begin, finish: state.finish }),
}));
import { runRecordedEvaluation } from '../src/recorded-run.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
const configuration = {
  mode: 'recorded-reference-v1' as const,
  agent: 'agent',
  agentVersion: 'v1',
  preset: 'preset',
  presetVersion: 'v1',
  model: 'model',
  modelVersion: 'v1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};
const runtimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
  nodeVersion: process.version,
  executableDigest: digest('runner'),
};

async function syntheticRequest() {
  const item = {
    id: 'case',
    caseDigest: digest('case'),
    baseDigest: digest('base'),
    headDigest: digest('head'),
    diffDigest: digest('diff'),
    repository: 'synthetic/synthetic-review-example' as const,
    path: 'example.ts',
    headContent: 'export const benignMarker = "private input text";',
    expected: [],
  };
  const corpus: LoadedEvaluationCorpus = {
    id: 'corpus',
    revision: 'v1',
    cases: [item],
    provenance: {
      id: 'corpus',
      revision: 'v1',
      format: 'companion-v1+exact-matchers/v1',
      manifestDigest: digest('manifest'),
      cases: [
        {
          id: item.id,
          caseDigest: item.caseDigest,
          baseDigest: item.baseDigest,
          headDigest: item.headDigest,
          diffDigest: item.diffDigest,
          expectedFindings: 0,
        },
      ],
    },
  };
  const result = await runMockReview({
    tenantId,
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path: item.path, content: item.headContent }],
  });
  return {
    tenantId,
    runId: randomUUID(),
    corpus,
    configuration,
    runtimeProvenance,
    records: [
      {
        caseId: item.id,
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        corpusDigest: evaluationDocumentDigest(corpus.provenance),
        configurationDigest: evaluationDocumentDigest(configuration),
        result,
        publication: composeConsolidatedReview(result),
        elapsedMs: 3,
      },
    ],
  };
}

const db = {} as TenantDatabase;

describe('recorded replay input errors', () => {
  beforeEach(() => {
    state.runs.clear();
    state.failBegin = false;
    state.failFinish = false;
    state.begin.mockReset().mockImplementation(async (request) => {
      if (state.failBegin) throw Error('private begin outage');
      const key = `${request.tenantId}:${request.runId}`;
      const old = state.runs.get(key);
      if (old) return { kind: 'replayed', receipt: old };
      return { kind: 'claimed', epoch: '1' };
    });
    state.finish.mockReset().mockImplementation(async (request) => {
      if (state.failFinish) throw Error('private finish outage');
      const receipt = {
        outcome: request.outcome,
        results: request.results,
        configurationDigest: evaluationDocumentDigest(configuration),
        evidenceDigest: evaluationDocumentDigest({
          outcome: request.outcome,
          results: request.results,
        }),
      };
      state.runs.set(`${request.tenantId}:${request.runId}`, receipt);
      return receipt;
    });
  });

  it.each(['case digest', 'head', 'configuration binding', 'publication', 'tenant'])(
    'maps malformed %s to invalid_input before claiming, without leaking input',
    async (field) => {
      const request = await syntheticRequest();
      const record = request.records[0]!;
      if (field === 'case digest') request.records[0] = { ...record, caseDigest: digest('wrong') };
      if (field === 'head') request.records[0] = { ...record, headDigest: digest('wrong') };
      if (field === 'configuration binding')
        request.records[0] = { ...record, configurationDigest: digest('wrong') };
      if (field === 'publication')
        request.records[0] = {
          ...record,
          publication: {
            ...record.publication,
            summary: {} as typeof record.publication.summary,
          },
        };
      if (field === 'tenant')
        request.records[0] = { ...record, result: { ...record.result, tenantId: randomUUID() } };
      const pending = runRecordedEvaluation(request, db);
      await expect(pending).rejects.toMatchObject({ reason: 'invalid_input' });
      await expect(pending).rejects.not.toThrow('private input text');
      expect(state.begin).not.toHaveBeenCalled();
      expect(state.finish).not.toHaveBeenCalled();
    },
  );

  it('keeps begin and finish outages unavailable and allows a valid retry', async () => {
    const request = await syntheticRequest();
    state.failBegin = true;
    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    state.failBegin = false;
    state.failFinish = true;
    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    state.failFinish = false;
    const receipt = await runRecordedEvaluation(request, db);
    expect(receipt.outcome.status).toBe('completed');
  });
});

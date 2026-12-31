import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { auditRecordedInlineNoiseBudget } from '../src/recorded-noise-budget-audit.js';
import type { RecordedEvaluationOutput } from '../src/recorded-replay.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const cases: LoadedEvaluationCase[] = ['first', 'second'].map((id) => ({
  id,
  caseDigest: hash(id),
  baseDigest: hash('base'),
  headDigest: hash('head-' + id),
  diffDigest: hash('diff-' + id),
  repository: 'synthetic/synthetic-review-example',
  path: 'src/example.tsx',
  headContent: 'eval(input);',
  expected: [],
}));
const corpus: LoadedEvaluationCorpus = {
  id: 'budget',
  revision: 'v1',
  cases,
  provenance: {
    id: 'budget',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: 0,
    })),
  },
};
const configuration: EvaluationConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synthetic',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};

async function record(
  item: LoadedEvaluationCase,
  maxInlineComments: number,
): Promise<RecordedEvaluationOutput> {
  const { path, headContent: content } = item;
  const base = await runMockReview({
    tenantId: '10000000-0000-4000-8000-000000000001',
    repository: item.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(item.headDigest),
    files: [{ path, content }],
  });
  const result = {
    ...base,
    policy: { ...base.policy, values: { ...base.policy.values, maxInlineComments } },
    findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
  };
  const publication = composeConsolidatedReview(result, {
    snapshot: {
      owner: 'synthetic',
      repo: 'synthetic-review-example',
      pullNumber: 1,
      headSha: result.headSha,
      files: [
        {
          filename: path,
          status: 'added',
          content,
          additions: 1,
          deletions: 0,
          changes: 1,
          sha: createHash('sha1').update(`blob ${content.length}\0${content}`).digest('hex'),
        },
      ],
      diff: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,1 @@\n+${content}\n\\ No newline at end of file\n`,
    },
    ranges: [{ findingIndex: 0, side: 'RIGHT' }],
  });
  return {
    caseId: item.id,
    caseDigest: item.caseDigest,
    headDigest: item.headDigest,
    corpusDigest: evaluationDocumentDigest(corpus.provenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    result,
    publication,
    elapsedMs: 1,
  };
}

const audit = (records: RecordedEvaluationOutput[]) =>
  auditRecordedInlineNoiseBudget(corpus, configuration, records);

describe('recorded budget source consistency', () => {
  let first: RecordedEvaluationOutput;
  let second: RecordedEvaluationOutput;
  beforeAll(async () => {
    first = await record(cases[0]!, 1);
    second = await record(cases[1]!, 3);
  });

  it('ignores a custom map that swaps publications with equal comment counts', () => {
    const records = [first, second];
    const swapped = [
      { ...first, publication: second.publication },
      { ...second, publication: first.publication },
    ];
    const map = vi.fn(swapped.map.bind(swapped));
    Object.defineProperty(records, 'map', { value: map });
    const report = audit(records);
    expect(report.totals).toMatchObject({ inlineComments: 2, configuredCap: 4 });
    expect(report.cases).toMatchObject([
      { caseId: 'first', inlineComments: 1, configuredCap: 1, capReached: true },
      { caseId: 'second', inlineComments: 1, configuredCap: 3, capReached: false },
    ]);
    expect(map).not.toHaveBeenCalled();
  });

  it('reads a changing array entry once and never reports the fabricated cap', () => {
    const records = [first, second];
    const fabricated = structuredClone(first);
    Object.assign(fabricated.publication.noiseBudget, { maxInlineComments: 99 });
    const read = vi.fn(() => fabricated).mockReturnValueOnce(first);
    Object.defineProperty(records, 0, { get: read });
    const report = audit(records);
    expect(report.cases.map((row) => row.configuredCap)).toEqual([1, 3]);
    expect(report.totals.configuredCap).toBe(4);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('captures the publication once even when its wrapper changes', () => {
    const read = vi.fn(() => second.publication).mockReturnValueOnce(first.publication);
    const changing = {
      ...first,
      get publication() {
        return read();
      },
    };
    expect(audit([changing, second])).toEqual(audit([first, second]));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('detaches the first publication before accessing the next record', () => {
    const copy = structuredClone(first);
    const records = [copy, second];
    Object.defineProperty(records, 1, {
      get() {
        Object.assign(copy.publication.noiseBudget, { maxInlineComments: 99 });
        return second;
      },
    });
    expect(audit(records)).toEqual(audit([first, second]));
  });

  it('rejects duplicate identities and a cap that disagrees with policy', () => {
    expect(() => audit([first, first])).toThrow('Recorded evaluation invalid input');
    const altered = structuredClone(second);
    Object.assign(altered.publication.noiseBudget, { maxInlineComments: 99 });
    expect(() => audit([first, altered])).toThrow('Recorded evaluation invalid input');
  });

  it('preserves zero budget and corpus order for reordered recordings', async () => {
    const zero = await record(cases[1]!, 0);
    const report = audit([zero, first]);
    expect(report).toEqual(audit([first, zero]));
    expect(report.cases).toMatchObject([
      { caseId: 'first', configuredCap: 1, inlineComments: 1 },
      {
        caseId: 'second',
        configuredCap: 0,
        status: 'zero_budget',
        inlineComments: 0,
        summaryOnlyOccurrences: 1,
        capReached: true,
      },
    ]);
  });

  it('rejects an oversized recording before reading entries, even with a matching case count', () => {
    const many = Array.from({ length: 33 }, () => first);
    const get = vi.fn(() => first);
    Object.defineProperty(many, 0, { get });
    const oversized = {
      ...corpus,
      cases: Array.from({ length: 33 }, () => cases[0]!),
      provenance: {
        ...corpus.provenance,
        cases: Array.from({ length: 33 }, () => corpus.provenance.cases[0]!),
      },
    };
    expect(() => auditRecordedInlineNoiseBudget(oversized, configuration, many)).toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it('rejects nested accessors before cloning or reading them', () => {
    const copy = structuredClone(second);
    const get = vi.fn(() => 3);
    Object.defineProperty(copy.publication.noiseBudget, 'maxInlineComments', { get });
    expect(() => audit([first, copy])).toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it('applies the byte limit to each evidence pair independently', () => {
    function padded(input: RecordedEvaluationOutput, bytes: number) {
      const result = { ...input.result, padding: '' };
      const size = Buffer.byteLength(JSON.stringify({ result, publication: input.publication }));
      result.padding = 'x'.repeat(bytes - size);
      return { ...input, result };
    }
    const limit = 131072;
    expect(audit([padded(first, limit), padded(second, limit)])).toEqual(audit([first, second]));
    expect(() => audit([first, padded(second, limit + 1)])).toThrow();
  });
});

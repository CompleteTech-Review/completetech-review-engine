import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@ctr/core';
import { evaluationDocumentDigest as digest, type EvaluationReceipt } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import {
  evaluateManifestInventoryDelta,
  type ManifestInventoryInput,
} from '../src/manifest-inventory-delta.js';
import { evaluateManifestRegressionMatrix } from '../src/manifest-regression-matrix.js';
import { replayRecordedEvaluation } from '../src/recorded-replay.js';

const keys = AGENT_CATALOG.map(({ key }) => key);
const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;

// Synthetic content pins stand in for checksums from the trusted source.
function contentDigest(key: string, version: string) {
  return digest({ key, version, scope: 'synthetic review', workflow: 'mock' });
}

function inventory(changed: readonly string[] = []) {
  return keys.map((key) => {
    const version = changed.includes(key) ? 'manifest-2' : 'manifest-1';
    return {
      key,
      agentId: key,
      version,
      agentVersion: 'release-1',
      provenanceDigest: contentDigest(key, version),
    };
  });
}

const pin = {
  id: 'blocker',
  caseDigest: digest('blocker'),
  baseDigest: digest('base'),
  headDigest: digest('head'),
  diffDigest: digest('diff'),
};
const example: LoadedEvaluationCase = {
  ...pin,
  repository: 'synthetic/synthetic-review-example',
  path: 'src/example.ts',
  headContent: 'eval(input);',
  expected: [
    {
      file: 'src/example.ts',
      severity: 'blocker',
      title: 'Avoid eval() on untrusted input',
      line: 1,
    },
  ],
};
const corpus: LoadedEvaluationCorpus = {
  id: 'inventory',
  revision: '1',
  cases: [example],
  provenance: {
    id: 'inventory',
    revision: '1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: digest('inventory-corpus'),
    cases: [{ ...pin, expectedFindings: 1 }],
  },
};

// The second recording adds a false positive for a missing adjacent test.
async function record(includeTest: boolean) {
  const files = [{ path: example.path, content: example.headContent }];
  if (includeTest) files.push({ path: 'src/example.test.ts', content: '' });
  const result = await runMockReview({
    tenantId: '00000000-0000-4000-8000-000000000001',
    repository: example.repository,
    pullRequestNumber: 1,
    headSha: evaluationHeadSha(pin.headDigest),
    files,
  });
  return { result, publication: composeConsolidatedReview(result) };
}

let passing: Awaited<ReturnType<typeof record>>;
let regressed: Awaited<ReturnType<typeof record>>;
beforeAll(async () => {
  passing = await record(true);
  regressed = await record(false);
});

function receipt(agent: string, run: string, recording: typeof passing): EvaluationReceipt {
  const configuration = {
    mode: 'recorded-reference-v1',
    agent,
    agentVersion: 'release-1',
    preset: 'standard',
    presetVersion: '1',
    model: 'mock',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  } as const;
  const corpusDigest = digest(corpus.provenance);
  const configurationDigest = digest(configuration);
  const replay = replayRecordedEvaluation(corpus, configuration, [
    {
      caseId: pin.id,
      caseDigest: pin.caseDigest,
      headDigest: pin.headDigest,
      corpusDigest,
      configurationDigest,
      ...recording,
      elapsedMs: 1,
    },
  ]);
  return {
    runId: `00000000-0000-4000-8000-${digest([agent, run]).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    replayed: false,
    corpusDigest,
    configurationDigest,
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: process.version,
      executableDigest: digest('runner'),
    },
    ...replay,
    evidenceDigest: digest(replay),
  };
}

function evidence(agents: readonly string[], recording = passing) {
  const evaluations = agents.map((key) => ({
    key,
    baseline: receipt(key, 'before', passing),
    candidate: receipt(key, 'after', recording),
  }));
  return {
    conformance: agents.map((key) => ({ key, version: 'manifest-2', passed: true })),
    evaluations,
    bindings: evaluations.map(({ key, baseline, candidate }) => ({
      key,
      agentId: key,
      baselineVersion: 'manifest-1',
      candidateVersion: 'manifest-2',
      baselineAgentVersion: 'release-1',
      candidateAgentVersion: 'release-1',
      baselineProvenanceDigest: contentDigest(key, 'manifest-1'),
      candidateProvenanceDigest: contentDigest(key, 'manifest-2'),
      baselineReceiptDigest: digest(baseline),
      candidateReceiptDigest: digest(candidate),
    })),
    policy,
  };
}

describe('manifest inventory delta', () => {
  it('does not let a partial change list or partial evidence hide a second revision', () => {
    const input = {
      baseline: inventory(),
      candidate: inventory(['ship-ready', 'access-first']),
      ...evidence(['access-first']),
      changedKeys: [
        {
          key: 'access-first',
          agentId: 'access-first',
          baselineVersion: 'manifest-1',
          candidateVersion: 'manifest-2',
        },
      ],
      candidates: inventory(['access-first']).filter((row) => row.key === 'access-first'),
    };
    expect(evaluateManifestRegressionMatrix(input).status).toBe('passed');
    expect(evaluateManifestInventoryDelta(input)).toMatchObject({
      status: 'failed',
      entries: [
        { key: 'access-first', status: 'passed' },
        { key: 'ship-ready', status: 'missing_evidence' },
      ],
    });
  });

  it('derives all 30 changes in catalog order independent of inventory and evidence order', () => {
    const input = { baseline: inventory(), candidate: inventory(keys), ...evidence(keys) };
    const result = evaluateManifestInventoryDelta(input);
    expect(result.status).toBe('passed');
    expect(result.inventory).toHaveLength(30);
    expect(result.changedKeys).toEqual(
      keys.map((key) => ({
        key,
        agentId: key,
        baselineVersion: 'manifest-1',
        candidateVersion: 'manifest-2',
      })),
    );
    expect(result.entries.map((entry) => entry.key)).toEqual(keys.toSorted());
    expect(
      evaluateManifestInventoryDelta({
        ...input,
        baseline: input.baseline.toReversed(),
        candidate: [...input.candidate.slice(7), ...input.candidate.slice(0, 7)],
        conformance: input.conformance.toReversed(),
        bindings: input.bindings.toReversed(),
        evaluations: [...input.evaluations.slice(4), ...input.evaluations.slice(0, 4)],
      }),
    ).toEqual(result);
  });

  it('retains both identities for unchanged rows without claiming a matrix pass', () => {
    const baseline = inventory();
    const candidate = inventory();
    const result = evaluateManifestInventoryDelta({
      baseline,
      candidate: candidate.toReversed(),
      ...evidence([]),
    });
    expect(result).toEqual({
      status: 'unchanged',
      changedKeys: [],
      entries: [],
      inventory: baseline.map((row, index) => ({ baseline: row, candidate: candidate[index] })),
    });
    baseline[0]!.agentId = 'mutated';
    candidate[0]!.version = 'mutated';
    expect(result.inventory[0]).toEqual({ baseline: inventory()[0], candidate: inventory()[0] });
    expect(
      evaluateManifestInventoryDelta({
        baseline: inventory(),
        candidate: inventory(),
        ...evidence(['spec-trace']),
      }).status,
    ).toBe('failed');
  });

  it.each(['baseline', 'candidate'] as const)(
    'rejects incomplete, ambiguous or malformed %s inventories',
    (side) => {
      const rows = inventory();
      const first = rows[0]!;
      const rest = rows.slice(1);
      const sparse = rows.slice();
      delete sparse[1];
      for (const bad of [
        rest,
        [...rows, first],
        [rows[1]!, ...rest],
        sparse,
        [{ ...first, key: 'unknown', agentId: 'unknown' }, ...rest],
        [{ ...first, agentId: rows[1]!.key }, ...rest],
        [{ ...first, version: ' invalid' }, ...rest],
        [{ ...first, agentVersion: '' }, ...rest],
        [{ ...first, provenanceDigest: 'g'.repeat(64) }, ...rest],
        [{ ...first, provenanceDigest: digest('other content') }, ...rest],
      ]) {
        const input = {
          baseline: inventory(),
          candidate: inventory(),
          ...evidence([]),
          [side]: bad,
        };
        expect(evaluateManifestInventoryDelta(input)).toEqual({
          status: 'invalid_inventory',
          inventory: [],
          changedKeys: [],
          entries: [],
        });
      }
    },
  );

  it('rejects a non-data inventory without reading it or consulting evidence', () => {
    const candidate = inventory();
    let reads = 0;
    Object.defineProperty(candidate[0], 'version', {
      get() {
        reads++;
        return 'manifest-1';
      },
    });
    const input = {
      baseline: inventory(),
      candidate,
      ...evidence([]),
      get evaluations() {
        reads++;
        return [];
      },
    };
    expect(evaluateManifestInventoryDelta(input).status).toBe('invalid_inventory');
    expect(reads).toBe(0);
  });

  it('rejects a consistent remapping on both sides and a conflict outside the changed keys', () => {
    const remapped = inventory().map((row, i) => ({
      ...row,
      agentId: keys[(i + 1) % keys.length]!,
    }));
    expect(
      evaluateManifestInventoryDelta({
        baseline: remapped,
        candidate: structuredClone(remapped),
        ...evidence([]),
      }).status,
    ).toBe('invalid_inventory');
    const candidate = inventory(['spec-trace']);
    candidate.at(-1)!.provenanceDigest = digest('replacement');
    expect(
      evaluateManifestInventoryDelta({
        baseline: inventory(),
        candidate,
        ...evidence(['spec-trace']),
      }).status,
    ).toBe('invalid_inventory');
  });

  it('gates revision changes even with equal releases and content digests', () => {
    const candidate = inventory(['spec-trace']);
    candidate[0]!.provenanceDigest = inventory()[0]!.provenanceDigest;
    expect(
      evaluateManifestInventoryDelta({ baseline: inventory(), candidate, ...evidence([]) }),
    ).toMatchObject({
      status: 'failed',
      entries: [{ key: 'spec-trace', status: 'missing_evidence' }],
    });
  });

  it('does not silently skip an agent release change under a stable manifest', () => {
    const candidate = inventory();
    candidate[0]!.agentVersion = 'release-2';
    expect(
      evaluateManifestInventoryDelta({ baseline: inventory(), candidate, ...evidence([]) }),
    ).toMatchObject({
      status: 'failed',
      entries: [{ key: 'spec-trace', status: 'missing_evidence' }],
    });
  });

  it('uses the supplied policy for recorded scores without overriding failed conformance', () => {
    const input = {
      baseline: inventory(),
      candidate: inventory(['spec-trace']),
      ...evidence(['spec-trace'], regressed),
    };
    const pair = input.evaluations[0]!;
    expect(pair.baseline.outcome.metrics?.precision).toBe(1);
    expect(pair.candidate.outcome.metrics?.precision).toBe(0.5);
    expect(evaluateManifestInventoryDelta(input)).toMatchObject({
      status: 'failed',
      entries: [{ status: 'regressed', comparison: { policy } }],
    });
    const relaxed = { ...input, policy: { ...policy, maxPrecisionDecline: 0.5 } };
    expect(evaluateManifestInventoryDelta(relaxed).status).toBe('passed');
    relaxed.conformance[0]!.passed = false;
    expect(evaluateManifestInventoryDelta(relaxed)).toMatchObject({
      status: 'failed',
      entries: [{ status: 'conformance_failed' }],
    });
  });

  it('keeps unrelated evidence, incompatible pairs and reused runs from passing', () => {
    const input = {
      baseline: inventory(),
      candidate: inventory(['spec-trace']),
      ...evidence(['spec-trace']),
    };
    const extra = { key: 'ship-ready', version: 'manifest-1', passed: true };
    expect(
      evaluateManifestInventoryDelta({ ...input, conformance: [...input.conformance, extra] })
        .status,
    ).toBe('failed');
    const pair = input.evaluations[0]!;
    const binding = input.bindings[0]!;
    for (const [candidate, status] of [
      [{ ...pair.candidate, corpusDigest: digest('other-corpus') }, 'not_comparable'],
      [pair.baseline, 'missing_evidence'],
    ] as const) {
      expect(
        evaluateManifestInventoryDelta({
          ...input,
          evaluations: [{ ...pair, candidate }],
          bindings: [{ ...binding, candidateReceiptDigest: digest(candidate) }],
        }),
      ).toMatchObject({ status: 'failed', entries: [{ status }] });
    }
  });

  it('requires independent release, provenance and receipt bindings and an explicit policy', () => {
    const input = {
      baseline: inventory(),
      candidate: inventory(['spec-trace']),
      ...evidence(['spec-trace']),
    };
    expect(evaluateManifestInventoryDelta(input).status).toBe('passed');
    for (const side of ['baseline', 'candidate'] as const) {
      for (const change of [
        { agentVersion: 'different' },
        { provenanceDigest: digest('different') },
      ]) {
        const rows = input[side].slice();
        rows[0] = { ...rows[0]!, ...change };
        expect(evaluateManifestInventoryDelta({ ...input, [side]: rows }).status).toBe('failed');
      }
    }
    const binding = input.bindings[0]!;
    for (const bindings of [
      [],
      [binding, binding],
      [{ ...binding, candidateReceiptDigest: digest('wrong') }],
    ]) {
      expect(evaluateManifestInventoryDelta({ ...input, bindings }).status).toBe('failed');
    }
    const missing = { ...input, policy: undefined } as unknown as ManifestInventoryInput;
    expect(evaluateManifestInventoryDelta(missing).status).toBe('failed');
  });
});

import { describe, expect, it } from 'vitest';
import { assessScaleArchitectBrokerObservations as assess } from '../src/scale-broker-observations.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const makeFinding = (id = 'finding-1') => ({
  id,
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
});
const brokerScope = (namespace = 'orders', name = 'queue-a') => ({
  broker: 'rabbit',
  queue: { namespace, name },
});
const makeObservation = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(),
  diagnosticId: 'consumer-lag-high',
  tool: 'broker-diagnostics',
  tier: 1,
  source: 'test',
  outcome: 'reproduced',
  evidenceRef: 'broker-ref-a',
  ...extra,
});
const makeLink = (findingId = 'finding-1', extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(),
  diagnosticId: 'consumer-lag-high',
  findingId,
  ...extra,
});
const makeEvidence = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  findingId: 'finding-1',
  tool: 'k6-stress',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'stress-ref-1',
  ...extra,
});

describe('ScaleArchitect broker evidence snapshot parity', () => {
  it('binds to the first inventory read when an inventory accessor swaps in a matching result', () => {
    const initialEvidence = [makeEvidence({ outcome: 'passed', evidenceRef: 'stress-passed' })];
    const swappedEvidence = [
      makeEvidence({
        outcome: 'reproduced',
        source: 'runtime',
        evidenceLevel: 'runtime_verified',
        evidenceRef: 'injected-runtime-ref',
      }),
    ];
    let reads = 0;
    const input = {
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      get evidence() {
        reads += 1;
        return reads === 1 ? initialEvidence : swappedEvidence;
      },
      observations: [makeObservation({ outcome: 'passed', evidenceRef: 'broker-passed' })],
      findingLinks: [makeLink()],
    };

    const actual = assess(input);
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: initialEvidence,
      observations: [makeObservation({ outcome: 'passed', evidenceRef: 'broker-passed' })],
      findingLinks: [makeLink()],
    });

    expect(reads).toBe(1);
    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('ignores nested evidence record mutations after initial capture', () => {
    const nestedRecord = makeEvidence({
      outcome: 'passed',
      evidenceRef: 'stress-initial',
    });
    let outcomeReads = 0;
    const evidenceItem = {
      ...nestedRecord,
      get outcome() {
        outcomeReads += 1;
        return outcomeReads === 1 ? 'passed' : 'reproduced';
      },
      get evidenceRef() {
        return outcomeReads <= 1 ? 'stress-initial' : 'stress-mutated';
      },
    };
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [evidenceItem],
      observations: [makeObservation({ outcome: 'passed', evidenceRef: 'broker-passed' })],
      findingLinks: [makeLink()],
    });
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [nestedRecord],
      observations: [makeObservation({ outcome: 'passed', evidenceRef: 'broker-passed' })],
      findingLinks: [makeLink()],
    });

    expect(outcomeReads).toBe(1);
    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('ignores finding mutations triggered during link processing', () => {
    const finding = makeFinding('finding-1');
    const mutatingLink = {
      ...makeLink('finding-2'),
      get findingId() {
        finding.id = 'finding-2';
        return 'finding-2';
      },
    };
    const stableResult = assess({
      scope: { ...scope },
      finding: makeFinding('finding-1'),
      complete: true,
      evidence: [],
      observations: [makeObservation({ evidenceRef: 'broker-ref-a' })],
      findingLinks: [makeLink('finding-2')],
    });
    const actual = assess({
      scope: { ...scope },
      finding,
      complete: true,
      evidence: [],
      observations: [makeObservation({ evidenceRef: 'broker-ref-a' })],
      findingLinks: [mutatingLink],
    });

    expect(actual).toEqual(stableResult);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('captures scope and completeness once across validation and projection', () => {
    let scopeReads = 0;
    let completeReads = 0;
    const input = {
      get scope() {
        scopeReads += 1;
        return scopeReads === 1
          ? { ...scope }
          : { installationId: 999, repositoryId: 888, headSha: 'b'.repeat(40) };
      },
      finding: makeFinding(),
      get complete() {
        completeReads += 1;
        return completeReads === 1;
      },
      evidence: [],
      observations: [],
      findingLinks: [],
    };

    const actual = assess(input);
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [],
      observations: [],
      findingLinks: [],
    });

    expect(scopeReads).toBe(1);
    expect(completeReads).toBe(1);
    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'No CI evidence is available for this review.',
      summary: 'No CI evidence is available for this review.',
    });
  });

  it('matches stable results for ambiguous queue links', () => {
    const observations = [makeObservation({ evidenceRef: 'broker-ambig' })];
    const findingLinks = [makeLink('finding-1'), makeLink('finding-2')];
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [],
      observations,
      findingLinks,
    });
    let evidenceReads = 0;
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      get evidence() {
        evidenceReads += 1;
        return evidenceReads === 1
          ? []
          : [makeEvidence({ tool: 'toxiproxy', evidenceRef: 'proxy-swap' })];
      },
      observations,
      findingLinks,
    });

    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('matches stable results for conflicting diagnostics', () => {
    const observations = [
      makeObservation({ outcome: 'passed', evidenceRef: 'broker-conflict' }),
      makeObservation({ outcome: 'reproduced', evidenceRef: 'broker-conflict' }),
    ];
    const findingLinks = [makeLink('finding-1')];
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [],
      observations,
      findingLinks,
    });
    let evidenceReads = 0;
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      get evidence() {
        evidenceReads += 1;
        return evidenceReads === 1
          ? []
          : [makeEvidence({ tool: 'k6-stress', evidenceRef: 'stress-swap' })];
      },
      observations,
      findingLinks,
    });

    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('matches stable results for an unrelated runtime observation', () => {
    const observations = [
      makeObservation({
        source: 'runtime',
        outcome: 'reproduced',
        evidenceRef: 'broker-runtime-other',
      }),
    ];
    const findingLinks = [makeLink('finding-other')];
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [],
      observations,
      findingLinks,
    });
    let evidenceReads = 0;
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      get evidence() {
        evidenceReads += 1;
        return evidenceReads === 1
          ? []
          : [
              makeEvidence({
                tool: 'toxiproxy',
                source: 'runtime',
                evidenceLevel: 'runtime_verified',
                evidenceRef: 'proxy-runtime-swap',
              }),
            ];
      },
      observations,
      findingLinks,
    });

    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('matches stable results for partial collection', () => {
    const observations = [makeObservation({ evidenceRef: 'broker-partial' })];
    const findingLinks = [makeLink('finding-1')];
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: false,
      evidence: [],
      observations,
      findingLinks,
    });
    let completeReads = 0;
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      get complete() {
        completeReads += 1;
        return completeReads !== 1;
      },
      evidence: [],
      observations,
      findingLinks,
    });

    expect(completeReads).toBe(1);
    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['broker-partial'],
      card: 'Matching CI evidence supports this finding. The snapshot is incomplete.',
      summary: 'Matching CI evidence supports this finding. The snapshot is incomplete.',
    });
  });

  it('preserves a legitimate stronger match from another tool', () => {
    const proxyRuntime = makeEvidence({
      tool: 'toxiproxy',
      tier: 2,
      source: 'runtime',
      evidenceLevel: 'runtime_verified',
      evidenceRef: 'proxy-runtime-1',
    });
    const stressTest = makeEvidence({
      tool: 'k6-stress',
      tier: 1,
      source: 'test',
      evidenceLevel: 'test_reproduced',
      evidenceRef: 'stress-test-1',
    });
    const observations = [makeObservation({ evidenceRef: 'broker-test-1' })];
    const findingLinks = [makeLink('finding-1')];
    const stable = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      evidence: [proxyRuntime, stressTest],
      observations,
      findingLinks,
    });
    let evidenceReads = 0;
    const actual = assess({
      scope: { ...scope },
      finding: makeFinding(),
      complete: true,
      get evidence() {
        evidenceReads += 1;
        return evidenceReads === 1 ? [proxyRuntime, stressTest] : [];
      },
      observations,
      findingLinks,
    });

    expect(actual).toEqual(stable);
    expect(actual).toEqual({
      evidenceLevel: 'runtime_verified',
      evidenceRefs: ['broker-test-1', 'proxy-runtime-1', 'stress-test-1'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });
  });

  it('rejects oversized existing evidence inventories and keeps offline scope validation', () => {
    const tooMany = Array.from({ length: 1001 }, (_, index) =>
      makeEvidence({ evidenceRef: `ref-${index}` }),
    );
    expect(() =>
      assess({
        scope: { ...scope },
        finding: makeFinding(),
        complete: true,
        evidence: tooMany,
        observations: [],
        findingLinks: [],
      }),
    ).toThrow();
    expect(() =>
      assess({
        scope: { ...scope },
        finding: { ...makeFinding(), headSha: 'b'.repeat(40) },
        complete: true,
        evidence: [],
        observations: [],
        findingLinks: [],
      }),
    ).toThrow('ScaleArchitect evidence scope mismatch');
  });
});

import { describe, expect, it } from 'vitest';
import { assessScaleArchitectBrokerObservations as assess } from '../src/scale-broker-observations.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const brokerScope = (namespace = 'orders', name = 'queue-a') => ({
  broker: 'rabbit',
  queue: { namespace, name },
});
const observation = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(),
  diagnosticId: 'consumer-lag-high',
  tool: 'broker-diagnostics',
  tier: 1,
  source: 'test',
  outcome: 'reproduced',
  evidenceRef: 'report-a',
  ...extra,
});
const link = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  brokerScope: brokerScope(),
  diagnosticId: 'consumer-lag-high',
  findingId: finding.id,
  ...extra,
});
const run = (
  observations: unknown[],
  findingLinks: unknown[] = [link()],
  complete = true,
  evidence: unknown[] = [],
) => assess({ scope, finding, observations, findingLinks, complete, evidence });

describe('ScaleArchitect broker diagnostic conflict resolution', () => {
  it('does not promote when one evidence reference claims both passed and reproduced', () => {
    const result = run([
      observation({ outcome: 'passed' }),
      observation({ outcome: 'reproduced' }),
    ]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(result.card).toContain('none reproduces');
    expect(result.summary).toBe(result.card);
  });

  it('does not promote when one evidence reference claims incompatible source levels', () => {
    const result = run([
      observation({ source: 'test', outcome: 'reproduced' }),
      observation({ source: 'runtime', outcome: 'reproduced' }),
    ]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(result.summary).toBe(result.card);
  });

  it('collapses identical replays independent of input order', () => {
    const first = observation({ evidenceRef: 'same-ref' });
    const second = observation({ evidenceRef: 'other-ref', outcome: 'passed' });
    const forward = run([first, first, second]);
    const reversed = run([second, first, first]);
    expect(forward).toEqual(reversed);
    expect(forward).toMatchObject({ evidenceLevel: 'test_reproduced', evidenceRefs: ['same-ref'] });
    expect(forward.summary).toBe(forward.card);
  });

  it('keeps same diagnostic IDs in different queue namespaces independent', () => {
    const result = run(
      [
        observation({ brokerScope: brokerScope('orders', 'queue-a'), outcome: 'passed' }),
        observation({
          brokerScope: brokerScope('billing', 'queue-a'),
          outcome: 'reproduced',
          evidenceRef: 'billing-report',
        }),
      ],
      [
        link({ brokerScope: brokerScope('orders', 'queue-a') }),
        link({ brokerScope: brokerScope('billing', 'queue-a') }),
      ],
    );
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['billing-report'],
    });
  });

  it('preserves distinct references, including a separate verified reproduction', () => {
    const result = run(
      [
        observation({ outcome: 'passed', evidenceRef: 'conflicted-ref' }),
        observation({ outcome: 'reproduced', evidenceRef: 'conflicted-ref' }),
        observation({ outcome: 'reproduced', evidenceRef: 'verified-repro-ref' }),
      ],
      [link()],
      true,
      [
        {
          ...scope,
          findingId: finding.id,
          tool: 'toxiproxy',
          tier: 1,
          outcome: 'reproduced',
          source: 'test',
          evidenceLevel: 'test_reproduced',
          evidenceRef: 'other-valid-ref',
        },
      ],
    );
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['other-valid-ref', 'verified-repro-ref'],
    });
  });

  it('checks observation and existing evidence scopes before resolving conflicts', () => {
    expect(() =>
      run([
        observation({ outcome: 'passed' }),
        observation({ outcome: 'reproduced', repositoryId: 99 }),
      ]),
    ).toThrow('ScaleArchitect evidence scope mismatch');
    const staleLink = run([observation()], [link({ headSha: 'b'.repeat(40) })]);
    expect(staleLink).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(() =>
      run(
        [observation({ outcome: 'passed' }), observation({ outcome: 'reproduced' })],
        [link()],
        true,
        [
          {
            ...scope,
            headSha: 'b'.repeat(40),
            findingId: finding.id,
            tool: 'k6-stress',
            tier: 1,
            outcome: 'reproduced',
            source: 'test',
            evidenceLevel: 'test_reproduced',
            evidenceRef: 'stale-evidence',
          },
        ],
      ),
    ).toThrow('ScaleArchitect evidence scope mismatch');
  });

  it('keeps incomplete inventory wording aligned between card and summary', () => {
    const result = run([observation()], [link()], false);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toContain('snapshot is incomplete');
    expect(result.summary).toBe(result.card);
    const absent = run([], [], false);
    expect(absent.card).toBe('CI evidence availability is unknown. The snapshot is incomplete.');
    expect(absent.summary).toBe(absent.card);
  });
});

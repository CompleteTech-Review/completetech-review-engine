import { describe, expect, it } from 'vitest';
import { assessQueueDrainCapacity } from '../src/queue-drain-capacity.js';

const base = {
  queue: { scope: 'billing', name: 'invoices' },
  environment: 'staging',
  window: '2026-12-01T00:00Z/2026-12-01T01:00Z',
};
const objective = (overrides: Record<string, unknown> = {}) => ({
  ...base,
  location: { file: 'objectives.yaml', line: 4 },
  maxDrain: { value: 5, unit: 'minute' },
  ...overrides,
});
const observation = (overrides: Record<string, unknown> = {}) => ({
  ...base,
  location: { file: 'metrics.json', line: 12 },
  backlog: { value: 10, unit: 'messages' },
  arrivals: { kind: 'known', value: 1, unit: 'messages/minute' },
  completions: { kind: 'known', value: 3, unit: 'messages/minute' },
  ...overrides,
});

describe('assessQueueDrainCapacity', () => {
  it('accepts exact equality and reports inputs and source locations for misses', () => {
    expect(
      assessQueueDrainCapacity({ objectives: [objective()], observations: [observation()] })
        .findings,
    ).toEqual([]);
    const result = assessQueueDrainCapacity({
      objectives: [objective({ maxDrain: { value: 4, unit: 'minute' } })],
      observations: [observation()],
    });
    expect(result.findings[0]).toMatchObject({
      code: 'projected-miss',
      requiredTime: { value: 5, unit: 'minute' },
      objectiveLocation: { file: 'objectives.yaml', line: 4 },
      observationLocation: { file: 'metrics.json', line: 12 },
      inputs: { backlog: { value: 10, unit: 'messages' } },
      evidenceLevel: 'model_inferred',
    });
  });

  it('rounds fractional drain intervals up to whole time units', () => {
    const result = assessQueueDrainCapacity({
      objectives: [objective({ maxDrain: { value: 3, unit: 'minute' } })],
      observations: [
        observation({
          arrivals: { kind: 'known', value: 1, unit: 'messages/minute' },
          completions: { kind: 'known', value: 4, unit: 'messages/minute' },
        }),
      ],
    });
    expect(result.findings[0]).toMatchObject({
      code: 'projected-miss',
      requiredTime: { value: 4, unit: 'minute' },
    });
  });

  it('treats zero backlog as zero drain time even with zero net throughput', () => {
    const result = assessQueueDrainCapacity({
      objectives: [objective({ maxDrain: { value: 0, unit: 'minute' } })],
      observations: [
        observation({
          backlog: { value: 0, unit: 'messages' },
          arrivals: { kind: 'known', value: 5, unit: 'messages/minute' },
          completions: { kind: 'known', value: 5, unit: 'messages/minute' },
        }),
      ],
    });
    expect(result).toMatchObject({ findings: [] });
  });

  it('separates nonpositive throughput, unknown rates, and conflicting windows as insufficient evidence', () => {
    const result = assessQueueDrainCapacity({
      objectives: [
        objective(),
        objective({ queue: { scope: 'billing', name: 'unknown' } }),
        objective({ queue: { scope: 'billing', name: 'window' } }),
      ],
      observations: [
        observation({ completions: { kind: 'known', value: 1, unit: 'messages/minute' } }),
        observation({
          queue: { scope: 'billing', name: 'unknown' },
          arrivals: { kind: 'unknown' },
        }),
        observation({ queue: { scope: 'billing', name: 'window' }, window: 'different-window' }),
      ],
    });
    expect(result.findings.map((finding) => finding.code)).toEqual([
      'nonpositive-throughput',
      'unknown-rate',
      'observation-missing',
    ]);
  });

  it('rejects duplicate queues and unsafe numeric arithmetic', () => {
    expect(() =>
      assessQueueDrainCapacity({
        objectives: [objective(), objective()],
        observations: [observation()],
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      assessQueueDrainCapacity({
        objectives: [objective()],
        observations: [
          observation({
            backlog: { value: Number.MAX_SAFE_INTEGER + 1, unit: 'messages' },
            arrivals: { kind: 'known', value: 0, unit: 'messages/minute' },
            completions: { kind: 'known', value: 1, unit: 'messages/minute' },
          }),
        ],
      }),
    ).toThrow(/safe integer/);
  });
});

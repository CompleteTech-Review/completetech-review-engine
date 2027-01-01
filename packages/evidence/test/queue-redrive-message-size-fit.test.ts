import { describe, expect, it } from 'vitest';
import { reviewQueueRedriveMessageSizeFit } from '../src/queue-redrive-message-size-fit.js';

const sha = 'b'.repeat(40);
const queue = (
  scope: string,
  name: string,
  maximum: { value: number; unit: 'bytes' | 'KiB' | 'MiB' | 'GiB' } | { kind: 'unknown' },
  options: {
    revision?: string;
    representation?: string | { kind: 'unknown' };
    file?: string;
    line?: number;
  } = {},
) => ({
  queue: { scope, name },
  revision: options.revision ?? 'r1',
  location: {
    file: options.file ?? `${scope}/${name}.yaml`,
    ...(options.line === undefined ? {} : { line: options.line }),
  },
  maximum,
  representation: options.representation ?? 'json',
});

const binding = (
  source: { scope: string; name: string },
  destination: { scope: string; name: string },
  forwardingOverhead:
    | { kind: 'known'; value: number; unit: 'bytes' | 'KiB' | 'MiB' | 'GiB' }
    | { kind: 'unknown' } = { kind: 'known', value: 0, unit: 'bytes' },
  options: { revision?: string; file?: string; line?: number } = {},
) => ({
  source,
  destination,
  revision: options.revision ?? 'r1',
  location: {
    file: options.file ?? 'redrive.yaml',
    ...(options.line === undefined ? {} : { line: options.line }),
  },
  forwardingOverhead,
});

describe('queue redrive message size fit', () => {
  it('accepts exact equality after converting units and adding forwarding overhead once', () => {
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [
        queue('billing', 'jobs', { value: 1, unit: 'KiB' }),
        queue('billing', 'jobs-dlq', { value: 1088, unit: 'bytes' }),
      ],
      bindings: [
        binding(
          { scope: 'billing', name: 'jobs' },
          { scope: 'billing', name: 'jobs-dlq' },
          { kind: 'known', value: 64, unit: 'bytes' },
        ),
      ],
    });
    expect(result.observations).toEqual([]);
  });

  it('reports a one-byte deficit with both queue locations and model_inferred evidence', () => {
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [
        queue('billing', 'jobs', { value: 1, unit: 'KiB' }, { file: 'queues/jobs.yaml', line: 11 }),
        queue(
          'billing',
          'jobs-dlq',
          { value: 1087, unit: 'bytes' },
          { file: 'queues/jobs-dlq.yaml', line: 27 },
        ),
      ],
      bindings: [
        binding(
          { scope: 'billing', name: 'jobs' },
          { scope: 'billing', name: 'jobs-dlq' },
          { kind: 'known', value: 64, unit: 'bytes' },
          { file: 'queues/redrive.yaml', line: 42 },
        ),
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'destination-size-exceeded',
      source: { scope: 'billing', name: 'jobs' },
      destination: { scope: 'billing', name: 'jobs-dlq' },
      revision: 'r1',
      headSha: sha,
      evidenceLevel: 'model_inferred',
      sourceFile: 'queues/jobs.yaml',
      sourceLine: 11,
      destinationFile: 'queues/jobs-dlq.yaml',
      destinationLine: 27,
      bindingFile: 'queues/redrive.yaml',
      bindingLine: 42,
      sourceMaximum: { value: 1, unit: 'KiB' },
      destinationMaximum: { value: 1087, unit: 'bytes' },
      forwardingOverhead: { value: 64, unit: 'bytes' },
      requiredBytes: 1088,
      availableBytes: 1087,
      byteDeficit: 1,
    });
  });

  it('evaluates multiple sources sharing a single destination independently', () => {
    const sharedDlq = { scope: 'shared', name: 'dlq' };
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [
        queue('orders', 'events', { value: 500, unit: 'bytes' }),
        queue('billing', 'events', { value: 256, unit: 'bytes' }),
        queue('shared', 'dlq', { value: 400, unit: 'bytes' }),
      ],
      bindings: [
        binding({ scope: 'orders', name: 'events' }, sharedDlq, {
          kind: 'known',
          value: 10,
          unit: 'bytes',
        }),
        binding({ scope: 'billing', name: 'events' }, sharedDlq, {
          kind: 'known',
          value: 144,
          unit: 'bytes',
        }),
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'destination-size-exceeded',
      source: { scope: 'orders', name: 'events' },
      destination: sharedDlq,
      requiredBytes: 510,
      availableBytes: 400,
      byteDeficit: 110,
    });
  });

  it('keeps repeated queue names distinct across scopes', () => {
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [
        queue('alpha', 'jobs', { value: 100, unit: 'bytes' }),
        queue('alpha', 'dlq', { value: 100, unit: 'bytes' }),
        queue('beta', 'jobs', { value: 200, unit: 'bytes' }),
        queue('beta', 'dlq', { value: 150, unit: 'bytes' }),
      ],
      bindings: [
        binding({ scope: 'alpha', name: 'jobs' }, { scope: 'alpha', name: 'dlq' }),
        binding({ scope: 'beta', name: 'jobs' }, { scope: 'beta', name: 'dlq' }),
      ],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'destination-size-exceeded',
      source: { scope: 'beta', name: 'jobs' },
      destination: { scope: 'beta', name: 'dlq' },
      byteDeficit: 50,
    });
  });

  it('distinguishes absent limits, unresolved targets, missing overhead, and representation mismatch', () => {
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [
        queue('s1', 'src', { kind: 'unknown' }),
        queue('s1', 'dlq', { value: 100, unit: 'bytes' }),
        queue('s2', 'src', { value: 100, unit: 'bytes' }),
        queue('s3', 'src', { value: 100, unit: 'bytes' }),
        queue('s3', 'dlq', { value: 100, unit: 'bytes' }),
        queue('s4', 'src', { value: 100, unit: 'bytes' }, { representation: 'json' }),
        queue('s4', 'dlq', { value: 100, unit: 'bytes' }, { representation: 'protobuf' }),
      ],
      bindings: [
        binding({ scope: 's1', name: 'src' }, { scope: 's1', name: 'dlq' }),
        binding({ scope: 's2', name: 'src' }, { scope: 's2', name: 'missing-dlq' }),
        binding({ scope: 's3', name: 'src' }, { scope: 's3', name: 'dlq' }, { kind: 'unknown' }),
        binding({ scope: 's4', name: 'src' }, { scope: 's4', name: 'dlq' }),
      ],
    });

    expect(result.observations.map((o) => [o.source.scope, o.code, o.reason])).toEqual([
      ['s1', 'unresolved', 'unknown-limit'],
      ['s2', 'unresolved', 'unresolved-target'],
      ['s3', 'unresolved', 'unknown-overhead'],
      ['s4', 'unresolved', 'different-representation'],
    ]);
    for (const observation of result.observations) {
      expect(observation.evidenceLevel).toBe('model_inferred');
      expect(observation.byteDeficit).toBeUndefined();
    }
  });

  it('reports unresolved-source when the binding source queue is absent', () => {
    const result = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [queue('billing', 'dlq', { value: 100, unit: 'bytes' })],
      bindings: [binding({ scope: 'billing', name: 'missing' }, { scope: 'billing', name: 'dlq' })],
    });

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'unresolved',
      reason: 'unresolved-source',
      destinationFile: 'billing/dlq.yaml',
      bindingFile: 'redrive.yaml',
    });
    expect(result.observations[0]?.sourceFile).toBeUndefined();
  });

  it('rejects conflicting definitions, duplicate bindings, and mixed revisions', () => {
    expect(() =>
      reviewQueueRedriveMessageSizeFit({
        headSha: sha,
        queues: [
          queue('billing', 'jobs', { value: 100, unit: 'bytes' }),
          queue('billing', 'jobs', { value: 200, unit: 'bytes' }),
        ],
        bindings: [],
      }),
    ).toThrow(/duplicate queue/i);

    expect(() =>
      reviewQueueRedriveMessageSizeFit({
        headSha: sha,
        queues: [
          queue('billing', 'jobs', { value: 100, unit: 'bytes' }),
          queue('billing', 'dlq-a', { value: 100, unit: 'bytes' }),
          queue('billing', 'dlq-b', { value: 200, unit: 'bytes' }),
        ],
        bindings: [
          binding({ scope: 'billing', name: 'jobs' }, { scope: 'billing', name: 'dlq-a' }),
          binding({ scope: 'billing', name: 'jobs' }, { scope: 'billing', name: 'dlq-b' }),
        ],
      }),
    ).toThrow(/duplicate redrive binding/i);

    expect(() =>
      reviewQueueRedriveMessageSizeFit({
        headSha: sha,
        queues: [
          queue('billing', 'jobs', { value: 100, unit: 'bytes' }, { revision: 'r1' }),
          queue('billing', 'dlq', { value: 100, unit: 'bytes' }, { revision: 'r2' }),
        ],
        bindings: [binding({ scope: 'billing', name: 'jobs' }, { scope: 'billing', name: 'dlq' })],
      }),
    ).toThrow(/revision/i);
  });

  it('rejects unsafe arithmetic when byte conversion or overhead addition exceeds safe integers', () => {
    expect(() =>
      reviewQueueRedriveMessageSizeFit({
        headSha: sha,
        queues: [
          queue('billing', 'jobs', { value: Number.MAX_SAFE_INTEGER, unit: 'bytes' }),
          queue('billing', 'dlq', { value: 100, unit: 'bytes' }),
        ],
        bindings: [
          binding(
            { scope: 'billing', name: 'jobs' },
            { scope: 'billing', name: 'dlq' },
            { kind: 'known', value: 1, unit: 'bytes' },
          ),
        ],
      }),
    ).toThrow(/unsafe arithmetic/i);

    expect(() =>
      reviewQueueRedriveMessageSizeFit({
        headSha: sha,
        queues: [
          queue('billing', 'jobs', { value: Number.MAX_SAFE_INTEGER, unit: 'GiB' }),
          queue('billing', 'dlq', { value: 100, unit: 'bytes' }),
        ],
        bindings: [
          binding(
            { scope: 'billing', name: 'jobs' },
            { scope: 'billing', name: 'dlq' },
            { kind: 'known', value: 0, unit: 'bytes' },
          ),
        ],
      }),
    ).toThrow(/unsafe arithmetic/i);
  });

  it('orders observations deterministically regardless of input order', () => {
    const qA = queue('alpha', 'jobs', { value: 200, unit: 'bytes' });
    const qADlq = queue('alpha', 'dlq', { value: 100, unit: 'bytes' });
    const qB = queue('beta', 'jobs', { value: 200, unit: 'bytes' });
    const qBDlq = queue('beta', 'dlq', { value: 100, unit: 'bytes' });
    const bA = binding({ scope: 'alpha', name: 'jobs' }, { scope: 'alpha', name: 'dlq' });
    const bB = binding({ scope: 'beta', name: 'jobs' }, { scope: 'beta', name: 'dlq' });

    const first = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [qB, qBDlq, qA, qADlq],
      bindings: [bB, bA],
    });
    const second = reviewQueueRedriveMessageSizeFit({
      headSha: sha,
      queues: [qA, qADlq, qB, qBDlq],
      bindings: [bA, bB],
    });

    expect(first).toEqual(second);
  });
});

import { describe, expect, it } from 'vitest';
import { reviewQueueBatchPartialRetry } from '../src/queue-batch-partial-retry.js';

const base = {
  queue: { scope: 'billing', name: 'invoices' },
  consumer: { group: 'workers', name: 'invoice-handler' },
  revision: 'queue@head02',
  location: { file: 'queues.yaml', line: 12 },
  failureMode: 'partial',
  batchSize: { kind: 'finite', value: 5 },
  maxDeliveries: { kind: 'finite', value: 3 },
};
const config = (overrides: Record<string, unknown> = {}) => ({ ...base, ...overrides });
const review = (before: unknown[], after: unknown[]) =>
  reviewQueueBatchPartialRetry({ headSha: 'a'.repeat(40), before, after });

describe('offline queue batch partial retry review', () => {
  it('reports increased peer redeliveries when the mode changes to whole batch', () => {
    const result = review(
      [config({ revision: 'queue@base01', location: { file: 'old.yaml', line: 8 } })],
      [config({ failureMode: 'whole-batch' })],
    );

    expect(result.observations).toEqual([
      expect.objectContaining({
        code: 'exposure-increased',
        queue: base.queue,
        consumer: base.consumer,
        revision: base.revision,
        headSha: 'a'.repeat(40),
        file: 'queues.yaml',
        line: 12,
        evidenceLevel: 'model_inferred',
        beforeExtraPeerDeliveries: '0',
        extraPeerDeliveries: '8',
        deltaExtraPeerDeliveries: '8',
        contributingSettings: {
          before: expect.objectContaining({ failureMode: 'partial' }),
          after: expect.objectContaining({ failureMode: 'whole-batch' }),
        },
        contributingLocations: {
          before: { file: 'old.yaml', line: 8 },
          after: { file: 'queues.yaml', line: 12 },
        },
      }),
    ]);
  });

  it('counts no peer exposure for single-record batches or one delivery', () => {
    expect(
      review(
        [config()],
        [config({ failureMode: 'whole-batch', batchSize: { kind: 'finite', value: 1 } })],
      ).observations[0],
    ).toMatchObject({ code: 'exposure-unchanged', extraPeerDeliveries: '0' });
    expect(
      review(
        [config()],
        [config({ failureMode: 'whole-batch', maxDeliveries: { kind: 'finite', value: 1 } })],
      ).observations[0],
    ).toMatchObject({ code: 'exposure-unchanged', extraPeerDeliveries: '0' });
  });

  it('uses changed batch size in exact exposure arithmetic', () => {
    expect(
      review(
        [config({ failureMode: 'whole-batch', batchSize: { kind: 'finite', value: 4 } })],
        [config({ failureMode: 'whole-batch', batchSize: { kind: 'finite', value: 7 } })],
      ).observations[0],
    ).toMatchObject({
      code: 'exposure-increased',
      beforeExtraPeerDeliveries: '6',
      extraPeerDeliveries: '12',
      deltaExtraPeerDeliveries: '6',
    });
  });

  it('retains partial retry as zero and distinguishes missing, unlimited, and unknown bounds', () => {
    expect(review([config()], [config()]).observations[0]).toMatchObject({
      code: 'exposure-unchanged',
      extraPeerDeliveries: '0',
    });
    expect(
      review([config()], [config({ failureMode: 'whole-batch', batchSize: { kind: 'missing' } })])
        .observations[0],
    ).toMatchObject({ code: 'settings-unknown', extraPeerDeliveries: null });
    expect(
      review([config()], [config({ failureMode: 'whole-batch', batchSize: { kind: 'unknown' } })])
        .observations[0],
    ).toMatchObject({ code: 'settings-unknown', extraPeerDeliveries: null });
    expect(
      review(
        [config()],
        [config({ failureMode: 'whole-batch', maxDeliveries: { kind: 'unlimited' } })],
      ).observations[0],
    ).toMatchObject({ code: 'delivery-count-unbounded', extraPeerDeliveries: null });
  });

  it('does not compare conflicting identities and rejects duplicate identities', () => {
    const result = review(
      [config()],
      [config({ queue: { scope: 'billing', name: 'other' }, failureMode: 'whole-batch' })],
    );
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.code).toBe('baseline-missing');
    expect(() => review([config(), config()], [])).toThrow(/duplicate/);
  });

  it('reports unknown modes as unknown and rejects malformed modes', () => {
    expect(review([config()], [config({ failureMode: 'unknown' })]).observations[0]).toMatchObject({
      code: 'settings-unknown',
      extraPeerDeliveries: null,
    });
    expect(() => review([config()], [config({ failureMode: 'sometimes' })])).toThrow(/failureMode/);
  });

  it('uses exact bounded arithmetic for large normalized counts', () => {
    expect(
      review(
        [config()],
        [
          config({
            failureMode: 'whole-batch',
            batchSize: { kind: 'finite', value: Number.MAX_SAFE_INTEGER },
            maxDeliveries: { kind: 'finite', value: Number.MAX_SAFE_INTEGER },
          }),
        ],
      ).observations[0],
    ).toMatchObject({
      code: 'exposure-increased',
      extraPeerDeliveries: '81129638414606645666991986180100',
    });
  });
});

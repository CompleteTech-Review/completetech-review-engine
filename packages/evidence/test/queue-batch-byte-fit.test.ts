import { describe, expect, it } from 'vitest';
import { compareQueueBatchByteFit } from '../src/queue-batch-byte-fit.js';

const entry = (overrides: Record<string, unknown> = {}) => ({
  queueIdentity: 'queue-a',
  producerIdentity: 'producer-a',
  itemCount: 2,
  fixedFramingBytes: 4,
  perItemFramingBytes: 1,
  maxSerializedItemBytes: 10,
  transportByteLimit: 30,
  ...overrides,
});
const snapshot = (...entries: ReturnType<typeof entry>[]) => ({ complete: true, entries });
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareQueueBatchByteFit({ before, after });

describe('queue producer batch byte fit', () => {
  it('treats exact fit as clean and reports a one-byte batch-only excess', () => {
    expect(
      compare(snapshot(entry({ itemCount: 2 })), snapshot(entry({ transportByteLimit: 26 }))),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(compare(snapshot(entry()), snapshot(entry({ transportByteLimit: 25 })))).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'batch-exceeds-transport-limit',
          queueIdentity: 'queue-a',
          producerIdentity: 'producer-a',
          estimatedBatchBytes: 26,
          transportByteLimit: 25,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes a single item excess from a batch-only crossing', () => {
    expect(
      compare(snapshot(entry()), snapshot(entry({ itemCount: 1, maxSerializedItemBytes: 30 }))),
    ).toMatchObject({ diagnostics: [{ code: 'single-item-exceeds-transport-limit' }] });
    expect(compare(snapshot(entry()), snapshot(entry({ itemCount: 3 })))).toMatchObject({
      diagnostics: [{ code: 'batch-exceeds-transport-limit' }],
    });
  });

  it('accounts for count and payload together without double counting framing', () => {
    expect(
      compare(
        snapshot(entry({ itemCount: 4, maxSerializedItemBytes: 8, transportByteLimit: 50 })),
        snapshot(entry({ itemCount: 2, maxSerializedItemBytes: 18, transportByteLimit: 50 })),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('compares retained identities with changed byte limits', () => {
    expect(
      compare(
        snapshot(entry({ transportByteLimit: 40 })),
        snapshot(entry({ transportByteLimit: 25 })),
      ),
    ).toMatchObject({ diagnostics: [{ code: 'batch-exceeds-transport-limit' }] });
    expect(
      compare(
        snapshot(entry()),
        snapshot(entry({ queueIdentity: 'queue-b', transportByteLimit: 25 })),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('caps results and marks incomplete snapshots or missing sizes inconclusive', () => {
    expect(compare({ complete: false, entries: [entry()] }, snapshot(entry()))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-input' }],
    });
    expect(
      compare(snapshot(entry()), snapshot(entry({ maxSerializedItemBytes: undefined }))),
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('marks unsafe arithmetic inconclusive and rejects oversized inventories', () => {
    expect(
      compare(
        snapshot(entry()),
        snapshot(entry({ itemCount: Number.MAX_SAFE_INTEGER, perItemFramingBytes: 2 })),
      ),
    ).toMatchObject({ status: 'inconclusive' });
    const many = Array.from({ length: 1001 }, (_, index) => entry({ queueIdentity: `q${index}` }));
    expect(() => compare(snapshot(entry()), { complete: true, entries: many })).toThrow(
      'invalid or oversized queue batch byte fit input',
    );
  });
});

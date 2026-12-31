import { describe, expect, it } from 'vitest';
import { reviewQueueMessageSize } from '../src/queue-message-size-review.js';

const sha = 'a'.repeat(40);
const producer = (maximum: number, revision = 'r1', representation = 'json') => ({
  revision,
  location: { file: 'producer.ts', line: 3 },
  maximum: { value: maximum, unit: 'bytes' },
  representation,
});
const queue = (maximum: number, revision = 'r1', scope = 'billing') => ({
  queue: { scope, name: 'jobs' },
  revision,
  location: { file: 'queue.yaml', line: 8 },
  maximum: { value: maximum, unit: 'bytes' },
  representation: 'json',
  overhead: { kind: 'known', value: 0, unit: 'bytes' },
});
const consumer = (name: string, maximum: number, revision = 'r1') => ({
  queue: { scope: 'billing', name: 'jobs' },
  consumer: { group: 'workers', name },
  revision,
  location: { file: `${name}.yaml`, line: 12 },
  maximum: { value: maximum, unit: 'bytes' },
  representation: 'json',
  overhead: { kind: 'known', value: 0, unit: 'bytes' },
});
const review = (
  p: unknown = producer(100),
  queues: unknown[] = [queue(80)],
  consumers: unknown[] = [consumer('a', 90)],
) => reviewQueueMessageSize({ headSha: sha, producer: p, queues, consumers });

describe('bounded queue message size review', () => {
  it('accepts equal boundaries and reports downstream limits exceeded by producer size', () => {
    const result = review(producer(80), [queue(80)], [consumer('a', 80)]);
    expect(result.observations).toEqual([]);
    expect(review().observations.map((o) => [o.stage, o.maximum?.value])).toEqual([
      ['queue', 80],
      ['consumer', 90],
    ]);
  });

  it('keeps distinct consumer limits and uses the smaller broker limit as a constraint', () => {
    const result = review(producer(100), [queue(40)], [consumer('a', 70), consumer('b', 120)]);
    expect(result.observations.map((o) => [o.stage, o.consumer?.name, o.maximum?.value])).toEqual([
      ['queue', undefined, 40],
      ['consumer', 'a', 70],
    ]);
    expect(result.observations[0]).toMatchObject({
      file: 'queue.yaml',
      line: 8,
      producerFile: 'producer.ts',
      producerLine: 3,
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects duplicate bindings and mixed revisions', () => {
    expect(() => review(producer(10), [queue(20)], [consumer('a', 20), consumer('a', 30)])).toThrow(
      /duplicate/i,
    );
    expect(() => review(producer(10, 'r1'), [queue(20, 'r2')], [consumer('a', 20)])).toThrow(
      /revision/i,
    );
  });

  it('keeps unknown settings and representation or overhead uncertainty unresolved', () => {
    const unknown = { ...queue(20), maximum: { kind: 'unknown' } };
    const unknownOverhead = { ...queue(20), overhead: { kind: 'unknown' } };
    const unknownResult = review(producer(100), [unknown], []);
    const overheadResult = review(producer(100), [unknownOverhead], []);
    const representationResult = review(
      producer(100),
      [queue(20)],
      [{ ...consumer('a', 20), representation: 'protobuf' }],
    );
    expect(
      [unknownResult, overheadResult, representationResult].map(
        (result) =>
          result.observations.find((observation) => observation.reason !== undefined)?.reason,
      ),
    ).toEqual(['unknown-setting', 'unknown-overhead', 'different-representation']);
  });

  it('rejects inherited and unsupported units in every size field before comparing', () => {
    for (const unit of [
      'toString',
      'constructor',
      'valueOf',
      'hasOwnProperty',
      '__proto__',
      'KB',
    ]) {
      const invalid = { value: 10, unit };
      const cases = [
        () => review({ ...producer(100), maximum: invalid }),
        () =>
          review({ ...producer(100), maximum: invalid }, [
            { ...queue(80), representation: 'other' },
          ]),
        () => review(producer(100), [{ ...queue(80), maximum: invalid }]),
        () => review(producer(100), [{ ...queue(80), overhead: { kind: 'known', ...invalid } }]),
        () => review(producer(100), [queue(80)], [{ ...consumer('a', 90), maximum: invalid }]),
        () =>
          review(
            producer(100),
            [queue(80)],
            [{ ...consumer('a', 90), overhead: { kind: 'known', ...invalid } }],
          ),
        () =>
          review({ ...producer(100), maximum: { kind: 'unknown' } }, [
            { ...queue(80), maximum: invalid },
          ]),
      ];
      for (const run of cases) {
        expect(run).toThrow(/Invalid queue message size review input: .*explicit byte unit/);
      }
    }
  });

  it('orders results independently of caller input order and retains source coordinates only', () => {
    const a = review(producer(100), [queue(40, 'r1', 'z'), queue(50, 'r1', 'a')], []);
    const b = review(producer(100), [queue(50, 'r1', 'a'), queue(40, 'r1', 'z')], []);
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).not.toContain('body');
  });
});

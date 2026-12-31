import { describe, expect, it } from 'vitest';
import {
  compareRecordingRuleOrder,
  type RecordingRuleDependencyEdge,
  type RecordingRuleOrderInventory,
  type RecordingRuleOrderRule,
} from '../src/recording-rule-order.js';

const rule = (
  name: string,
  order: number,
  overrides: Partial<RecordingRuleOrderRule> = {},
): RecordingRuleOrderRule => ({
  ruleset: 'main',
  group: 'api',
  kind: 'recording',
  name,
  file: 'rules/api.yml',
  order,
  ...overrides,
});
const edge = (
  consumer: RecordingRuleOrderRule,
  producerName: string,
): RecordingRuleDependencyEdge => ({
  consumer: {
    ruleset: consumer.ruleset,
    group: consumer.group,
    kind: consumer.kind,
    name: consumer.name,
    file: consumer.file,
  },
  producerName,
});
const inventory = (
  rules: readonly RecordingRuleOrderRule[],
  dependencies: readonly RecordingRuleDependencyEdge[] = [],
): RecordingRuleOrderInventory => ({
  status: 'complete',
  rules,
  dependencies,
});

describe('offline recording rule order comparison', () => {
  it('reports a newly inverted retained direct dependency with both locations', () => {
    const producer = rule('api:requests', 1);
    const consumer = rule('api:errors', 3);
    const result = compareRecordingRuleOrder({
      base: inventory([producer, rule('other', 2), consumer], [edge(consumer, producer.name)]),
      head: inventory(
        [rule('other', 0), rule(consumer.name, 1), rule(producer.name, 4)],
        [edge(consumer, producer.name)],
      ),
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
      status: 'compared',
      inversions: [
        {
          ruleset: 'main',
          group: 'api',
          producer: producer.name,
          consumer: consumer.name,
          base: {
            producer: { file: 'rules/api.yml', group: 'api', name: producer.name, order: 1 },
            consumer: { file: 'rules/api.yml', group: 'api', name: consumer.name, order: 3 },
          },
          head: {
            producer: { file: 'rules/api.yml', group: 'api', name: producer.name, order: 4 },
            consumer: { file: 'rules/api.yml', group: 'api', name: consumer.name, order: 1 },
          },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated insertions and unchanged inversions', () => {
    const producer = rule('recorded', 1);
    const consumer = rule('consumer', 3);
    const dependency = edge(consumer, producer.name);
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory([producer, rule('inserted', 2), consumer], [dependency]),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });

    const alreadyInverted = compareRecordingRuleOrder({
      base: inventory([rule(producer.name, 3), rule(consumer.name, 1)], [dependency]),
      head: inventory([rule(producer.name, 4), rule(consumer.name, 0)], [dependency]),
    });
    expect(alreadyInverted).toMatchObject({ status: 'compared', inversions: [] });
  });

  it('reports multiple consumers in deterministic identity order', () => {
    const producer = rule('source', 0);
    const a = rule('consumer_b', 2);
    const b = rule('consumer_a', 3);
    const result = compareRecordingRuleOrder({
      base: inventory([producer, a, b], [edge(a, producer.name), edge(b, producer.name)]),
      head: inventory(
        [a, b, rule(producer.name, 4)],
        [edge(b, producer.name), edge(a, producer.name)],
      ),
    });
    expect(result.status).toBe('compared');
    if (result.status === 'compared')
      expect(result.inversions.map(({ consumer }) => consumer)).toEqual([
        'consumer_a',
        'consumer_b',
      ]);
  });

  it('treats tied positions, missing edges and cross-group references as unknown', () => {
    const producer = rule('source', 0);
    const consumer = rule('consumer', 2);
    const dependency = edge(consumer, producer.name);
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory([rule(consumer.name, 0), producer], [dependency]),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory([rule(consumer.name, 0), rule(producer.name, 3)]),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });
    const otherGroup = rule(producer.name, 3, { group: 'worker' });
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory([rule(consumer.name, 0), otherGroup], [dependency]),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });
  });

  it('ignores same-named producers in another file on either side', () => {
    const producer = rule('source', 0);
    const consumer = rule('consumer', 2);
    const duplicate = rule('source', 1, { file: 'rules/duplicate.yml' });
    const dependency = edge(consumer, producer.name);
    const headRules = [rule(consumer.name, 0), rule(producer.name, 3)];
    for (const side of ['base', 'head'] as const) {
      const result = compareRecordingRuleOrder({
        base: inventory(side === 'base' ? [producer, consumer, duplicate] : [producer, consumer], [
          dependency,
        ]),
        head: inventory(side === 'head' ? [...headRules, duplicate] : headRules, [dependency]),
      });
      expect(result.status).toBe('compared');
      if (result.status === 'compared') {
        expect(result.inversions).toHaveLength(1);
        expect(result.inversions[0]).toMatchObject({
          producer: 'source',
          consumer: 'consumer',
          base: { producer: { file: 'rules/api.yml', order: 0 } },
          head: { producer: { file: 'rules/api.yml', order: 3 } },
        });
      }
    }
  });

  it('treats tied order as unknown and requires the same explicit dependency in head', () => {
    const producer = rule('source', 0);
    const consumer = rule('consumer', 2);
    const dependency = edge(consumer, producer.name);
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory(
          [rule(consumer.name, 0), rule(producer.name, 2), rule('tie', 2)],
          [dependency],
        ),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });
    expect(
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [dependency]),
        head: inventory([rule(consumer.name, 0), rule(producer.name, 2)]),
      }),
    ).toMatchObject({ status: 'compared', inversions: [] });
  });

  it('returns incomplete when either inventory is unavailable', () => {
    expect(compareRecordingRuleOrder({ base: { status: 'omitted' }, head: inventory([]) })).toEqual(
      {
        validatorVersion: '1.0.0',
        evidenceCeiling: 'static_tool',
        status: 'incomplete',
        unavailable: ['base'],
        inversions: [],
      },
    );
    expect(
      compareRecordingRuleOrder({ base: { status: 'parse_failed' }, head: { status: 'omitted' } }),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: ['base', 'head'],
      inversions: [],
    });
  });

  it('rejects malformed identities, duplicate identities and invalid edges', () => {
    const producer = rule('source', 0);
    const consumer = rule('consumer', 1);
    expect(() =>
      compareRecordingRuleOrder({ base: inventory([producer, producer]), head: inventory([]) }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareRecordingRuleOrder({ base: inventory([rule('../source', 0)]), head: inventory([]) }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareRecordingRuleOrder({
        base: inventory([producer, consumer], [edge(rule('absent', 2), producer.name)]),
        head: inventory([]),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareRecordingRuleOrder({
        base: inventory(
          [producer, consumer],
          [edge(consumer, producer.name), edge(consumer, producer.name)],
        ),
        head: inventory([]),
      }),
    ).toThrow('invalid normalized input');
  });

  it('produces the same sorted result regardless of input ordering', () => {
    const p1 = rule('source_a', 0);
    const p2 = rule('source_b', 1);
    const c1 = rule('consumer_a', 2);
    const c2 = rule('consumer_b', 3);
    const base = inventory([p1, p2, c1, c2], [edge(c1, p1.name), edge(c2, p2.name)]);
    const head = inventory([c2, c1, p2, p1], [edge(c2, p2.name), edge(c1, p1.name)]);
    expect(compareRecordingRuleOrder({ base, head })).toEqual(
      compareRecordingRuleOrder({
        base: inventory([c2, p2, c1, p1], [edge(c2, p2.name), edge(c1, p1.name)]),
        head: inventory([p1, p2, c1, c2], [edge(c1, p1.name), edge(c2, p2.name)]),
      }),
    );
  });

  it('uses file and positions to break ties in finding sort order', () => {
    const inFile = (file: string, name: string, order: number) => rule(name, order, { file });
    const aProducer = inFile('rules/a.yml', 'src', 0);
    const aConsumer = inFile('rules/a.yml', 'c', 2);
    const bProducer = inFile('rules/b.yml', 'src', 0);
    const bConsumer = inFile('rules/b.yml', 'c', 2);
    const aEdge = edge(aConsumer, 'src');
    const bEdge = edge(bConsumer, 'src');
    const baseRules = [aProducer, aConsumer, bProducer, bConsumer];
    const headRules = [
      inFile('rules/a.yml', 'c', 0),
      inFile('rules/a.yml', 'src', 3),
      inFile('rules/b.yml', 'c', 0),
      inFile('rules/b.yml', 'src', 3),
    ];
    const forward = compareRecordingRuleOrder({
      base: inventory(baseRules, [aEdge, bEdge]),
      head: inventory(headRules, [aEdge, bEdge]),
    });
    const reversed = compareRecordingRuleOrder({
      base: inventory(baseRules, [bEdge, aEdge]),
      head: inventory(headRules, [bEdge, aEdge]),
    });
    expect(forward).toEqual(reversed);
    expect(forward.status).toBe('compared');
    if (forward.status === 'compared')
      expect(forward.inversions.map(({ base }) => base.producer.file)).toEqual([
        'rules/a.yml',
        'rules/b.yml',
      ]);
  });
});

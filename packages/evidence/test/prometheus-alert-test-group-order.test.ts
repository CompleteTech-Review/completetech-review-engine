import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION,
  comparePrometheusAlertTestGroupOrder,
  type PrometheusAlertTestGroupOrderInput,
  type PrometheusGroupIdentity,
  type PrometheusRevisionInput,
  type PrometheusSameTickDependency,
  type PrometheusTestGroupOrderCase,
} from '../src/prometheus-alert-test-group-order.js';

const group = (file: string, name: string): PrometheusGroupIdentity => ({ file, group: name });
const producerGroup = group('rules/recording.yml', 'recording');
const consumerGroup = group('rules/alerts.yml', 'alerts');
const otherGroup = group('rules/other.yml', 'other');

const recordingRule = (
  file = producerGroup.file,
  groupName = producerGroup.group,
  record = 'job:http_errors:rate5m',
) => ({ file, group: groupName, record });

const alertRule = (
  file = consumerGroup.file,
  groupName = consumerGroup.group,
  alert = 'HighErrorRate',
) => ({ file, group: groupName, alert });

const dependency = (
  overrides: Partial<PrometheusSameTickDependency> = {},
): PrometheusSameTickDependency => ({
  recordingRule: recordingRule(),
  alertRule: alertRule(),
  timing: 'same_tick',
  ...overrides,
});

const testCase = (
  overrides: Partial<PrometheusTestGroupOrderCase> = {},
): PrometheusTestGroupOrderCase => ({
  id: 'test-1',
  groupEvalOrder: [producerGroup, consumerGroup],
  dependencies: [dependency()],
  ...overrides,
});

const revision = (overrides: Partial<PrometheusRevisionInput> = {}): PrometheusRevisionInput => ({
  rules: {
    status: 'complete',
    groups: [producerGroup, consumerGroup],
    recordingRules: [recordingRule()],
    alertRules: [alertRule()],
  },
  tests: {
    status: 'complete',
    tests: [testCase()],
  },
  ...overrides,
});

const makeInput = (
  overrides: Partial<PrometheusAlertTestGroupOrderInput> = {},
): PrometheusAlertTestGroupOrderInput => ({
  before: revision(),
  after: revision({
    tests: {
      status: 'complete',
      tests: [testCase({ groupEvalOrder: [consumerGroup, producerGroup] })],
    },
  }),
  ...overrides,
});

describe('Prometheus alert test group order', () => {
  it('reports a newly reversed swap with affected test, groups and recording rule without asserting a firing outcome', () => {
    const result = comparePrometheusAlertTestGroupOrder(makeInput());

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      reversals: [
        {
          testId: 'test-1',
          producerGroup,
          consumerGroup,
          recordingRule: recordingRule(),
          alert: 'HighErrorRate',
          beforeProducerIndex: 0,
          beforeConsumerIndex: 1,
          afterProducerIndex: 1,
          afterConsumerIndex: 0,
        },
      ],
      inconclusive: [],
    });
    expect(Object.keys(result.reversals[0] ?? {})).not.toContain('firing');
    expect(Object.keys(result.reversals[0] ?? {})).not.toContain('outcome');
  });

  it('ignores unrelated insertions that preserve producer-before-consumer order', () => {
    const input = makeInput({
      before: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, consumerGroup],
          recordingRules: [recordingRule()],
          alertRules: [alertRule()],
        },
      }),
      after: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, consumerGroup, otherGroup],
          recordingRules: [recordingRule()],
          alertRules: [alertRule()],
        },
        tests: {
          status: 'complete',
          tests: [testCase({ groupEvalOrder: [otherGroup, producerGroup, consumerGroup] })],
        },
      }),
    });

    const result = comparePrometheusAlertTestGroupOrder(input);
    expect(result.status).toBe('compared');
    expect(result.reversals).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('reports multiple consumers affected by a single producer reversal', () => {
    const secondConsumerGroup = group('rules/slo.yml', 'slo');
    const secondAlert = alertRule(secondConsumerGroup.file, secondConsumerGroup.group, 'SLOBurn');
    const deps = [dependency(), dependency({ alertRule: secondAlert })];

    const input = makeInput({
      before: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, consumerGroup, secondConsumerGroup],
          recordingRules: [recordingRule()],
          alertRules: [alertRule(), secondAlert],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              groupEvalOrder: [producerGroup, consumerGroup, secondConsumerGroup],
              dependencies: deps,
            }),
          ],
        },
      }),
      after: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, consumerGroup, secondConsumerGroup],
          recordingRules: [recordingRule()],
          alertRules: [alertRule(), secondAlert],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              groupEvalOrder: [secondConsumerGroup, consumerGroup, producerGroup],
              dependencies: deps,
            }),
          ],
        },
      }),
    });

    const result = comparePrometheusAlertTestGroupOrder(input);
    expect(result.status).toBe('compared');
    expect(result.reversals).toHaveLength(2);
    expect(result.reversals.map((item) => [item.consumerGroup.file, item.alert])).toEqual([
      ['rules/alerts.yml', 'HighErrorRate'],
      ['rules/slo.yml', 'SLOBurn'],
    ]);
  });

  it('marks missing order entries as inconclusive instead of claiming a reversal or absence', () => {
    const input = makeInput({
      after: revision({
        tests: {
          status: 'complete',
          tests: [testCase({ groupEvalOrder: [consumerGroup] })],
        },
      }),
    });

    const result = comparePrometheusAlertTestGroupOrder(input);
    expect(result.status).toBe('inconclusive');
    expect(result.reversals).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        testId: 'test-1',
        reason: 'missing_order_entry',
        producerGroup,
        consumerGroup,
        recordingRule: recordingRule(),
        alert: 'HighErrorRate',
      },
    ]);

    const missingBefore = makeInput({
      before: revision({
        tests: {
          status: 'complete',
          tests: [testCase({ groupEvalOrder: [producerGroup] })],
        },
      }),
    });
    expect(comparePrometheusAlertTestGroupOrder(missingBefore)).toMatchObject({
      status: 'inconclusive',
      reversals: [],
      inconclusive: [{ testId: 'test-1', reason: 'missing_order_entry' }],
    });
  });

  it('distinguishes duplicate group and rule names across files', () => {
    const prodA = group('rules/a.yml', 'shared');
    const prodB = group('rules/b.yml', 'shared');
    const consA = group('alerts/a.yml', 'alerts');
    const consB = group('alerts/b.yml', 'alerts');
    const recA = recordingRule(prodA.file, prodA.group, 'shared:rate5m');
    const recB = recordingRule(prodB.file, prodB.group, 'shared:rate5m');
    const alertA = alertRule(consA.file, consA.group, 'SharedAlert');
    const alertB = alertRule(consB.file, consB.group, 'SharedAlert');
    const deps = [
      dependency({ recordingRule: recA, alertRule: alertA }),
      dependency({ recordingRule: recB, alertRule: alertB }),
    ];

    const result = comparePrometheusAlertTestGroupOrder({
      before: {
        rules: {
          status: 'complete',
          groups: [prodA, prodB, consA, consB],
          recordingRules: [recA, recB],
          alertRules: [alertA, alertB],
        },
        tests: {
          status: 'complete',
          tests: [testCase({ groupEvalOrder: [prodA, consA, prodB, consB], dependencies: deps })],
        },
      },
      after: {
        rules: {
          status: 'complete',
          groups: [prodA, prodB, consA, consB],
          recordingRules: [recA, recB],
          alertRules: [alertA, alertB],
        },
        tests: {
          status: 'complete',
          tests: [testCase({ groupEvalOrder: [consA, prodA, prodB, consB], dependencies: deps })],
        },
      },
    });

    expect(result.status).toBe('compared');
    expect(result.reversals).toHaveLength(1);
    expect(result.reversals[0]).toMatchObject({
      producerGroup: prodA,
      consumerGroup: consA,
      recordingRule: recA,
      alert: 'SharedAlert',
    });
  });

  it('ignores a dependency on a prior tick and flags unknown dependency timing as inconclusive', () => {
    const priorTick = makeInput({
      before: revision({
        tests: {
          status: 'complete',
          tests: [testCase({ dependencies: [dependency({ timing: 'prior_tick' })] })],
        },
      }),
      after: revision({
        tests: {
          status: 'complete',
          tests: [
            testCase({
              groupEvalOrder: [consumerGroup, producerGroup],
              dependencies: [dependency({ timing: 'prior_tick' })],
            }),
          ],
        },
      }),
    });
    expect(comparePrometheusAlertTestGroupOrder(priorTick)).toMatchObject({
      status: 'compared',
      reversals: [],
      inconclusive: [],
    });

    const unknownTick = makeInput({
      after: revision({
        tests: {
          status: 'complete',
          tests: [
            testCase({
              groupEvalOrder: [consumerGroup, producerGroup],
              dependencies: [dependency({ timing: 'unknown' })],
            }),
          ],
        },
      }),
    });
    expect(comparePrometheusAlertTestGroupOrder(unknownTick)).toMatchObject({
      status: 'inconclusive',
      reversals: [],
      inconclusive: [{ testId: 'test-1', reason: 'unknown_dependency_timing' }],
    });
  });

  it('reports explicit uncertainty for incomplete or unavailable inventories', () => {
    const result = comparePrometheusAlertTestGroupOrder({
      before: {
        rules: { status: 'incomplete' },
        tests: { status: 'complete', tests: [] },
      },
      after: {
        rules: { status: 'complete', groups: [], recordingRules: [], alertRules: [] },
        tests: { status: 'unavailable' },
      },
    });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_GROUP_ORDER_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable: ['after.tests', 'before.rules'],
      reversals: [],
      inconclusive: [],
    });
  });

  it('is deterministic under unordered input reordering and enforces input bounds', () => {
    const g2 = group('rules/b.yml', 'b');
    const rec2 = recordingRule(g2.file, g2.group, 'rec_b');
    const a2 = alertRule(consumerGroup.file, consumerGroup.group, 'AlertB');
    const inputA = makeInput({
      before: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, g2, consumerGroup],
          recordingRules: [recordingRule(), rec2],
          alertRules: [alertRule(), a2],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              id: 'test-1',
              groupEvalOrder: [producerGroup, g2, consumerGroup],
              dependencies: [dependency(), dependency({ recordingRule: rec2, alertRule: a2 })],
            }),
          ],
        },
      }),
      after: revision({
        rules: {
          status: 'complete',
          groups: [consumerGroup, g2, producerGroup],
          recordingRules: [rec2, recordingRule()],
          alertRules: [a2, alertRule()],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              id: 'test-1',
              groupEvalOrder: [consumerGroup, producerGroup, g2],
              dependencies: [dependency({ recordingRule: rec2, alertRule: a2 }), dependency()],
            }),
          ],
        },
      }),
    });
    const inputB = makeInput({
      before: revision({
        rules: {
          status: 'complete',
          groups: [consumerGroup, g2, producerGroup],
          recordingRules: [rec2, recordingRule()],
          alertRules: [a2, alertRule()],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              id: 'test-1',
              groupEvalOrder: [producerGroup, g2, consumerGroup],
              dependencies: [dependency({ recordingRule: rec2, alertRule: a2 }), dependency()],
            }),
          ],
        },
      }),
      after: revision({
        rules: {
          status: 'complete',
          groups: [producerGroup, consumerGroup, g2],
          recordingRules: [recordingRule(), rec2],
          alertRules: [alertRule(), a2],
        },
        tests: {
          status: 'complete',
          tests: [
            testCase({
              id: 'test-1',
              groupEvalOrder: [consumerGroup, producerGroup, g2],
              dependencies: [dependency(), dependency({ recordingRule: rec2, alertRule: a2 })],
            }),
          ],
        },
      }),
    });

    expect(comparePrometheusAlertTestGroupOrder(inputA)).toEqual(
      comparePrometheusAlertTestGroupOrder(inputB),
    );

    expect(() =>
      comparePrometheusAlertTestGroupOrder(
        makeInput({
          after: revision({
            rules: {
              status: 'complete',
              groups: Array.from({ length: 10_001 }, (_, index) =>
                group('rules/many.yml', `g-${index}`),
              ),
              recordingRules: [],
              alertRules: [],
            },
          }),
        }),
      ),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestGroupOrder(
        makeInput({
          after: revision({
            tests: {
              status: 'complete',
              tests: [testCase({ groupEvalOrder: [producerGroup, producerGroup] })],
            },
          }),
        }),
      ),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestGroupOrder(
        makeInput({
          before: revision({
            rules: {
              status: 'complete',
              groups: [group('/abs/rules.yml', 'abs')],
              recordingRules: [],
              alertRules: [],
            },
          }),
        }),
      ),
    ).toThrow();
  });
});

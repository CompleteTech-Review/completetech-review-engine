import { describe, expect, it } from 'vitest';
import { comparePrometheusRuleTestGaps } from '../src/prometheus-rule-test-gaps.js';

const definition = (overrides: Partial<RuleDefinition> = {}): RuleDefinition => ({
  file: 'rules/api.yml',
  group: 'api',
  name: 'ApiDown',
  kind: 'alert',
  ...overrides,
});
type RuleDefinition = { file: string; group: string; name: string; kind: 'alert' | 'recording' };
const expected = (overrides: Partial<RuleExpectation> = {}): RuleExpectation => ({
  id: 'case-api-down',
  group: 'api',
  name: 'ApiDown',
  kind: 'alert',
  ...overrides,
});
type RuleExpectation = { id: string; group: string; name: string; kind: 'alert' | 'recording' };
const suite = (overrides: Record<string, unknown> = {}) => ({
  id: 'api-tests.yml',
  inventory: { status: 'complete' as const, ruleFiles: ['rules/api.yml'] },
  expectations: [expected()],
  ...overrides,
});
const compare = (suites = [suite()], definitions = [definition()]) =>
  comparePrometheusRuleTestGaps({
    suites,
    definitions: { status: 'complete', rules: definitions },
  });

describe('prometheus rule test gaps', () => {
  it('reports included and moved definitions based on exact file and group identity', () => {
    expect(compare().suites[0]?.expectations[0]?.status).toBe('selected');
    expect(
      compare(
        [suite()],
        [
          definition({ file: 'rules/platform.yml' }),
          definition({ file: 'rules/worker.yml', group: 'worker' }),
        ],
      ).suites[0]?.expectations,
    ).toEqual([
      expect.objectContaining({
        status: 'omitted',
        definition: { file: 'rules/platform.yml', group: 'api' },
      }),
    ]);
  });

  it('stops reporting the omission when the suite selection is updated', () => {
    const result = compare(
      [suite({ inventory: { status: 'complete', ruleFiles: ['rules/platform.yml'] } })],
      [definition({ file: 'rules/platform.yml' })],
    );
    expect(result.suites[0]?.expectations[0]?.status).toBe('selected');
  });

  it('keeps unrelated suites and duplicate definitions distinct', () => {
    const result = compare(
      [
        suite(),
        suite({
          id: 'worker-tests.yml',
          expectations: [expected({ id: 'worker', group: 'worker' })],
          inventory: { status: 'complete', ruleFiles: ['rules/worker.yml'] },
        }),
      ],
      [
        definition(),
        definition({ file: 'rules/api-copy.yml' }),
        definition({ file: 'rules/worker.yml', group: 'worker' }),
      ],
    );
    expect(result.suites.map((item) => item.expectations[0]?.status)).toEqual([
      'ambiguous',
      'selected',
    ]);
  });

  it('distinguishes unavailable and partial expansion data from proven omissions', () => {
    expect(
      compare([suite({ inventory: { status: 'unavailable' } })]).suites[0]?.expectations[0]?.status,
    ).toBe('unavailable');
    expect(
      compare([suite({ inventory: { status: 'partial', ruleFiles: ['rules/other.yml'] } })])
        .suites[0]?.expectations[0]?.status,
    ).toBe('indeterminate');
    expect(compare([suite()], []).suites[0]?.expectations[0]?.status).toBe('missing_definition');
    expect(
      comparePrometheusRuleTestGaps({ suites: [suite()], definitions: { status: 'unavailable' } })
        .suites[0]?.expectations[0]?.status,
    ).toBe('unavailable');
    expect(
      comparePrometheusRuleTestGaps({
        suites: [suite()],
        definitions: { status: 'partial', rules: [definition({ file: 'rules/elsewhere.yml' })] },
      }).suites[0]?.expectations[0]?.status,
    ).toBe('indeterminate');
  });

  it('sorts suites, expectations and candidate definitions stably', () => {
    const result = compare(
      [
        suite({
          id: 'z.yml',
          expectations: [expected({ id: 'z' }), expected({ id: 'a', name: 'Zed' })],
        }),
        suite({ id: 'a.yml' }),
      ],
      [definition({ file: 'z.yml' }), definition({ file: 'a.yml' })],
    );
    expect(result.suites.map((item) => item.id)).toEqual(['a.yml', 'z.yml']);
    expect(result.suites[1]?.expectations.map((item) => item.id)).toEqual(['a', 'z']);
  });

  it('rejects duplicate identities, unsafe paths and oversized inventories', () => {
    expect(() => compare([suite(), suite()])).toThrow();
    expect(() =>
      compare([suite({ inventory: { status: 'complete', ruleFiles: ['../rules.yml'] } })]),
    ).toThrow();
    expect(() => compare([suite()], Array(10_001).fill(definition()))).toThrow();
  });
});

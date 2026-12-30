import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertTemplateLabels } from '../src/prometheus-alert-template-labels.js';

const ref = (name: string, line = 3) => ({ name, location: { line, column: 8 } });
const annotation = (name: string, references = [ref('cluster')], indirect = false) => ({
  name,
  references,
  indirect,
  complete: true,
  location: { line: 2, column: 4 },
});
const rule = (overrides: Record<string, unknown> = {}) => ({
  file: 'alerts/api.yml',
  group: 'api',
  rule: 'HighLatency',
  location: { line: 1, column: 1 },
  annotations: [annotation('summary')],
  expressionLabels: { complete: true, names: ['cluster'] },
  ruleLabels: { complete: true, names: [] },
  complete: true,
  ...overrides,
});
const inventory = (...rules: ReturnType<typeof rule>[]) => ({ complete: true, rules });
const compare = (before: unknown, after: unknown) =>
  comparePrometheusAlertTemplateLabels({ before: before as never, after: after as never });

describe('Prometheus alert template label comparison', () => {
  it('reports a reference that loses its last effective source', () => {
    expect(
      compare(
        inventory(rule()),
        inventory(rule({ expressionLabels: { complete: true, names: [] } })),
      ),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [
        { code: 'unresolved-label-reference', label: 'cluster', annotation: 'summary' },
      ],
    });
  });

  it('keeps expression labels when a rule label override disappears', () => {
    const before = rule({
      expressionLabels: { complete: true, names: [] },
      ruleLabels: { complete: true, names: ['cluster'] },
    });
    const after = rule({
      expressionLabels: { complete: true, names: ['cluster'] },
      ruleLabels: { complete: true, names: [] },
    });
    expect(compare(inventory(before), inventory(after)).diagnostics).toEqual([]);
  });

  it('does not correlate renamed annotations and deduplicates repeated literal tokens', () => {
    const before = rule({ annotations: [annotation('old')] });
    const after = rule({
      annotations: [annotation('new', [ref('cluster'), ref('cluster', 4)])],
      expressionLabels: { complete: true, names: [] },
    });
    expect(compare(inventory(before), inventory(after)).diagnostics).toEqual([]);
    const retained = rule({
      annotations: [annotation('old', [ref('cluster'), ref('cluster', 4)])],
      expressionLabels: { complete: true, names: [] },
    });
    expect(compare(inventory(before), inventory(retained)).diagnostics).toHaveLength(1);
  });

  it('keeps same named alerts in separate files and groups independent', () => {
    const before = inventory(rule({ group: 'one' }), rule({ group: 'two' }));
    const after = inventory(
      rule({ group: 'one', expressionLabels: { complete: true, names: [] } }),
      rule({ group: 'two', expressionLabels: { complete: true, names: ['cluster'] } }),
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'unresolved-label-reference', group: 'one' },
    ]);
  });

  it('marks indirect references and incomplete expression analysis inconclusive', () => {
    const indirect = rule({
      annotations: [annotation('summary', [ref('cluster')], true)],
      expressionLabels: { complete: true, names: [] },
    });
    const incomplete = rule({ expressionLabels: { complete: false, names: [] } });
    expect(compare(inventory(indirect), inventory(indirect))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'indirect-lookup' }],
    });
    expect(compare(inventory(rule()), inventory(incomplete))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-expression-analysis' }],
    });
  });

  it('orders results deterministically, omits template bodies and rejects malformed or oversized data', () => {
    const old = inventory(rule({ group: 'zeta' }), rule({ group: 'alpha' }));
    const next = inventory(
      rule({ group: 'zeta', expressionLabels: { complete: true, names: [] } }),
      rule({ group: 'alpha', expressionLabels: { complete: true, names: [] } }),
    );
    const result = compare(old, next);
    expect(
      compare(inventory(...old.rules.toReversed()), inventory(...next.rules.toReversed())),
    ).toEqual(result);
    expect(result.diagnostics.map((item) => ('group' in item ? item.group : ''))).toEqual([
      'alpha',
      'zeta',
    ]);
    expect(JSON.stringify(result)).not.toContain('template');
    expect(() =>
      compare(old, inventory(rule({ ruleLabels: { complete: true, names: ['bad-name'] } }))),
    ).toThrow();
    expect(() =>
      compare(inventory(...Array.from({ length: 2001 }, () => rule())), inventory()),
    ).toThrow();
  });
});

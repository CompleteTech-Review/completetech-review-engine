import { describe, expect, it } from 'vitest';
import { compareAlertRuleAnnotationCoverage } from '../src/alert-rule-annotation-coverage.js';

type Rule = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  file: string;
  line: number;
  annotationKeys: readonly string[];
};
type Requirement = {
  ruleset: string;
  group: string;
  alert: string;
  template: string;
  file: string;
  line: number;
  requiredKeys: readonly string[];
  dynamic?: boolean;
};

const alert = (overrides: Partial<Rule> = {}): Rule => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighLatency',
  file: 'rules/api.yml',
  line: 12,
  annotationKeys: ['summary', 'description'],
  ...overrides,
});
const requirement = (overrides: Partial<Requirement> = {}): Requirement => ({
  ruleset: 'production',
  group: 'api',
  alert: 'HighLatency',
  template: 'pager',
  file: 'templates/pager.tmpl',
  line: 8,
  requiredKeys: ['summary'],
  ...overrides,
});
const complete = (rules: readonly Rule[]) => ({ status: 'complete' as const, rules });
const compare = (
  base: readonly Rule[],
  head: readonly Rule[],
  requirements: readonly Requirement[],
) =>
  compareAlertRuleAnnotationCoverage({
    base: complete(base),
    head: complete(head),
    templates: { status: 'complete', requirements },
  });

describe('offline Prometheus alert annotation coverage', () => {
  it('reports newly missing required keys with producer and consumer locations', () => {
    const result = compare(
      [alert()],
      [alert({ file: 'rules/new.yml', line: 20, annotationKeys: ['description'] })],
      [requirement()],
    );
    expect(result.missing).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        alert: 'HighLatency',
        key: 'summary',
        declarationLocations: [{ file: 'rules/new.yml', line: 20 }],
        consumerLocations: [{ file: 'templates/pager.tmpl', line: 8 }],
      },
    ]);
  });

  it('checks only declared rule identities and supports several templates for one rule', () => {
    const reqs = [
      requirement(),
      requirement({
        template: 'email',
        file: 'templates/email.tmpl',
        line: 15,
        requiredKeys: ['description'],
      }),
      requirement({ group: 'worker', template: 'worker', requiredKeys: ['summary'] }),
    ];
    const result = compare(
      [alert(), alert({ group: 'worker', annotationKeys: ['summary'] })],
      [alert({ annotationKeys: [] }), alert({ group: 'worker', annotationKeys: [] })],
      reqs,
    );
    expect(
      result.missing.map(({ group, key, consumerLocations }) => [
        group,
        key,
        consumerLocations[0]?.file,
      ]),
    ).toEqual([
      ['api', 'description', 'templates/email.tmpl'],
      ['api', 'summary', 'templates/pager.tmpl'],
      ['worker', 'summary', 'templates/pager.tmpl'],
    ]);
  });

  it('does not report removal of an annotation no template requires', () => {
    expect(
      compare([alert()], [alert({ annotationKeys: ['summary'] })], [requirement()]).missing,
    ).toEqual([]);
  });

  it('keeps missing producers, dynamic references and duplicate identities inconclusive', () => {
    const result = compare(
      [alert()],
      [
        alert({ annotationKeys: [] }),
        alert({ file: 'rules/duplicate.yml', line: 30, annotationKeys: [] }),
      ],
      [
        requirement(),
        requirement({ alert: 'Absent' }),
        requirement({ template: 'dynamic', dynamic: true }),
      ],
    );
    expect(result.missing).toEqual([]);
    expect(result.inconclusive.map((entry) => entry.reason)).toEqual([
      'missing-producer',
      'dynamic-reference',
      'ambiguous-duplicate-identity',
    ]);
    const duplicateTemplate = requirement();
    expect(
      compare([alert()], [alert({ annotationKeys: [] })], [duplicateTemplate, duplicateTemplate])
        .inconclusive,
    ).toEqual([
      expect.objectContaining({ reason: 'ambiguous-duplicate-identity' }),
      expect.objectContaining({ reason: 'ambiguous-duplicate-identity' }),
    ]);
  });

  it('is deterministic under reordered inventories and requirements', () => {
    const a = requirement();
    const b = requirement({ template: 'email', requiredKeys: ['description'] });
    expect(compare([alert()], [alert({ annotationKeys: [] })], [a, b])).toEqual(
      compare([alert()], [alert({ annotationKeys: [] })], [b, a]),
    );
  });
});

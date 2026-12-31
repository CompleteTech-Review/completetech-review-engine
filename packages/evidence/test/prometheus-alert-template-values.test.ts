import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertTemplateValues } from '../src/prometheus-alert-template-values.js';

const location = { line: 12, column: 5 };
const annotation = (key: string, parts: readonly Part[], line = 12): Annotation => ({
  key,
  location: { line, column: 5 },
  parts,
});
const rule = (overrides: Partial<Rule> = {}): Rule => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  annotations: [annotation('description', [{ kind: 'value' }, { kind: 'literal', text: ' ms' }])],
  ...overrides,
});
type Part =
  | { kind: 'literal'; text: string }
  | { kind: 'value' }
  | { kind: 'label'; name: string }
  | { kind: 'unsupported' };
type Annotation = { key: string; location: typeof location; parts: readonly Part[] };
type Rule = { file: string; group: string; alert: string; annotations: readonly Annotation[] };
const compare = (before: readonly Rule[], after: readonly Rule[]) =>
  comparePrometheusAlertTemplateValues({
    before: { complete: true, rules: before },
    after: { complete: true, rules: after },
  });

describe('Prometheus alert annotation value reference comparison', () => {
  it('reports only a retained annotation that loses its last explicit value reference', () => {
    const result = compare(
      [rule()],
      [
        rule({
          annotations: [annotation('description', [{ kind: 'label', name: 'severity' }], 20)],
        }),
      ],
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'lost-value-reference',
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighLatency',
        annotation: 'description',
        beforeLocation: location,
        afterLocation: { line: 20, column: 5 },
      },
    ]);
  });

  it('ignores formatting changes, literal dollar signs, and literal text while preserving label references', () => {
    const before = rule({
      annotations: [
        annotation('description', [
          { kind: 'literal', text: 'Load is $value; ' },
          { kind: 'value' },
          { kind: 'label', name: 'instance' },
          { kind: 'literal', text: ' ({{ $value }})' },
        ]),
      ],
    });
    const after = rule({
      annotations: [
        annotation('description', [
          { kind: 'literal', text: 'Load is $value; ' },
          { kind: 'label', name: 'instance' },
          { kind: 'literal', text: ' (' },
          { kind: 'value' },
          { kind: 'literal', text: ')' },
        ]),
      ],
    });
    expect(compare([before], [after]).diagnostics).toEqual([]);
  });

  it('does not report loss when a second explicit value reference remains', () => {
    expect(
      compare(
        [rule({ annotations: [annotation('summary', [{ kind: 'value' }])] })],
        [
          rule({
            annotations: [
              annotation('summary', [{ kind: 'literal', text: 'value ' }, { kind: 'value' }]),
            ],
          }),
        ],
      ).diagnostics,
    ).toEqual([]);
  });

  it('matches file, group, alert and annotation identity and ignores removed annotations and alerts', () => {
    const old = rule({ annotations: [annotation('description', [{ kind: 'value' }])] });
    expect(compare([old], [rule({ group: 'worker', annotations: [] })]).diagnostics).toEqual([]);
    expect(
      compare([old], [rule({ file: 'rules/other.yml', annotations: [] })]).diagnostics,
    ).toEqual([]);
    expect(compare([old], [rule({ annotations: [] })]).diagnostics).toEqual([]);
    expect(compare([old], []).diagnostics).toEqual([]);
  });

  it('marks unsupported constructs inconclusive without exposing template contents', () => {
    const result = compare(
      [rule({ annotations: [annotation('description', [{ kind: 'value' }])] })],
      [rule({ annotations: [annotation('description', [{ kind: 'unsupported' }])] })],
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-template',
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighLatency',
        annotation: 'description',
        location,
        side: 'after',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('rendered secret');
  });

  it('returns inconclusive for incomplete inventories and rejects duplicate identities or malformed parts', () => {
    expect(
      comparePrometheusAlertTemplateValues({
        before: { complete: false, rules: [] },
        after: { complete: true, rules: [] },
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'incomplete-inventory' }] });
    expect(() => compare([rule(), rule()], [])).toThrow();
    expect(() =>
      compare(
        [
          rule({
            annotations: [annotation('description', [{ kind: 'value', text: 'secret' } as Part])],
          }),
        ],
        [],
      ),
    ).toThrow();
  });
});

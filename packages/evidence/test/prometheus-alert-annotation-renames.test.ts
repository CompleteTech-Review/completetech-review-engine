import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertAnnotationRenames } from '../src/prometheus-alert-annotation-renames.js';

type Rule = {
  ruleset: string;
  group: string;
  alert: string;
  file: string;
  line: number;
  annotations: readonly string[];
};
type Template = {
  receiver: string;
  ruleset: string;
  group: string;
  alert: string;
  reference: string;
  reads: readonly { key: string; optional?: boolean }[];
};
const rule = (overrides: Partial<Rule> = {}): Rule => ({
  ruleset: 'prod',
  group: 'api',
  alert: 'HighLatency',
  file: 'rules/old.yml',
  line: 10,
  annotations: ['summary', 'description'],
  ...overrides,
});
const template = (overrides: Partial<Template> = {}): Template => ({
  receiver: 'pager',
  ruleset: 'prod',
  group: 'api',
  alert: 'HighLatency',
  reference: 'templates/pager.tmpl:8',
  reads: [{ key: 'description' }],
  ...overrides,
});
const inventory = (rules: readonly Rule[], templates: readonly Template[]) => ({
  status: 'complete' as const,
  rules,
  templates,
});
const compare = (before: ReturnType<typeof inventory>, after: ReturnType<typeof inventory>) =>
  comparePrometheusAlertAnnotationRenames({ before, after });

describe('Prometheus alert annotation rename evidence', () => {
  it('ignores a coordinated rename while detecting a stale required consumer and retaining supplied references and locations', () => {
    const old = rule();
    const revised = rule({ file: 'rules/new.yml', line: 22, annotations: ['summary', 'details'] });
    const result = compare(
      inventory(
        [old],
        [template(), template({ receiver: 'email', reference: 'templates/mail.tmpl:4' })],
      ),
      inventory(
        [revised],
        [
          template({ reads: [{ key: 'details' }] }),
          template({ receiver: 'email', reference: 'templates/mail.tmpl:4' }),
        ],
      ),
    );
    expect(result).toMatchObject({
      status: 'compared',
      findings: [
        {
          receiver: 'email',
          reference: 'templates/mail.tmpl:4',
          key: 'description',
          previousLocation: { file: 'rules/old.yml', line: 10 },
          currentLocation: { file: 'rules/new.yml', line: 22 },
        },
      ],
    });
    expect(result.findings).toHaveLength(1);
  });

  it('matches alert names within their group and keeps receiver bindings separate', () => {
    const beforeRules = [rule(), rule({ group: 'worker', file: 'rules/worker.yml', line: 30 })];
    const afterRules = beforeRules.map((entry) => ({ ...entry, annotations: ['summary'] }));
    const result = compare(
      inventory(beforeRules, [
        template({ receiver: 'pager' }),
        template({ group: 'worker', receiver: 'mail', reference: 'worker.tmpl:2' }),
      ]),
      inventory(afterRules, [
        template({ receiver: 'pager' }),
        template({ group: 'worker', receiver: 'mail', reference: 'worker.tmpl:2' }),
      ]),
    );
    expect(result.findings.map(({ group, receiver }) => [group, receiver])).toEqual([
      ['api', 'pager'],
      ['worker', 'mail'],
    ]);
  });

  it('does not report optional guarded reads or bindings that are unchanged', () => {
    const old = rule();
    const revised = rule({ annotations: ['summary'] });
    const result = compare(
      inventory([old], [template({ reads: [{ key: 'description', optional: true }] })]),
      inventory([revised], [template({ reads: [{ key: 'description', optional: true }] })]),
    );
    expect(result.findings).toEqual([]);
  });

  it('returns incomplete without findings when either inventory is unavailable', () => {
    const result = compare(inventory([rule()], [template()]), {
      status: 'omitted',
      rules: [],
      templates: [],
    });
    expect(result).toMatchObject({ status: 'incomplete', unavailable: ['after'], findings: [] });
  });
});

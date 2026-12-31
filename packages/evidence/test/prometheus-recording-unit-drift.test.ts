import { describe, expect, it } from 'vitest';
import {
  comparePrometheusRecordingUnitDrift,
  type PrometheusRecordingUnitDriftSide,
} from '../src/index.js';

const rule = (metric: string, file = 'rules/app.yml', line = 2, group = 'app') => ({
  source: 'main',
  group,
  metric,
  file,
  line,
});
const reference = (
  consumer: string,
  metric: string,
  expectedUnit: string,
  file = 'dashboards/app.json',
) => ({
  consumer,
  metric,
  expectedUnit,
  file,
  line: 4,
});
const rules = (...entries: ReturnType<typeof rule>[]) => ({
  status: 'complete' as const,
  rules: entries,
});
const units = (...entries: { source: string; metric: string; unit: string }[]) => ({
  status: 'complete' as const,
  units: entries,
});
const consumers = (...entries: ReturnType<typeof reference>[]) => ({
  status: 'complete' as const,
  references: entries,
});
const side = (
  unit: string,
  refs: ReturnType<typeof reference>[],
): PrometheusRecordingUnitDriftSide => ({
  rules: rules(rule('http_request_duration')),
  units: units({ source: 'main', metric: 'http_request_duration', unit }),
  consumers: consumers(...refs),
});
const compare = (base: PrometheusRecordingUnitDriftSide, head: PrometheusRecordingUnitDriftSide) =>
  comparePrometheusRecordingUnitDrift({ base, head });

describe('Prometheus recording unit drift', () => {
  it('attributes changed producer units to each affected consumer', () => {
    const result = compare(
      side('seconds', [
        reference(
          'latency dashboard',
          'http_request_duration',
          'seconds',
          'dashboards/latency.json',
        ),
        reference('SLO query', 'http_request_duration', 'seconds', 'slo/latency.yml'),
      ]),
      side('milliseconds', [
        reference(
          'latency dashboard',
          'http_request_duration',
          'seconds',
          'dashboards/latency.json',
        ),
        reference('SLO query', 'http_request_duration', 'seconds', 'slo/latency.yml'),
      ]),
    );
    expect(result).toMatchObject({
      status: 'compared',
      findings: [
        {
          metric: 'http_request_duration',
          previousUnit: 'seconds',
          currentUnit: 'milliseconds',
          consumer: 'SLO query',
        },
        {
          metric: 'http_request_duration',
          previousUnit: 'seconds',
          currentUnit: 'milliseconds',
          consumer: 'latency dashboard',
        },
      ],
    });
  });

  it('does not report a coordinated producer and consumer unit update', () => {
    expect(
      compare(
        side('seconds', [reference('dashboard', 'http_request_duration', 'seconds')]),
        side('milliseconds', [reference('dashboard', 'http_request_duration', 'milliseconds')]),
      ).findings,
    ).toEqual([]);
  });

  it('does not pair a removed metric with a renamed metric', () => {
    const base = side('seconds', [reference('dashboard', 'http_request_duration', 'seconds')]);
    const head = {
      rules: rules(rule('http_request_duration_seconds')),
      units: units({ source: 'main', metric: 'http_request_duration_seconds', unit: 'seconds' }),
      consumers: consumers(reference('dashboard', 'http_request_duration_seconds', 'seconds')),
    };
    expect(compare(base, head).findings).toEqual([]);
  });

  it('marks producer attribution ambiguous across separate rule groups', () => {
    const base = side('seconds', [reference('dashboard', 'http_request_duration', 'seconds')]);
    const head = {
      rules: rules(
        rule('http_request_duration', 'rules/a.yml', 2, 'a'),
        rule('http_request_duration', 'rules/b.yml', 8, 'b'),
      ),
      units: units({ source: 'main', metric: 'http_request_duration', unit: 'milliseconds' }),
      consumers: consumers(reference('dashboard', 'http_request_duration', 'seconds')),
    };
    expect(compare(base, head)).toMatchObject({
      status: 'compared',
      ambiguous: [{ metric: 'http_request_duration' }],
    });
  });

  it('reports missing unit metadata as unresolved', () => {
    const result = compare(
      side('seconds', [reference('dashboard', 'http_request_duration', 'seconds')]),
      {
        rules: rules(rule('http_request_duration')),
        units: units(),
        consumers: consumers(reference('dashboard', 'http_request_duration', 'seconds')),
      },
    );
    expect(result).toMatchObject({
      status: 'incomplete',
      unavailable: [{ side: 'head', input: 'units', metric: 'http_request_duration' }],
    });
  });

  it('withholds comparison for an incomplete consumer inventory', () => {
    const head = {
      ...side('milliseconds', [reference('dashboard', 'http_request_duration', 'seconds')]),
      consumers: { status: 'incomplete' as const },
    };
    expect(
      compare(side('seconds', [reference('dashboard', 'http_request_duration', 'seconds')]), head),
    ).toMatchObject({
      status: 'incomplete',
      unavailable: [{ side: 'head', input: 'consumers' }],
      findings: [],
    });
  });

  it('is deterministic regardless of input ordering and rejects malformed input', () => {
    const first = side('seconds', [
      reference('b', 'http_request_duration', 'seconds'),
      reference('a', 'http_request_duration', 'seconds'),
    ]);
    const second = side('milliseconds', [
      reference('a', 'http_request_duration', 'seconds'),
      reference('b', 'http_request_duration', 'seconds'),
    ]);
    const firstReferences = first.consumers.status === 'complete' ? first.consumers.references : [];
    const secondRules = second.rules.status === 'complete' ? second.rules.rules : [];
    const secondReferences =
      second.consumers.status === 'complete' ? second.consumers.references : [];
    const reversedBase = {
      ...first,
      consumers: consumers(...firstReferences.slice().reverse()),
    };
    const reversedHead = {
      ...second,
      rules: rules(...secondRules.slice().reverse()),
      consumers: consumers(...secondReferences.slice().reverse()),
    };
    expect(compare(first, second)).toEqual(compare(reversedBase, reversedHead));
    expect(() =>
      compare({ ...first, rules: { status: 'complete', rules: [rule('../bad')] } }, second),
    ).toThrow('invalid normalized input');
  });
});

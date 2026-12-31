import { computeSpendSnapshot } from '@ctr/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { projectOverview } from '../app/dashboard-preview/overview-data';
import {
  ExampleOverviewPanels,
  OverviewPanels,
  UnavailableOverviewPanels,
} from '../app/dashboard-preview/overview-panels';

describe('organization overview panels', () => {
  it('labels the example and shows all spend and provider coverage values', () => {
    const html = renderToStaticMarkup(<ExampleOverviewPanels />);
    expect(html).toContain('Fictional example');
    expect(html).toContain('Committed');
    expect(html).toContain('$12.00');
    expect(html).toContain('Reserved');
    expect(html).toContain('$4.00');
    expect(html).toContain('Actual');
    expect(html).toContain('$9.00');
    expect(html).toContain('Provider health');
    expect(html).toContain('Degraded');
    expect(html).toContain('Model coverage');
    expect(html).toContain('Unavailable');
    expect(html).toContain('Example provider A · Example model A (v1): Available');
    expect(html).toContain('Example provider A · Example model A (v2): Unavailable');
  });

  it('shows admitted requests, only open reserves and actual usage down to one microdollar', () => {
    const spend = computeSpendSnapshot({
      reservations: [
        { status: 'settled', requestedCostMicros: 2_000_000, reservedCostMicros: 1_500_000 },
        { status: 'released', requestedCostMicros: 500_000, reservedCostMicros: 500_000 },
        { status: 'reserved', requestedCostMicros: 700_001, reservedCostMicros: 600_002 },
      ],
      settlements: [{ settledCostMicros: 1_000_000 }],
      usageEvents: [
        { kind: 'review', units: 1, costMicros: 1_000_000 },
        { kind: 'tool', units: 1, costMicros: 1 },
      ],
    });
    const data = projectOverview({ spend, providers: [], models: [] });
    const html = renderToStaticMarkup(<OverviewPanels data={data} />);
    expect(html).toContain('<dt>Committed</dt><dd>$3.200001</dd>');
    expect(html).toContain('<dt>Reserved</dt><dd>$0.600002</dd>');
    expect(html).toContain('<dt>Actual</dt><dd>$1.000001</dd>');
    expect(html).toContain('overlap and should not be added together');
    expect(html).toContain('No provider health observations');
    expect(html).toContain('No model coverage observations');
  });

  it('keeps health independent of coverage for each provider, model and revision', () => {
    const data = projectOverview({
      spend: null,
      providers: [
        { provider: 'North', health: 'healthy' },
        { provider: 'South', health: 'degraded' },
        { provider: 'West', health: null },
      ],
      models: [
        { provider: 'North', model: 'Atlas', modelRevision: 'r1', available: true },
        { provider: 'North', model: 'Atlas', modelRevision: 'r2', available: false },
        { provider: 'South', model: 'Atlas', modelRevision: 'r2', available: true },
        { provider: 'South', model: 'Echo', modelRevision: 'r1', available: null },
      ],
    });
    const html = renderToStaticMarkup(<OverviewPanels data={data} />);
    expect(html).toContain('Spend data is unavailable');
    expect(html).not.toContain('$');
    expect(html).toContain('North: Healthy');
    expect(html).toContain('South: Degraded');
    expect(html).toContain('West: Not observed');
    expect(html).toContain('North · Atlas (r1): Available');
    expect(html).toContain('North · Atlas (r2): Unavailable');
    expect(html).toContain('South · Atlas (r2): Available');
    expect(html).toContain('South · Echo (r1): Not observed');
  });

  it('shows genuine zeros and observed coverage even without health observations', () => {
    const data = projectOverview({
      spend: computeSpendSnapshot({}),
      providers: [],
      models: [{ provider: 'North', model: 'Echo', modelRevision: 'v2', available: false }],
    });
    const html = renderToStaticMarkup(<OverviewPanels data={data} />);
    expect(html.match(/<dd>\$0\.00<\/dd>/g)).toHaveLength(3);
    expect(html).not.toContain('Spend data is unavailable');
    expect(html).toContain('No provider health observations');
    expect(html).not.toContain('Healthy');
    expect(html).toContain('North · Echo (v2): Unavailable');
  });

  it('preserves every digit of a large total and shows health without coverage', () => {
    const data = projectOverview({
      spend: computeSpendSnapshot({
        usageEvents: [{ kind: 'review', units: 1, costMicros: Number.MAX_SAFE_INTEGER }],
      }),
      providers: [{ provider: 'North', health: 'unhealthy' }],
      models: [],
    });
    const html = renderToStaticMarkup(<OverviewPanels data={data} />);
    expect(html).toContain('<dt>Actual</dt><dd>$9007199254.740991</dd>');
    expect(html).toContain('North: Unhealthy');
    expect(html).toContain('No model coverage observations');
    expect(html).not.toContain('Unavailable');
  });

  it('keeps event attribution and extra diagnostics out of both display data and markup', () => {
    const spend = computeSpendSnapshot({
      usageEvents: [
        {
          kind: 'model',
          units: 1,
          costMicros: 1,
          details: { model: 'internal-model', trace: 'internal-event' },
        },
      ],
    });
    const provider = {
      provider: 'North',
      health: 'healthy',
      diagnostic: 'internal-health',
    } as const;
    const pin = {
      provider: 'North',
      model: 'Echo',
      modelRevision: 'r1',
      available: true,
      reason: 'internal-reason',
    };
    const data = projectOverview({ spend, providers: [provider], models: [pin] });
    expect(JSON.stringify(data)).not.toContain('internal-');
    const html = renderToStaticMarkup(<OverviewPanels data={data} />);
    expect(html).not.toContain('internal-');
    expect(html).toContain('<dt>Actual</dt><dd>$0.000001</dd>');
  });

  it('does not present example values as live organization data', () => {
    const html = renderToStaticMarkup(<UnavailableOverviewPanels />);
    expect(html).toContain('Spend data is unavailable');
    expect(html).toContain('Provider health and model coverage data is unavailable');
    expect(html).not.toContain('$12.00');
    expect(html).not.toContain('Degraded');
    expect(html).not.toContain('Fictional example');
    expect(html).not.toContain('Example provider');
    expect(html).not.toContain('$');
  });
});

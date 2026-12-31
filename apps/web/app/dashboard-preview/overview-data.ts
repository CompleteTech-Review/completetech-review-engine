import { computeSpendSnapshot, type SpendSnapshot } from '@ctr/core';

export type OverviewData = {
  readonly spend: Readonly<
    Pick<SpendSnapshot, 'committedMicros' | 'reservedMicros' | 'actualMicros'>
  > | null;
  readonly providers: readonly {
    readonly provider: string;
    readonly health: 'healthy' | 'degraded' | 'unhealthy' | null;
  }[];
  readonly models: readonly {
    readonly provider: string;
    readonly model: string;
    readonly modelRevision: string;
    readonly available: boolean | null;
  }[];
};

// Structural typing permits richer inputs. Copy only the fields intended for display.
export function projectOverview({ spend, providers, models }: OverviewData): OverviewData {
  return {
    spend:
      spend === null
        ? null
        : {
            committedMicros: spend.committedMicros,
            reservedMicros: spend.reservedMicros,
            actualMicros: spend.actualMicros,
          },
    providers: providers.map(({ provider, health }) => ({ provider, health })),
    models: models.map(({ provider, model, modelRevision, available }) => ({
      provider,
      model,
      modelRevision,
      available,
    })),
  };
}

export function exampleOverviewData(): OverviewData {
  return projectOverview({
    spend: computeSpendSnapshot({
      reservations: [
        { status: 'settled', requestedCostMicros: 8_000_000, reservedCostMicros: 8_000_000 },
        { status: 'reserved', requestedCostMicros: 4_000_000, reservedCostMicros: 4_000_000 },
      ],
      usageEvents: [
        { kind: 'model', units: 1, costMicros: 8_000_000 },
        { kind: 'review', units: 1, costMicros: 1_000_000 },
      ],
    }),
    providers: [
      { provider: 'Example provider A', health: 'healthy' },
      { provider: 'Example provider B', health: 'degraded' },
    ],
    models: [
      {
        provider: 'Example provider A',
        model: 'Example model A',
        modelRevision: 'v1',
        available: true,
      },
      {
        provider: 'Example provider A',
        model: 'Example model A',
        modelRevision: 'v2',
        available: false,
      },
      {
        provider: 'Example provider B',
        model: 'Example model B',
        modelRevision: 'v1',
        available: true,
      },
    ],
  });
}

import { readSpendHeadroom, registryProviderFingerprint } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import {
  admitReservation,
  type PreflightEvidence,
  type PreflightRequest,
  type PreflightSelection,
} from '../src/reservation-preflight.js';

const fixedNow = 1_800_000_000_000;
const tenantId = '11111111-1111-4111-8111-111111111111';
const fallbackReservationId = '33333333-3333-4333-8333-333333333333';

const preferredRef = {
  modelId: 'aaaa1111-1111-4111-8111-111111111111',
  modelVersion: 1,
};
const fallbackRef = {
  modelId: 'bbbb2222-2222-4222-8222-222222222222',
  modelVersion: 2,
};

const openaiFingerprint = registryProviderFingerprint('openai');
const anthropicFingerprint = registryProviderFingerprint('anthropic');

const originalSelection: PreflightSelection = {
  tenantId,
  connectionId: 'conn-openai',
  connectionVersion: 1,
  providerId: 'openai',
  modelId: preferredRef.modelId,
  modelVersion: preferredRef.modelVersion,
  modelAlias: 'preferred-alias',
  region: 'us',
};

const fallbackSelection: PreflightSelection = {
  tenantId,
  connectionId: 'conn-anthropic',
  connectionVersion: 3,
  providerId: 'anthropic',
  modelId: fallbackRef.modelId,
  modelVersion: fallbackRef.modelVersion,
  modelAlias: 'fallback-alias',
  region: 'eu',
};

type HeadroomRow = {
  status: string;
  reservation_remaining_micros: string | number;
  run_remaining_micros: string | number | null;
  daily_remaining_micros: string | number | null;
  monthly_remaining_micros: string | number | null;
};

const headroomRow = (overrides: Partial<HeadroomRow> = {}): HeadroomRow => ({
  status: 'reserved',
  reservation_remaining_micros: '150',
  run_remaining_micros: '100',
  daily_remaining_micros: null,
  monthly_remaining_micros: null,
  ...overrides,
});

function selectFallback() {
  const decision = decideFallbackSubstitution({
    approved: [preferredRef, fallbackRef],
    snapshot: [
      {
        reference: preferredRef,
        providerId: 'openai',
        providerFingerprint: openaiFingerprint,
        available: true,
      },
      {
        reference: fallbackRef,
        providerId: 'anthropic',
        providerFingerprint: anthropicFingerprint,
        available: true,
      },
    ],
    blockedProviders: [],
    blockedModels: [],
    otherReviewerFingerprints: [openaiFingerprint],
  });
  expect(decision).toEqual({
    outcome: 'substituted',
    selected: fallbackRef,
    providerFingerprint: anthropicFingerprint,
    rejected: [{ reference: preferredRef, reason: 'not_independent' }],
  });
  if (decision.outcome !== 'substituted') {
    throw new Error('Expected fallback substitution');
  }
  return decision;
}

const wrap = <T>(selection: PreflightSelection, value: T) => ({
  selection: { ...selection },
  checkedAt: fixedNow - 10,
  validUntil: fixedNow + 10_000,
  value,
});

function createFixture(options?: {
  row?: HeadroomRow;
  evidenceSelection?: PreflightSelection;
  overrideKind?: keyof PreflightEvidence;
  overrideSelection?: PreflightSelection;
  health?: 'healthy' | 'unhealthy' | 'unknown';
  onReadEvidence?: () => void;
}) {
  const row = options?.row ?? headroomRow();
  const baseSelection = options?.evidenceSelection ?? fallbackSelection;
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    expect(sql.trimStart().startsWith('SELECT ')).toBe(true);
    expect(values).toEqual([tenantId, fallbackReservationId]);
    return { rows: [row] } as never;
  });
  const queries = { query };

  const readEvidence = vi.fn(async (): Promise<PreflightEvidence> => {
    const spend = await readSpendHeadroom(queries, tenantId, fallbackReservationId);
    const evidence: PreflightEvidence = {
      authorization: wrap(baseSelection, true),
      capabilities: wrap(baseSelection, { streaming: true, structuredOutput: true }),
      region: wrap(baseSelection, [baseSelection.region]),
      spend: wrap(baseSelection, spend),
      health: wrap(baseSelection, options?.health ?? 'healthy'),
    };
    if (options?.overrideKind && options.overrideSelection) {
      evidence[options.overrideKind] = {
        ...evidence[options.overrideKind],
        selection: { ...options.overrideSelection },
      } as never;
    }
    options?.onReadEvidence?.();
    return evidence;
  });

  const reserve = vi.fn(
    async (_request: Readonly<PreflightRequest>) => 'synthetic-fallback-reservation',
  );

  return { deps: { readEvidence, reserve }, query };
}

describe('fallback preflight replay', () => {
  it('admits a distinct approved replacement using local evidence readers without authorizing spending during selection', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const fixture = createFixture();
      const decision = selectFallback();

      // Selection alone performs no evidence read, headroom query, or reservation.
      expect(fixture.query).not.toHaveBeenCalled();
      expect(fixture.deps.readEvidence).not.toHaveBeenCalled();
      expect(fixture.deps.reserve).not.toHaveBeenCalled();

      const request: PreflightRequest = {
        selection: {
          ...fallbackSelection,
          modelId: decision.selected.modelId,
          modelVersion: decision.selected.modelVersion,
        },
        operation: 'invoke',
        maxCostMicros: 100,
        requireStructuredOutput: true,
      };

      expect(await admitReservation(request, fixture.deps)).toEqual({
        allowed: true,
        reservation: 'synthetic-fallback-reservation',
      });
      expect(fixture.query).toHaveBeenCalledOnce();
      expect(fixture.deps.readEvidence).toHaveBeenCalledOnce();
      expect(fixture.deps.reserve).toHaveBeenCalledOnce();
      expect(fixture.deps.reserve.mock.calls[0]?.[0]).toEqual(request);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(['authorization', 'capabilities', 'region', 'spend', 'health'] as const)(
    'rejects an original-route observation substituted into %s evidence without reserving',
    async (kind) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
      try {
        const decision = selectFallback();
        const fixture = createFixture({
          overrideKind: kind,
          overrideSelection: originalSelection,
        });
        const request: PreflightRequest = {
          selection: {
            ...fallbackSelection,
            modelId: decision.selected.modelId,
            modelVersion: decision.selected.modelVersion,
          },
          operation: 'invoke',
          maxCostMicros: 100,
        };

        expect(await admitReservation(request, fixture.deps)).toEqual({
          allowed: false,
          reason: kind,
        });
        expect(fixture.deps.readEvidence).toHaveBeenCalledOnce();
        expect(fixture.deps.reserve).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    },
  );

  it('denies a changed connection version on the same fallback model without reserving', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const decision = selectFallback();
      const fixture = createFixture({ evidenceSelection: fallbackSelection });
      const request: PreflightRequest = {
        selection: {
          ...fallbackSelection,
          modelId: decision.selected.modelId,
          modelVersion: decision.selected.modelVersion,
          connectionVersion: fallbackSelection.connectionVersion + 1,
        },
        operation: 'invoke',
        maxCostMicros: 100,
      };

      expect(await admitReservation(request, fixture.deps)).toEqual({
        allowed: false,
        reason: 'authorization',
      });
      expect(fixture.deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('never authorizes spending from selection alone when fallback spend or health fails preflight', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const decision = selectFallback();
      const request: PreflightRequest = {
        selection: {
          ...fallbackSelection,
          modelId: decision.selected.modelId,
          modelVersion: decision.selected.modelVersion,
        },
        operation: 'invoke',
        maxCostMicros: 100,
      };

      const lowSpend = createFixture({
        row: headroomRow({ reservation_remaining_micros: '99' }),
      });
      expect(await admitReservation(request, lowSpend.deps)).toEqual({
        allowed: false,
        reason: 'spend',
      });
      expect(lowSpend.deps.reserve).not.toHaveBeenCalled();

      const unhealthy = createFixture({ health: 'unhealthy' });
      expect(await admitReservation(request, unhealthy.deps)).toEqual({
        allowed: false,
        reason: 'health',
      });
      expect(unhealthy.deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('does not reserve when cancelled before reservation begins', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const decision = selectFallback();
      const controller = new AbortController();
      const fixture = createFixture({
        onReadEvidence: () => controller.abort(),
      });
      const request: PreflightRequest = {
        selection: {
          ...fallbackSelection,
          modelId: decision.selected.modelId,
          modelVersion: decision.selected.modelVersion,
        },
        operation: 'invoke',
        maxCostMicros: 100,
      };

      expect(await admitReservation(request, fixture.deps, controller.signal)).toEqual({
        allowed: false,
        reason: 'cancelled',
      });
      expect(fixture.deps.reserve).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('fails closed on an ambiguous reserve failure without attempting a second reservation', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const decision = selectFallback();
      const fixture = createFixture();
      fixture.deps.reserve.mockRejectedValueOnce(new Error('synthetic connection reset'));
      const request: PreflightRequest = {
        selection: {
          ...fallbackSelection,
          modelId: decision.selected.modelId,
          modelVersion: decision.selected.modelVersion,
        },
        operation: 'invoke',
        maxCostMicros: 100,
      };

      const result = await admitReservation(request, fixture.deps);
      expect(result).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(fixture.deps.reserve).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });
});

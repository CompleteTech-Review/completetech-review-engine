import { describe, expect, it, vi } from 'vitest';
import {
  admitReservation,
  type PreflightEvidence,
  type PreflightRequest,
  type PreflightSelection,
} from '../src/reservation-preflight.js';

const fixedNow = 1_800_000_000_000;
const selection: PreflightSelection = {
  tenantId: 'tenant',
  connectionId: 'connection',
  connectionVersion: 3,
  providerId: 'mock',
  modelId: 'model',
  modelVersion: 7,
  modelAlias: 'alias',
  region: 'eu',
};
const request: PreflightRequest = {
  selection,
  operation: 'stream',
  maxCostMicros: 10,
};
const item = <T>(value: T, version = selection.modelVersion) => ({
  selection: { ...selection, modelVersion: version },
  checkedAt: fixedNow - 100,
  validUntil: fixedNow + 100,
  value,
});
const validEvidence = (): PreflightEvidence => ({
  authorization: item(true),
  capabilities: item({ streaming: true, structuredOutput: true }),
  region: item(['eu']),
  spend: item({
    status: 'reserved',
    reservationRemainingMicros: 10,
    runRemainingMicros: null,
    dailyRemainingMicros: null,
    monthlyRemainingMicros: null,
  }),
  health: item('healthy'),
});
const setup = (evidence: PreflightEvidence) => ({
  readEvidence: vi.fn(async () => evidence),
  reserve: vi.fn(async () => 'reservation'),
});

describe('reservation preflight denial precedence', () => {
  it('reports the first failed check in validation order and admits once after progressive repair', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const evidence = validEvidence();
      evidence.authorization.value = false;
      evidence.capabilities.value.streaming = false;
      evidence.region.value = ['us'];
      evidence.spend.value.reservationRemainingMicros = 9;
      evidence.health.value = 'unhealthy';
      const deps = setup(evidence);

      for (const reason of [
        'authorization',
        'capabilities',
        'region',
        'spend',
        'health',
      ] as const) {
        expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason });
        expect(deps.reserve).not.toHaveBeenCalled();
        if (reason === 'authorization') evidence.authorization.value = true;
        if (reason === 'capabilities') evidence.capabilities.value.streaming = true;
        if (reason === 'region') evidence.region.value = ['eu'];
        if (reason === 'spend') evidence.spend.value.reservationRemainingMicros = 10;
        if (reason === 'health') evidence.health.value = 'healthy';
      }

      expect(await admitReservation(request, deps)).toEqual({
        allowed: true,
        reservation: 'reservation',
      });
      expect(deps.reserve).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects evidence mixed across model versions, even when the mismatched item is otherwise valid', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const evidence = validEvidence();
      evidence.health = item('healthy', selection.modelVersion + 1);
      const deps = setup(evidence);
      expect(await admitReservation(request, deps)).toEqual({ allowed: false, reason: 'health' });
      expect(deps.reserve).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('checks streaming for stream and structured output for invoke only when requested', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const streamEvidence = validEvidence();
      streamEvidence.capabilities.value.streaming = false;
      const streamDeps = setup(streamEvidence);
      expect(await admitReservation(request, streamDeps)).toEqual({
        allowed: false,
        reason: 'capabilities',
      });
      expect(streamDeps.reserve).not.toHaveBeenCalled();

      const invokeEvidence = validEvidence();
      invokeEvidence.capabilities.value.structuredOutput = false;
      const invokeDeps = setup(invokeEvidence);
      expect(
        await admitReservation(
          { ...request, operation: 'invoke', requireStructuredOutput: true },
          invokeDeps,
        ),
      ).toEqual({ allowed: false, reason: 'capabilities' });
      expect(invokeDeps.reserve).not.toHaveBeenCalled();

      invokeEvidence.capabilities.value.structuredOutput = false;
      const plainInvokeDeps = setup(invokeEvidence);
      expect(await admitReservation({ ...request, operation: 'invoke' }, plainInvokeDeps)).toEqual({
        allowed: true,
        reservation: 'reservation',
      });
      expect(plainInvokeDeps.reserve).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('admits exact spend headroom and refuses one micro above it', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const exactDeps = setup(validEvidence());
      expect(await admitReservation(request, exactDeps)).toEqual({
        allowed: true,
        reservation: 'reservation',
      });
      expect(exactDeps.reserve).toHaveBeenCalledOnce();

      const overEvidence = validEvidence();
      overEvidence.spend.value.reservationRemainingMicros = 9;
      const overDeps = setup(overEvidence);
      expect(await admitReservation(request, overDeps)).toEqual({
        allowed: false,
        reason: 'spend',
      });
      expect(overDeps.reserve).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('distinguishes cancellation while evidence is pending from a supplier failure', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    try {
      const controller = new AbortController();
      let finishRead!: (evidence: PreflightEvidence) => void;
      const pendingDeps = {
        readEvidence: vi.fn(
          () => new Promise<PreflightEvidence>((resolve) => (finishRead = resolve)),
        ),
        reserve: vi.fn(async () => 'reservation'),
      };
      const pending = admitReservation(request, pendingDeps, controller.signal);
      await Promise.resolve();
      controller.abort();
      expect(await pending).toEqual({ allowed: false, reason: 'cancelled' });
      finishRead(validEvidence());
      expect(pendingDeps.reserve).not.toHaveBeenCalled();

      const failedDeps = {
        readEvidence: vi.fn(async () => {
          throw new Error('supplier detail');
        }),
        reserve: vi.fn(async () => 'reservation'),
      };
      expect(await admitReservation(request, failedDeps)).toEqual({
        allowed: false,
        reason: 'unavailable',
      });
      expect(failedDeps.reserve).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { runEngineSmoke, EngineSmokeError } from '../src/engine-smoke.js';

describe('offline evaluation engine smoke', () => {
  it('runs both mock corpora and readiness policy without hiding known misses', async () => {
    const report = await runEngineSmoke({ budgetMs: 1000, clock: () => 10 });
    expect(report.behavioral.cases).toEqual({ executed: 1, total: 1 });
    expect(report.markdown.cases).toEqual({ executed: 1, total: 1 });
    expect(report.quality.cases).toEqual({ executed: 2, total: 2 });
    expect(report.quality.metrics).toMatchObject({ falseNegatives: 2, truePositives: 0 });
    expect(report.quality.metricAvailability).toBe('available');
    expect(report.readiness).toEqual({ executed: 10, total: 10, mismatches: 0 });
    expect(report.elapsedMs).toBe(0);
    expect(report.budgetMs).toBe(1000);
  }, 30000);

  it('accepts the exact budget boundary and rejects an exceeded budget', async () => {
    const times = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 15];
    const report = await runEngineSmoke({ budgetMs: 10, clock: () => times.shift()! });
    expect(report.elapsedMs).toBe(10);
    const tooSlow = [5, 5, 5, 5, 15.001];
    await expect(
      runEngineSmoke({ budgetMs: 10, clock: () => tooSlow.shift()! }),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
  }, 30000);

  it('rejects invalid budgets and invalid monotonic clock readings', async () => {
    await expect(runEngineSmoke({ budgetMs: 0 })).rejects.toBeInstanceOf(EngineSmokeError);
    const backwards = [2, 1];
    await expect(
      runEngineSmoke({ budgetMs: 10, clock: () => backwards.shift()! }),
    ).rejects.toBeInstanceOf(EngineSmokeError);
  }, 30000);
});

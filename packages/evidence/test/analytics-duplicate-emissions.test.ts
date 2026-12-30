import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_DUPLICATE_EMISSIONS_VERSION,
  findAnalyticsDuplicateEmissions,
  type AnalyticsEmissionOccurrence,
} from '../src/analytics-duplicate-emissions.js';

const occurrence = (
  action: string,
  event: string,
  executionPath: string | null,
  path: string,
  line: number,
  expectsSingleEmission = true,
): AnalyticsEmissionOccurrence => ({
  action,
  event,
  executionPath,
  source: { path, line },
  expectsSingleEmission,
});

const compare = (
  before: readonly AnalyticsEmissionOccurrence[],
  after: readonly AnalyticsEmissionOccurrence[],
) => findAnalyticsDuplicateEmissions({ before, after });

describe('analytics duplicate emissions', () => {
  it('reports an added second handler with stable source witnesses', () => {
    const result = compare(
      [occurrence('checkout', 'purchase', 'submit', 'src/checkout.ts', 10)],
      [
        occurrence('checkout', 'purchase', 'submit', 'src/checkout.ts', 10),
        occurrence('checkout', 'purchase', 'submit', 'src/metrics.ts', 24),
      ],
    );
    expect(result).toEqual({
      validatorVersion: ANALYTICS_DUPLICATE_EMISSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'duplicate-emission',
          action: 'checkout',
          event: 'purchase',
          executionPath: 'submit',
          beforeCount: 1,
          afterCount: 2,
          addedOccurrences: [{ path: 'src/metrics.ts', line: 24 }],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not combine mutually exclusive conditional alternatives', () => {
    const result = compare(
      [],
      [
        occurrence('checkout', 'purchase', 'mobile', 'src/mobile.ts', 8),
        occurrence('checkout', 'purchase', 'desktop', 'src/desktop.ts', 12),
      ],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps independent actions separate even when they share an event name', () => {
    const result = compare(
      [],
      [
        occurrence('open-settings', 'screen_view', 'default', 'src/settings.ts', 4),
        occurrence('open-help', 'screen_view', 'default', 'src/help.ts', 9),
      ],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('deduplicates extraction repeats and reports only new multiplicity beyond one', () => {
    const original = occurrence('save', 'saved', 'success', 'src/save.ts', 20);
    const added = occurrence('save', 'saved', 'success', 'src/observer.ts', 31);
    expect(
      compare([original, original], [original, original, added, added]).diagnostics,
    ).toMatchObject([
      { beforeCount: 1, afterCount: 2, addedOccurrences: [{ path: 'src/observer.ts', line: 31 }] },
    ]);
    const twoBefore = [original, added];
    const third = occurrence('save', 'saved', 'success', 'src/audit.ts', 42);
    expect(compare(twoBefore, [...twoBefore, third]).diagnostics).toMatchObject([
      { beforeCount: 2, afterCount: 3, addedOccurrences: [{ path: 'src/audit.ts', line: 42 }] },
    ]);
  });

  it('does not report moved locations as added handlers', () => {
    const result = compare(
      [occurrence('save', 'saved', 'success', 'src/old.ts', 20)],
      [occurrence('save', 'saved', 'success', 'src/new.ts', 22)],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('marks unresolved paths inconclusive and does not infer shared execution', () => {
    const result = compare(
      [],
      [
        occurrence('save', 'saved', null, 'src/a.ts', 20),
        occurrence('save', 'saved', null, 'src/b.ts', 30),
      ],
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-execution-path',
        action: 'save',
        event: 'saved',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('requires the caller to expect one emission', () => {
    const result = compare(
      [],
      [
        occurrence('fanout', 'message_sent', 'each-recipient', 'src/send.ts', 3, false),
        occurrence('fanout', 'message_sent', 'each-recipient', 'src/worker.ts', 7, false),
      ],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('validates inputs and produces order-independent diagnostics', () => {
    const a = occurrence('save', 'saved', 'success', 'src/a.ts', 1);
    const b = occurrence('save', 'saved', 'success', 'src/b.ts', 2);
    expect(compare([], [a, b])).toEqual(compare([], [b, a]));
    expect(() =>
      compare([], [occurrence('bad action', 'saved', 'success', 'src/a.ts', 1)]),
    ).toThrow();
    expect(() => compare([], [occurrence('save', 'saved', 'success', '../a.ts', 1)])).toThrow();
    expect(() =>
      compare(
        [],
        Array.from({ length: 1001 }, (_, i) =>
          occurrence('save', 'saved', `path${i}`, 'src/a.ts', 1),
        ),
      ),
    ).toThrow('invalid or oversized input');
  });
});

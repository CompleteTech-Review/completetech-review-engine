import { describe, expect, it } from 'vitest';
import {
  I18NEXT_NESTING_MULTIPLICITY_LIMITS,
  I18NEXT_NESTING_MULTIPLICITY_VERSION,
  compareI18nextNestingMultiplicity,
  type I18nextNestingBindingValue,
  type I18nextNestingCallObservation,
  type I18nextNestingKey,
  type I18nextNestingProvenance,
} from '../src/i18next-nesting-multiplicity.js';

const key = (locale: string, namespace: string, ...keyPath: string[]): I18nextNestingKey => ({
  locale,
  namespace,
  keyPath,
});

const target = (namespace: string, ...keyPath: string[]) => ({
  namespace,
  keyPath,
});

const loc = (file: string, line: number, column?: number): I18nextNestingProvenance =>
  column === undefined ? { file, line } : { file, line, column };

const staticCall = (
  message: I18nextNestingKey,
  ref: { namespace: string; keyPath: readonly string[] },
  provenance: I18nextNestingProvenance,
  args?: Record<string, I18nextNestingBindingValue>,
): I18nextNestingCallObservation => ({
  message,
  target: ref,
  ...(args === undefined ? {} : { arguments: args }),
  provenance,
});

describe('i18next nesting multiplicity', () => {
  it('detects repeated nested calls with identical bindings even when referenced key set is unchanged', () => {
    const sourceMsg = key('en', 'billing', 'summary');
    const targetMsg = key('fr', 'billing', 'summary');
    const ref = target('common', 'terms');

    const result = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [staticCall(sourceMsg, ref, loc('en/billing.json', 10, 5), { plan: 'pro' })],
      targetCalls: [
        staticCall(targetMsg, ref, loc('fr/billing.json', 12, 4), { plan: 'pro' }),
        staticCall(targetMsg, ref, loc('fr/billing.json', 12, 30), { plan: 'pro' }),
      ],
    });

    expect(result.validatorVersion).toBe(I18NEXT_NESTING_MULTIPLICITY_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.uncertainty).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      status: 'repeated-call',
      sourceMessage: sourceMsg,
      targetMessage: targetMsg,
      target: ref,
      arguments: { plan: 'pro' },
      expectedCount: 1,
      observedCount: 2,
      sourceProvenance: [loc('en/billing.json', 10, 5)],
      targetProvenance: [loc('fr/billing.json', 12, 4), loc('fr/billing.json', 12, 30)],
    });
  });

  it('ignores call order and normalizes argument object key order', () => {
    const sourceMsg = key('en', 'ui', 'banner');
    const targetMsg = key('de', 'ui', 'banner');
    const first = target('common', 'greeting');
    const second = target('common', 'action');

    const result = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'de',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [
        staticCall(sourceMsg, first, loc('en/ui.json', 4, 1), { name: 'Ada', count: 2 }),
        staticCall(sourceMsg, second, loc('en/ui.json', 5, 1)),
      ],
      targetCalls: [
        staticCall(targetMsg, second, loc('de/ui.json', 9, 1), {}),
        staticCall(targetMsg, first, loc('de/ui.json', 8, 1), { count: 2, name: 'Ada' }),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toHaveLength(2);
    expect(result.findings.every((finding) => finding.status === 'unchanged')).toBe(true);
    expect(result.findings.every((finding) => finding.expectedCount === 1)).toBe(true);
    expect(result.findings.every((finding) => finding.observedCount === 1)).toBe(true);
  });

  it('distinguishes repeated references with different argument bindings from duplicates', () => {
    const sourceMsg = key('en', 'checkout', 'notice');
    const targetMsg = key('fr', 'checkout', 'notice');
    const ref = target('common', 'link');

    const unchanged = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [
        staticCall(sourceMsg, ref, loc('en/checkout.json', 3, 1), { role: 'privacy' }),
        staticCall(sourceMsg, ref, loc('en/checkout.json', 3, 25), { role: 'terms' }),
      ],
      targetCalls: [
        staticCall(targetMsg, ref, loc('fr/checkout.json', 3, 1), { role: 'terms' }),
        staticCall(targetMsg, ref, loc('fr/checkout.json', 3, 25), { role: 'privacy' }),
      ],
    });

    expect(unchanged.status).toBe('checked');
    expect(unchanged.findings).toHaveLength(2);
    expect(unchanged.findings.every((finding) => finding.status === 'unchanged')).toBe(true);

    const drifted = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [
        staticCall(sourceMsg, ref, loc('en/checkout.json', 3, 1), { role: 'privacy' }),
        staticCall(sourceMsg, ref, loc('en/checkout.json', 3, 25), { role: 'terms' }),
      ],
      targetCalls: [
        staticCall(targetMsg, ref, loc('fr/checkout.json', 3, 1), { role: 'privacy' }),
        staticCall(targetMsg, ref, loc('fr/checkout.json', 3, 25), { role: 'privacy' }),
      ],
    });

    expect(drifted.status).toBe('checked');
    expect(drifted.findings).toEqual([
      expect.objectContaining({
        status: 'repeated-call',
        arguments: { role: 'privacy' },
        expectedCount: 1,
        observedCount: 2,
      }),
      expect.objectContaining({
        status: 'dropped-call',
        arguments: { role: 'terms' },
        expectedCount: 1,
        observedCount: 0,
      }),
    ]);
  });

  it('keeps identical keys across namespaces distinct for both messages and targets', () => {
    const sourceA = key('en', 'alpha', 'title');
    const sourceB = key('en', 'beta', 'title');
    const targetA = key('fr', 'alpha', 'title');
    const targetB = key('fr', 'beta', 'title');
    const refA = target('alpha', 'label');
    const refB = target('beta', 'label');

    const result = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [
        staticCall(sourceA, refA, loc('en/alpha.json', 1)),
        staticCall(sourceB, refB, loc('en/beta.json', 1)),
      ],
      targetCalls: [
        staticCall(targetA, refA, loc('fr/alpha.json', 1)),
        staticCall(targetB, refA, loc('fr/beta.json', 1)),
        staticCall(targetB, refB, loc('fr/beta.json', 2)),
      ],
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toEqual([
      expect.objectContaining({
        sourceMessage: sourceA,
        targetMessage: targetA,
        target: refA,
        status: 'unchanged',
        expectedCount: 1,
        observedCount: 1,
      }),
      expect.objectContaining({
        sourceMessage: sourceB,
        targetMessage: targetB,
        target: refA,
        status: 'added-call',
        expectedCount: 0,
        observedCount: 1,
      }),
      expect.objectContaining({
        sourceMessage: sourceB,
        targetMessage: targetB,
        target: refB,
        status: 'unchanged',
        expectedCount: 1,
        observedCount: 1,
      }),
    ]);
  });

  it('supports evaluating multiple target locales independently and rejects mismatched locales', () => {
    const sourceMsg = key('en', 'home', 'welcome');
    const ref = target('common', 'brand');
    const sourceCalls = [staticCall(sourceMsg, ref, loc('en/home.json', 2))];

    const fr = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls,
      targetCalls: [staticCall(key('fr', 'home', 'welcome'), ref, loc('fr/home.json', 2))],
    });

    const es = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'es',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls,
      targetCalls: [
        staticCall(key('es', 'home', 'welcome'), ref, loc('es/home.json', 2, 1)),
        staticCall(key('es', 'home', 'welcome'), ref, loc('es/home.json', 2, 20)),
      ],
    });

    expect(fr.findings[0]?.status).toBe('unchanged');
    expect(es.findings[0]).toMatchObject({
      status: 'repeated-call',
      expectedCount: 1,
      observedCount: 2,
    });

    expect(() =>
      compareI18nextNestingMultiplicity({
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceComplete: true,
        targetComplete: true,
        sourceCalls,
        targetCalls: [staticCall(key('de', 'home', 'welcome'), ref, loc('de/home.json', 2))],
      }),
    ).toThrow(/locale/i);
  });

  it('treats dynamic targets, unresolved namespaces, and incomplete parsing as unknown while preserving provenance', () => {
    const sourceDynamic = key('en', 'alerts', 'dynamic');
    const targetDynamic = key('fr', 'alerts', 'dynamic');
    const sourceClean = key('en', 'alerts', 'clean');
    const targetClean = key('fr', 'alerts', 'clean');
    const ref = target('common', 'ok');

    const withDynamic = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls: [
        staticCall(sourceDynamic, ref, loc('en/alerts.json', 4)),
        staticCall(sourceClean, ref, loc('en/alerts.json', 10)),
      ],
      targetCalls: [
        {
          kind: 'dynamic',
          message: targetDynamic,
          provenance: loc('fr/alerts.json', 4, 3),
        },
        {
          kind: 'unresolved-namespace',
          message: targetDynamic,
          keyPath: ['maybe'],
          provenance: loc('fr/alerts.json', 5, 3),
        },
        staticCall(targetClean, ref, loc('fr/alerts.json', 10, 1)),
        staticCall(targetClean, ref, loc('fr/alerts.json', 10, 15)),
      ],
    });

    expect(withDynamic.status).toBe('unknown');
    expect(withDynamic.uncertainty).toEqual(['dynamic-target', 'unresolved-namespace']);
    expect(withDynamic.findings).toContainEqual(
      expect.objectContaining({
        sourceMessage: sourceClean,
        targetMessage: targetClean,
        status: 'repeated-call',
        expectedCount: 1,
        observedCount: 2,
      }),
    );
    expect(withDynamic.findings).toContainEqual(
      expect.objectContaining({
        sourceMessage: sourceDynamic,
        targetMessage: targetDynamic,
        target: ref,
        status: 'unknown',
        expectedCount: 1,
        observedCount: 0,
        reasons: ['dynamic-target', 'unresolved-namespace'],
      }),
    );
    expect(withDynamic.findings).toContainEqual(
      expect.objectContaining({
        status: 'unknown',
        targetProvenance: [loc('fr/alerts.json', 4, 3)],
        reasons: ['dynamic-target'],
      }),
    );
    expect(withDynamic.findings).toContainEqual(
      expect.objectContaining({
        status: 'unknown',
        targetProvenance: [loc('fr/alerts.json', 5, 3)],
        reasons: ['unresolved-namespace'],
      }),
    );

    const incomplete = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: false,
      sourceCalls: [staticCall(sourceClean, ref, loc('en/alerts.json', 10))],
      targetCalls: [],
    });

    expect(incomplete.status).toBe('unknown');
    expect(incomplete.uncertainty).toEqual(['incomplete-target']);
    expect(incomplete.findings).toEqual([
      expect.objectContaining({
        status: 'unknown',
        expectedCount: 1,
        observedCount: 0,
        reasons: ['incomplete-target'],
      }),
    ]);
  });

  it('handles bounded large inputs efficiently and rejects inputs exceeding limits', () => {
    const count = 2_000;
    const sourceCalls: I18nextNestingCallObservation[] = [];
    const targetCalls: I18nextNestingCallObservation[] = [];
    for (let i = 0; i < count; i++) {
      const ref = target('common', `item_${i % 20}`);
      sourceCalls.push(
        staticCall(key('en', 'catalog', `m_${i}`), ref, loc('en/catalog.json', i + 1), {
          index: i,
        }),
      );
      targetCalls.push(
        staticCall(key('fr', 'catalog', `m_${i}`), ref, loc('fr/catalog.json', i + 1), {
          index: i,
        }),
      );
    }
    targetCalls.push(
      staticCall(
        key('fr', 'catalog', 'm_42'),
        target('common', 'item_2'),
        loc('fr/catalog.json', 9999),
        {
          index: 42,
        },
      ),
    );

    const result = compareI18nextNestingMultiplicity({
      sourceLocale: 'en',
      targetLocale: 'fr',
      sourceComplete: true,
      targetComplete: true,
      sourceCalls,
      targetCalls,
    });

    expect(result.status).toBe('checked');
    expect(result.findings).toHaveLength(count);
    const repeated = result.findings.filter((finding) => finding.status === 'repeated-call');
    expect(repeated).toHaveLength(1);
    expect(repeated[0]).toMatchObject({
      sourceMessage: key('en', 'catalog', 'm_42'),
      expectedCount: 1,
      observedCount: 2,
    });

    const tooManyCalls = Array.from(
      { length: I18NEXT_NESTING_MULTIPLICITY_LIMITS.maxObservations + 1 },
      (_, i) => staticCall(key('en', 'ns', `k_${i}`), target('ns', 'x'), loc('a.json', 1)),
    );
    expect(() =>
      compareI18nextNestingMultiplicity({
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceComplete: true,
        targetComplete: true,
        sourceCalls: tooManyCalls,
        targetCalls: [],
      }),
    ).toThrow(/resource limit/);
  });

  it('rejects non-finite binding numbers, sparse arrays, and accessor properties', () => {
    const sourceMsg = key('en', 'ns', 'msg');
    const ref = target('ns', 'ref');

    expect(() =>
      compareI18nextNestingMultiplicity({
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceComplete: true,
        targetComplete: true,
        sourceCalls: [staticCall(sourceMsg, ref, loc('en.json', 1), { value: Number.NaN })],
        targetCalls: [],
      }),
    ).toThrow(/invalid input/);

    const sparse = new Array<I18nextNestingCallObservation>(1);
    expect(() =>
      compareI18nextNestingMultiplicity({
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceComplete: true,
        targetComplete: true,
        sourceCalls: sparse,
        targetCalls: [],
      }),
    ).toThrow(/invalid input/);

    const withGetter = {} as Record<string, I18nextNestingBindingValue>;
    Object.defineProperty(withGetter, 'x', {
      enumerable: true,
      get() {
        return 1;
      },
    });
    expect(() =>
      compareI18nextNestingMultiplicity({
        sourceLocale: 'en',
        targetLocale: 'fr',
        sourceComplete: true,
        targetComplete: true,
        sourceCalls: [staticCall(sourceMsg, ref, loc('en.json', 1), withGetter)],
        targetCalls: [],
      }),
    ).toThrow(/invalid input/);
  });
});

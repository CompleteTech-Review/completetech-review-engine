import { describe, expect, it } from 'vitest';
import type { TokenCostProvenance, TokenRate } from '../src/token-cost-estimate.js';
import {
  estimateTokenConversationHistoryCost,
  TOKEN_CONVERSATION_HISTORY_COST_VERSION,
  type TokenConversationTurn,
} from '../src/token-conversation-history-cost.js';

const provenance: TokenCostProvenance = { repository: 'example', revision: 'head-1' };

const rate = (overrides: Partial<TokenRate> = {}): TokenRate => ({
  model: 'model-a',
  revision: 'rev-1',
  currency: 'USD',
  tokensPerRate: '100',
  inputMinor: '10',
  outputMinor: '20',
  ...overrides,
});

const turn = (overrides: Partial<TokenConversationTurn> = {}): TokenConversationTurn => ({
  id: 't1',
  model: 'model-a',
  revision: 'rev-1',
  input: '10',
  output: '5',
  beforeRetainedTurnIds: [],
  afterRetainedTurnIds: [],
  ...overrides,
});

function estimate(
  rates: readonly TokenRate[],
  turns: readonly TokenConversationTurn[],
  source: TokenCostProvenance = provenance,
) {
  return estimateTokenConversationHistoryCost({ rates, turns }, source);
}

describe('offline token conversation history cost', () => {
  it('models a sliding window replacing full history while charging output once per turn', () => {
    const turns: TokenConversationTurn[] = [
      turn({ id: 't1', input: '10', output: '20' }),
      turn({
        id: 't2',
        input: '15',
        output: '25',
        beforeRetainedTurnIds: ['t1'],
        afterRetainedTurnIds: ['t1'],
      }),
      turn({
        id: 't3',
        input: '30',
        output: '10',
        beforeRetainedTurnIds: ['t1', 't2'],
        afterRetainedTurnIds: ['t2'],
      }),
      turn({
        id: 't4',
        input: '5',
        output: '5',
        beforeRetainedTurnIds: ['t1', 't2', 't3'],
        afterRetainedTurnIds: ['t3'],
      }),
    ];

    const result = estimate([rate()], turns);
    expect(TOKEN_CONVERSATION_HISTORY_COST_VERSION).toBe('1.0.0');
    expect(result.report.kind).toBe('token-conversation-history-cost');
    expect(result.report.evidenceLevel).toBe('static_tool');
    expect(result.report.coverage).toBe('complete');
    expect(result.report.partial).toBe(false);
    expect(result.report.turnCount).toBe(4);
    expect(result.report.pricedTurnCount).toBe(4);
    expect(result.report.diagnostics).toEqual([]);

    // t3 drops t1 (10 input + 20 output = 30 tokens replayed)
    const t3 = result.report.turns[2]!;
    expect(t3.before).toMatchObject({
      inputTokens: '100', // 30 + (10+20) + (15+25)
      outputTokens: '10',
      retainedTurnCount: 2,
      replayedInputTokens: '70',
      minor: { numerator: '12', denominator: '1' }, // (100*10 + 10*20) / 100
    });
    expect(t3.after).toMatchObject({
      inputTokens: '70', // 30 + (15+25)
      outputTokens: '10',
      retainedTurnCount: 1,
      replayedInputTokens: '40',
      minor: { numerator: '9', denominator: '1' }, // (70*10 + 10*20) / 100
    });
    expect(t3.added).toEqual({ inputTokens: '0', outputTokens: '0', minorNumerator: '0' });
    expect(t3.reduced).toEqual({ inputTokens: '30', outputTokens: '0', minorNumerator: '300' });
    expect(t3.deltaMinor).toEqual({ numerator: '-3', denominator: '1' });

    // t4 drops t1 (30) and t2 (40) => 70 fewer input tokens
    const t4 = result.report.turns[3]!;
    expect(t4.before.replayedInputTokens).toBe('110');
    expect(t4.after.replayedInputTokens).toBe('40');
    expect(t4.reduced).toEqual({ inputTokens: '70', outputTokens: '0', minorNumerator: '700' });
    expect(t4.deltaMinor).toEqual({ numerator: '-7', denominator: '1' });

    // Total output tokens charged once per turn: 20+25+10+5 = 60
    const usd = result.report.currencies[0]!;
    expect(usd.currency).toBe('USD');
    expect(usd.turnCount).toBe(4);
    expect(usd.before.outputTokens).toBe('60');
    expect(usd.after.outputTokens).toBe('60');
    expect(usd.reduced.outputTokens).toBe('0');
    expect(usd.added.outputTokens).toBe('0');
    expect(usd.reduced.inputTokens).toBe('100');
    expect(usd.deltaMinor).toEqual({ numerator: '-10', denominator: '1' });
  });

  it('models a summary turn replacing earlier retained history', () => {
    const turns: TokenConversationTurn[] = [
      turn({ id: 't1', input: '100', output: '50' }),
      turn({
        id: 't2',
        input: '100',
        output: '50',
        beforeRetainedTurnIds: ['t1'],
        afterRetainedTurnIds: ['t1'],
      }),
      // summary turn replaces full history with a compact summary turn
      turn({
        id: 'summary',
        input: '20',
        output: '15',
        beforeRetainedTurnIds: ['t1', 't2'],
        afterRetainedTurnIds: [],
      }),
      turn({
        id: 't3',
        input: '40',
        output: '20',
        beforeRetainedTurnIds: ['t1', 't2', 'summary'],
        afterRetainedTurnIds: ['summary'],
      }),
    ];

    const result = estimate(
      [rate({ tokensPerRate: '1', inputMinor: '2', outputMinor: '5' })],
      turns,
    );
    const summary = result.report.turns[2]!;
    expect(summary.before.replayedInputTokens).toBe('300');
    expect(summary.after.replayedInputTokens).toBe('0');
    expect(summary.deltaMinor).toEqual({ numerator: '-600', denominator: '1' });

    const t3 = result.report.turns[3]!;
    expect(t3.before.replayedInputTokens).toBe('335');
    expect(t3.after.replayedInputTokens).toBe('35');
    expect(t3.deltaMinor).toEqual({ numerator: '-600', denominator: '1' });

    expect(result.report.currencies[0]!.deltaMinor).toEqual({
      numerator: '-1200',
      denominator: '1',
    });
  });

  it('counts repeated prior context again across every turn that includes it', () => {
    const turns: TokenConversationTurn[] = [
      turn({ id: 'seed', input: '50', output: '50' }),
      turn({
        id: 't2',
        input: '10',
        output: '5',
        beforeRetainedTurnIds: [],
        afterRetainedTurnIds: ['seed'],
      }),
      turn({
        id: 't3',
        input: '10',
        output: '5',
        beforeRetainedTurnIds: [],
        afterRetainedTurnIds: ['seed'],
      }),
      turn({
        id: 't4',
        input: '10',
        output: '5',
        beforeRetainedTurnIds: [],
        afterRetainedTurnIds: ['seed'],
      }),
    ];

    const result = estimate(
      [rate({ tokensPerRate: '1', inputMinor: '3', outputMinor: '7' })],
      turns,
    );
    const usd = result.report.currencies[0]!;
    // seed (50+50=100) is replayed 3 times across t2, t3, t4
    expect(usd.after.replayedInputTokens).toBe('300');
    expect(usd.added.inputTokens).toBe('300');
    expect(usd.added.outputTokens).toBe('0');
    expect(usd.added.minor).toEqual({ numerator: '900', denominator: '1' });
    expect(usd.deltaMinor).toEqual({ numerator: '900', denominator: '1' });
  });

  it('supports mixed model revisions and preserves currency separation and missing-price diagnostics', () => {
    const rates: TokenRate[] = [
      rate({
        model: 'model-a',
        revision: 'v1',
        currency: 'USD',
        tokensPerRate: '10',
        inputMinor: '1',
        outputMinor: '2',
      }),
      rate({
        model: 'model-b',
        revision: 'v2',
        currency: 'EUR',
        tokensPerRate: '4',
        inputMinor: '3',
        outputMinor: '5',
      }),
    ];
    const turns: TokenConversationTurn[] = [
      turn({ id: 't1', model: 'model-a', revision: 'v1', input: '20', output: '10' }),
      turn({
        id: 't2',
        model: 'model-b',
        revision: 'v2',
        input: '12',
        output: '8',
        beforeRetainedTurnIds: [],
        afterRetainedTurnIds: ['t1'],
      }),
      turn({
        id: 't3',
        model: 'model-missing',
        revision: 'v9',
        input: '10',
        output: '4',
        beforeRetainedTurnIds: [],
        afterRetainedTurnIds: ['t1'],
      }),
    ];

    const result = estimate(rates, turns);
    expect(result.report.coverage).toBe('partial');
    expect(result.report.partial).toBe(true);
    expect(result.report.turnCount).toBe(3);
    expect(result.report.pricedTurnCount).toBe(2);
    expect(result.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'model-missing', revision: 'v9', turnIds: ['t3'] },
    ]);
    expect(result.report.currencies.map((c) => c.currency)).toEqual(['EUR', 'USD']);

    const eur = result.report.currencies[0]!;
    expect(eur.turnCount).toBe(1);
    expect(eur.added.inputTokens).toBe('30');
    expect(eur.deltaMinor).toEqual({ numerator: '45', denominator: '2' }); // 30 * 3 / 4

    const usd = result.report.currencies[1]!;
    expect(usd.turnCount).toBe(1);
    expect(usd.deltaMinor).toEqual({ numerator: '0', denominator: '1' });
  });

  it('rejects forward references, self-references, unknown references and duplicate turn identities', () => {
    const r = [rate()];

    // Forward reference
    expect(() =>
      estimate(r, [turn({ id: 't1', afterRetainedTurnIds: ['t2'] }), turn({ id: 't2' })]),
    ).toThrow('invalid normalized input');

    // Self-reference
    expect(() => estimate(r, [turn({ id: 't1', afterRetainedTurnIds: ['t1'] })])).toThrow(
      'invalid normalized input',
    );

    // Unknown reference
    expect(() => estimate(r, [turn({ id: 't1', beforeRetainedTurnIds: ['nope'] })])).toThrow(
      'invalid normalized input',
    );

    // Duplicate turn identity
    expect(() => estimate(r, [turn({ id: 't1' }), turn({ id: 't1' })])).toThrow(
      'invalid normalized input',
    );

    // Duplicate retained turn identity in the same revision list
    expect(() =>
      estimate(r, [turn({ id: 't1' }), turn({ id: 't2', afterRetainedTurnIds: ['t1', 't1'] })]),
    ).toThrow('invalid normalized input');
  });

  it('rejects malformed counts, sparse arrays and unbounded inputs without mutating callers', () => {
    const r = [{ ...rate(), secret: 'hidden' }];
    const t = [{ ...turn({ id: 't1' }), secret: 'hidden' }];
    const source = { ...provenance, secret: 'hidden' };
    const snapshot = structuredClone({ r, t, source });

    const out = estimate(r, t, source);
    expect(JSON.stringify(out)).not.toContain('hidden');
    expect({ r, t, source }).toEqual(snapshot);

    expect(() => estimate([rate()], [turn({ input: '-1' })])).toThrow('invalid normalized input');
    expect(() => estimate([rate()], [turn({ output: '01' })])).toThrow('invalid normalized input');
    expect(() => estimate([rate()], new Array(1) as unknown as TokenConversationTurn[])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      estimate(
        [rate()],
        Array.from({ length: 1001 }, (_, i) => turn({ id: `t${i}` })),
      ),
    ).toThrow('invalid normalized input');
  });

  it('is invariant to rate ordering and retained ID list ordering', () => {
    const rates: TokenRate[] = [
      rate({ model: 'model-a', revision: 'v1' }),
      rate({ model: 'model-b', revision: 'v2', currency: 'EUR' }),
    ];
    const turns: TokenConversationTurn[] = [
      turn({ id: 't1', input: '10', output: '5' }),
      turn({ id: 't2', input: '7', output: '3' }),
      turn({
        id: 't3',
        model: 'model-b',
        revision: 'v2',
        input: '1',
        output: '2',
        beforeRetainedTurnIds: ['t1', 't2'],
        afterRetainedTurnIds: ['t2', 't1'],
      }),
    ];
    const reorderedTurns = turns.map((entry, idx) =>
      idx === 2
        ? { ...entry, beforeRetainedTurnIds: ['t2', 't1'], afterRetainedTurnIds: ['t1', 't2'] }
        : entry,
    );

    expect(estimate([...rates].reverse(), reorderedTurns)).toEqual(estimate(rates, turns));
  });
});

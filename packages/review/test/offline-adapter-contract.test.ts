import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type ProviderRequest } from '@ctr/core';
import { MissingPromptFixtureError, MockProviderAdapter } from '../src/index.js';
import {
  collectStream,
  offlineAdapter,
  registerOfflineContract,
  requestReadingNames,
} from './offline-adapter-contract.js';

/**
 * The shared offline contract, run once against the respond hook and once against the
 * prompt-keyed fixture set. This is offline mock evidence. It does not show that any live
 * vendor adapter conforms to the port.
 */
describe('MockProviderAdapter offline contract', () => {
  registerOfflineContract('respond');
  registerOfflineContract('fixtures');
});

const DECISION = z.object({ decision: z.enum(['approve', 'block']) });
const MESSAGES = [{ role: 'user' as const, content: 'Is this change safe?' }];
const USAGE = { inputTokens: 12, outputTokens: 4 };
const FIXTURE = { outcome: 'success' as const, text: '{"decision":"approve"}', usage: USAGE };

function structured(name: unknown): ProviderRequest<unknown> {
  return {
    model: 'review-small',
    messages: MESSAGES,
    structuredOutput: { name, schema: DECISION },
  } as unknown as ProviderRequest<unknown>;
}

describe('fixture mode: name bytes and lookup', () => {
  it('answers only the exact name the fixture was keyed on', async () => {
    const { adapter } = offlineAdapter('fixtures', {
      keyedRequest: structured('verdict'),
      fixture: FIXTURE,
    });

    await expect(adapter.invoke(structured('verdict'))).resolves.toMatchObject({
      output: { decision: 'approve' },
    });
    for (const other of [' verdict ', 'Verdict', 'verdict ']) {
      const error = await adapter.invoke(structured(other)).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(MissingPromptFixtureError);
    }
  });

  it('keys the output limit through the checked snapshot, so a request without it is not answered', async () => {
    const limited = { ...structured('verdict'), maxOutputTokens: 64 };
    const { adapter } = offlineAdapter('fixtures', { keyedRequest: limited, fixture: FIXTURE });

    await expect(adapter.invoke(limited)).resolves.toMatchObject({
      output: { decision: 'approve' },
    });
    const error = await adapter.invoke(structured('verdict')).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MissingPromptFixtureError);
  });

  it('answers a getter-backed request from the one name it validated', async () => {
    const { adapter } = offlineAdapter('fixtures', {
      keyedRequest: structured('verdict'),
      fixture: FIXTURE,
    });
    const { request, reads } = requestReadingNames(['verdict', '']);

    await expect(adapter.invoke(request)).resolves.toMatchObject({
      output: { decision: 'approve' },
    });
    expect(reads()).toBe(1);
  });
});

describe('respond mode: responder consultation and the name it receives', () => {
  it('consults the responder exactly once per valid invocation', async () => {
    let calls = 0;
    const adapter = new MockProviderAdapter({
      respond: () => {
        calls += 1;
        return FIXTURE;
      },
    });

    await adapter.invoke(structured('verdict'));
    expect(calls).toBe(1);

    const { events } = await collectStream(
      adapter.stream({ model: 'review-small', messages: MESSAGES }),
    );
    expect(events.filter((event) => event.type === 'completed')).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it('hands the responder the name that validation checked, not a later read of the caller object', async () => {
    const seen: unknown[] = [];
    const adapter = new MockProviderAdapter({
      respond: (request) => {
        seen.push(request.structuredOutput?.name);
        return FIXTURE;
      },
    });
    const { request, reads } = requestReadingNames(['verdict', '']);

    await adapter.invoke(request);

    expect(seen).toEqual(['verdict']);
    expect(reads()).toBe(1);
  });

  it('hands the responder the output limit and a frozen structured output', async () => {
    const seen: { maxOutputTokens?: number | undefined; frozen?: boolean } = {};
    const adapter = new MockProviderAdapter({
      respond: (request) => {
        seen.maxOutputTokens = request.maxOutputTokens;
        seen.frozen = Object.isFrozen(request.structuredOutput);
        return FIXTURE;
      },
    });

    await adapter.invoke({ ...structured('verdict'), maxOutputTokens: 64 });

    expect(seen).toEqual({ maxOutputTokens: 64, frozen: true });
  });
});

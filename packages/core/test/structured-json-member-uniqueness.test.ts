import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProviderError, parseStructuredOutput } from '../src/provider.js';

const PROVIDER = 'test-provider';

const VerdictSchema = z.object({
  decision: z.enum(['allow', 'block']),
  score: z.number(),
});

async function expectOutputInvalid(promise: Promise<unknown>, forbidden?: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ProviderError);
  const providerError = caught as ProviderError;
  expect(providerError.kind).toBe('output_invalid');
  expect(providerError.provider).toBe(PROVIDER);
  if (forbidden !== undefined) {
    expect(providerError.message).not.toContain(forbidden);
  }
}

describe('parseStructuredOutput duplicate JSON object member handling', () => {
  it('rejects conflicting duplicate members in both value orders', async () => {
    const allowThenBlock = '{"decision":"allow","decision":"block","score":0.9}';
    const blockThenAllow = '{"decision":"block","decision":"allow","score":0.1}';

    await expectOutputInvalid(
      parseStructuredOutput(PROVIDER, VerdictSchema, allowThenBlock),
      'allow',
    );
    await expectOutputInvalid(
      parseStructuredOutput(PROVIDER, VerdictSchema, blockThenAllow),
      'block',
    );
  });

  it('rejects repeated members even when both values are equal', async () => {
    const repeatedEqual = '{"decision":"allow","decision":"allow","score":0.5}';

    await expectOutputInvalid(parseStructuredOutput(PROVIDER, VerdictSchema, repeatedEqual));
  });

  it('rejects duplicate members whose decoded names match via escape sequences', async () => {
    const unicodeEscaped = '{"decision":"allow","\\u0064ecision":"block","score":0.5}';
    const upperHexEscaped = '{"score":0.5,"sc\\u006Fre":0.9,"decision":"allow"}';
    const dynamicKeySchema = z.object({ 'a/b': z.string(), 'a"b': z.string() });
    const slashEscaped = '{"a/b":"one","a\\/b":"two","a\\"b":"ok"}';
    const quoteEscaped = '{"a/b":"ok","a\\"b":"one","a\\u0022b":"two"}';
    const surrogateSchema = z.object({ '\u{1F600}': z.string() });
    const surrogateEscaped = '{"\\ud83d\\ude00":"one","\u{1F600}":"two"}';

    await expectOutputInvalid(parseStructuredOutput(PROVIDER, VerdictSchema, unicodeEscaped));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, VerdictSchema, upperHexEscaped));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, dynamicKeySchema, slashEscaped));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, dynamicKeySchema, quoteEscaped));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, surrogateSchema, surrogateEscaped));
  });

  it('rejects duplicate members inside nested objects and nested arrays', async () => {
    const NestedSchema = z.object({
      items: z.array(
        z.object({
          name: z.string(),
          meta: z.object({ ok: z.boolean() }),
        }),
      ),
    });

    const duplicateInArrayElement =
      '{"items":[{"name":"a","meta":{"ok":true}},{"name":"b","name":"c","meta":{"ok":false}}]}';
    const duplicateInNestedObject = '{"items":[{"name":"a","meta":{"ok":true,"ok":false}}]}';

    await expectOutputInvalid(
      parseStructuredOutput(PROVIDER, NestedSchema, duplicateInArrayElement),
    );
    await expectOutputInvalid(
      parseStructuredOutput(PROVIDER, NestedSchema, duplicateInNestedObject),
    );
  });

  it('rejects a duplicate outer member that appears after a nested array or object', async () => {
    const Schema = z.object({
      items: z.array(z.object({ id: z.string() })),
      summary: z.string(),
    });
    const text = '{"items":[{"id":"1"}],"summary":"first","items":[{"id":"2"}]}';

    await expectOutputInvalid(parseStructuredOutput(PROVIDER, Schema, text));
  });

  it('allows identical member names in sibling objects', async () => {
    const SiblingSchema = z.object({
      left: z.object({ decision: z.enum(['allow', 'block']), score: z.number() }),
      right: z.object({ decision: z.enum(['allow', 'block']), score: z.number() }),
      list: z.array(z.object({ decision: z.enum(['allow', 'block']) })),
    });
    const text = JSON.stringify({
      left: { decision: 'allow', score: 0.2 },
      right: { decision: 'block', score: 0.8 },
      list: [{ decision: 'allow' }, { decision: 'block' }],
    });

    await expect(parseStructuredOutput(PROVIDER, SiblingSchema, text)).resolves.toEqual({
      left: { decision: 'allow', score: 0.2 },
      right: { decision: 'block', score: 0.8 },
      list: [{ decision: 'allow' }, { decision: 'block' }],
    });
  });

  it('ignores duplicate-looking text and punctuation inside string values', async () => {
    const NoteSchema = z.object({
      note: z.string(),
      escaped: z.string(),
      decision: z.enum(['allow', 'block']),
    });
    const text =
      '{"note":"{\\"decision\\":\\"block\\",\\"decision\\":\\"allow\\"}, [1,2]: ok","escaped":"trailing\\\\","decision":"allow"}';

    await expect(parseStructuredOutput(PROVIDER, NoteSchema, text)).resolves.toEqual({
      note: '{"decision":"block","decision":"allow"}, [1,2]: ok',
      escaped: 'trailing\\',
      decision: 'allow',
    });
  });

  it('preserves output_invalid handling for malformed JSON without echoing text', async () => {
    const malformedCases = [
      'not json at all',
      '{"decision":"allow",}',
      '{"decision":"allow" "score":1}',
      '{"decision":"unterminated',
      '{"decision":"allow","score":}',
    ];

    for (const bad of malformedCases) {
      await expectOutputInvalid(parseStructuredOutput(PROVIDER, VerdictSchema, bad), bad);
    }
  });

  it('fails boundedly with output_invalid on deeply nested JSON input', async () => {
    const deepObject = '{"a":'.repeat(10_000) + '1' + '}'.repeat(10_000);
    const deepArray = '['.repeat(10_000) + '1' + ']'.repeat(10_000);
    const unclosedDeep = '{"a":'.repeat(10_000);

    await expectOutputInvalid(parseStructuredOutput(PROVIDER, z.object({}), deepObject));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, z.array(z.number()), deepArray));
    await expectOutputInvalid(parseStructuredOutput(PROVIDER, z.object({}), unclosedDeep));
  });

  it('rejects duplicate members even on keys not declared in the schema', async () => {
    const text = '{"decision":"allow","score":0.5,"extra":1,"extra":2}';

    await expectOutputInvalid(parseStructuredOutput(PROVIDER, VerdictSchema, text));
  });
});

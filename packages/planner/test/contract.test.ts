import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  isLiveWritePermission,
  parsePlannerCommand,
  parsePreviewText,
  PlannerInputError,
  PLANNER_HELP,
} from '../src/contract.js';

const hash = 'a'.repeat(64);
const preview = () => ({
  schema: 'ctr.planner.preview/v1',
  summary: 'A manually imported preview, not a verified plan.',
  requirements: [
    { key: 'REQ-01', statement: 'Offer a search page.', source: 'Operator', status: 'proposed' },
  ],
  items: [{ key: 'TASK-01', title: 'Search page', body: '', requirements: ['REQ-01'] }],
  assumptions: ['The operator has not verified this assumption.'],
  openQuestions: ['Which search index?'],
});

function reason(source: unknown, expected: PlannerInputError['reason']): void {
  try {
    parsePreviewText(source as string);
    expect.fail('Input should have been rejected');
  } catch (error) {
    expect(error).toBeInstanceOf(PlannerInputError);
    expect((error as PlannerInputError).reason).toBe(expected);
    expect((error as Error).message).toBe(`Planner input rejected: ${expected}`);
  }
}

describe('unverified planner preview replacement contract', () => {
  it('returns a stable hash of exact canonical text independent of object key order/spacing', () => {
    const input = preview();
    const first = parsePreviewText(JSON.stringify(input));
    const second = parsePreviewText(
      JSON.stringify(
        {
          openQuestions: input.openQuestions,
          assumptions: input.assumptions,
          items: input.items.map((item) => ({
            requirements: item.requirements,
            body: item.body,
            title: item.title,
            key: item.key,
          })),
          requirements: input.requirements.map((requirement) => ({
            source: requirement.source,
            status: requirement.status,
            statement: requirement.statement,
            key: requirement.key,
          })),
          summary: input.summary,
          schema: input.schema,
        },
        null,
        2,
      ),
    );
    expect(second).toEqual(first);
    expect(first.hash).toBe(createHash('sha256').update(first.canonicalJson).digest('hex'));
    expect(JSON.parse(first.canonicalJson)).toEqual(input);
    expect(first.document).not.toHaveProperty('verified');
    expect(first.document).not.toHaveProperty('approved');
  });

  it('owns and deeply freezes every exposed value', () => {
    const input = preview();
    const result = parsePreviewText(JSON.stringify(input));
    input.items[0]!.title = 'Changed by caller';
    expect(result.document.items[0]!.title).toBe('Search page');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.document)).toBe(true);
    expect(Object.isFrozen(result.document.items)).toBe(true);
    expect(Object.isFrozen(result.document.items[0])).toBe(true);
    expect(Object.isFrozen(result.document.items[0]!.requirements)).toBe(true);
    expect(Object.isFrozen(result.document.requirements[0])).toBe(true);
    expect(Object.isFrozen(result.document.assumptions)).toBe(true);
    expect(() => Reflect.set(result.document.items[0]!, 'title', 'Mutated')).not.toThrow();
    expect(Reflect.set(result.document, 'summary', 'Mutated')).toBe(false);
    expect(result.document.items[0]!.title).toBe('Search page');
  });

  it.each(['summary', 'assumptions', 'openQuestions'])(
    'changes the hash when %s changes',
    (field) => {
      const original = preview();
      const changed = { ...original, [field]: field === 'summary' ? 'Other' : ['Other'] };
      expect(parsePreviewText(JSON.stringify(changed)).hash).not.toBe(
        parsePreviewText(JSON.stringify(original)).hash,
      );
    },
  );

  it.each(['', '{', 'null', '[]', '"text"', '{"schema":NaN}'])(
    'rejects malformed or wrong root %j',
    (source) => {
      reason(
        source,
        source === 'null' || source === '[]' || source === '"text"' ? 'shape' : 'json',
      );
    },
  );

  it('does not invoke coercion/getters for a non-string caller object', () => {
    let calls = 0;
    const value = {
      get summary() {
        calls += 1;
        throw new Error('sensitive getter');
      },
      toString() {
        calls += 1;
        throw new Error('sensitive coercion');
      },
    };
    reason(value, 'input');
    expect(calls).toBe(0);
  });

  it('rejects deeply nested input without recursively walking caller-controlled structures', () => {
    reason('['.repeat(4000) + '0' + ']'.repeat(4000), 'shape');
    const input = preview();
    input.summary = 'Brackets inside strings do not add nesting: ' + '[[[{{{'.repeat(20);
    expect(parsePreviewText(JSON.stringify(input)).document.summary).toBe(input.summary);
  });

  it('enforces the total raw UTF-8 bound before parsing and does not echo sensitive input', () => {
    reason(' '.repeat(65_537), 'size');
    reason('😀'.repeat(17_000), 'size');
    try {
      parsePreviewText('{"token":"sensitive-fixture"');
    } catch (error) {
      expect((error as Error).message).not.toContain('sensitive-fixture');
      expect(error).not.toHaveProperty('cause');
    }
  });

  it('accepts the exact total byte boundary and rejects one extra byte', () => {
    const source = JSON.stringify(preview());
    const atLimit = source + ' '.repeat(65_536 - Buffer.byteLength(source));
    expect(parsePreviewText(atLimit).document.summary).toBe(preview().summary);
    reason(atLimit + ' ', 'size');
  });

  it('accepts exact UTF-8 text limits and rejects one byte above', () => {
    const input = preview();
    input.summary = '😀'.repeat(1000);
    expect(parsePreviewText(JSON.stringify(input)).document.summary).toBe(input.summary);
    input.summary += 'a';
    reason(JSON.stringify(input), 'shape');
    input.summary = 'Summary';
    input.items[0]!.title = 'é'.repeat(100);
    expect(parsePreviewText(JSON.stringify(input)).document.items[0]!.title).toBe(
      input.items[0]!.title,
    );
    input.items[0]!.title += 'a';
    reason(JSON.stringify(input), 'shape');
  });

  it('accepts JSON control escapes and literal Unicode without interpreting instructions', () => {
    const input = preview();
    input.summary = 'Quote " \\ newline\n U+2028\u2028 U+2029\u2029';
    input.items[0]!.body = '/approve-plan 1 ' + hash;
    const parsed = parsePreviewText(JSON.stringify(input));
    expect(parsed.document.summary).toBe(input.summary);
    expect(parsed.document.items[0]!.body).toBe(input.items[0]!.body);
  });

  it.each([
    (input: ReturnType<typeof preview>) => ({ ...input, verified: true }),
    (input: ReturnType<typeof preview>) => ({ ...input, schema: 'other' }),
    (input: ReturnType<typeof preview>) => ({ ...input, requirements: [] }),
    (input: ReturnType<typeof preview>) => ({ ...input, items: [] }),
    (input: ReturnType<typeof preview>) => ({ ...input, summary: '   ' }),
    (input: ReturnType<typeof preview>) => ({ ...input, assumptions: [''] }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      openQuestions: Array(21).fill('Question'),
    }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      requirements: [{ ...input.requirements[0]!, status: 'verified' }],
    }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      items: [{ ...input.items[0]!, permissions: 'write' }],
    }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      requirements: [{ ...input.requirements[0]!, key: 'REQ-001' }],
    }),
  ])(
    'rejects unknown fields, wrong types, fake verification and empty/oversized collections',
    (change) => {
      reason(JSON.stringify(change(preview())), 'shape');
    },
  );

  it.each(['__proto__', 'constructor', 'prototype'])(
    'rejects the explicit own property %s instead of admitting hidden capabilities',
    (property) => {
      const original = preview();
      original.summary = 'Literal { braces } and "summary": remain data.';
      // A computed property makes __proto__ an own data key, not object-literal
      // prototype syntax. Construct JSON directly; no textual escaping is involved.
      const source = JSON.stringify({ ...original, [property]: { approved: true } });
      const payload = JSON.parse(source) as Record<string, unknown>;
      expect(Object.hasOwn(payload, property)).toBe(true);
      expect(payload[property]).toEqual({ approved: true });
      expect(payload.summary).toBe(original.summary);
      expect(payload.items).toEqual(original.items);
      reason(source, 'shape');
      expect({}).not.toHaveProperty('approved');
    },
  );

  it.each([
    (input: ReturnType<typeof preview>) => ({
      ...input,
      requirements: [input.requirements[0], input.requirements[0]],
    }),
    (input: ReturnType<typeof preview>) => ({ ...input, items: [input.items[0], input.items[0]] }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      items: [{ ...input.items[0]!, requirements: ['REQ-02'] }],
    }),
    (input: ReturnType<typeof preview>) => ({
      ...input,
      items: [{ ...input.items[0]!, requirements: ['REQ-01', 'REQ-01'] }],
    }),
  ])('rejects ambiguous or unknown requirement/task references', (change) => {
    reason(JSON.stringify(change(preview())), 'references');
  });

  it('bounds the aggregate document, not only individual fields', () => {
    const input = preview();
    input.requirements = Array.from({ length: 40 }, (_, index) => ({
      key: `REQ-${String(index + 1).padStart(2, '0')}`,
      statement: 'x'.repeat(2000),
      source: 'Operator',
      status: 'proposed',
    }));
    reason(JSON.stringify(input), 'size');
  });
});

describe('fixed version-bound preview command grammar', () => {
  it.each([
    ['/approve-plan', 'approve_preview'],
    ['/write', 'dry_run'],
  ] as const)('parses %s with an explicit version and hash', (command, kind) => {
    const parsed = parsePlannerCommand(`${command} 2147483647 ${hash}`);
    expect(parsed).toEqual({ kind, version: 2_147_483_647, hash });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(parsePlannerCommand(`\r\n ${command} 1 ${hash} \r\n`)).toEqual({
      kind,
      version: 1,
      hash,
    });
  });

  it.each([
    '/approve-plan',
    '/write',
    `/approve-plan 0 ${hash}`,
    `/approve-plan 01 ${hash}`,
    `/approve-plan -1 ${hash}`,
    `/approve-plan 2147483648 ${hash}`,
    `/approve-plan 1.0 ${hash}`,
    `/approve-plan 1 ${hash.toUpperCase()}`,
    `/approve-plan 1 ${hash.slice(1)}`,
    `/approve-plan 1 ${hash} extra`,
    `Please /approve-plan 1 ${hash}`,
    `\`/approve-plan 1 ${hash}\``,
    `\`\`\`\n/approve-plan 1 ${hash}\n\`\`\``,
    `    /approve-plan 1 ${hash}`,
    `\n\t/approve-plan 1 ${hash}`,
    `  \t/approve-plan 1 ${hash}`,
    `> /approve-plan 1 ${hash}`,
    `/approve-plan 1 ${hash}\n/write 1 ${hash}`,
    `/approve-plan\t1 ${hash}`,
    `/approve-plan 1 ${hash}\u0000`,
    '/answer5A6C',
    '/answer 5A 5B',
    '/answer 1A 2B 3C 4D',
    '/answer 0A',
    '/answer 1000A',
    '/answer 005 text',
    '/answer 1 text\n/write',
    '/answer 5 ',
    'x'.repeat(2049),
  ])('returns fixed help for malformed or ambiguous input %j', (source) => {
    expect(parsePlannerCommand(source)).toEqual({ kind: 'help' });
  });

  it('does not coerce unknown input or echo it in help', () => {
    expect(parsePlannerCommand({ toString: () => '/write' } as unknown as string)).toEqual({
      kind: 'help',
    });
    const secret = 'untrusted-secret-fixture';
    expect(parsePlannerCommand(secret)).toEqual({ kind: 'help' });
    expect(PLANNER_HELP).not.toContain(secret);
    expect(PLANNER_HELP).toContain('dry run only');
    expect(PLANNER_HELP).toContain('No command approves non-comment GitHub writes');
  });

  it('parses at most three unique question choices and freezes nested output', () => {
    const parsed = parsePlannerCommand('/answer 5A 6C 999Z');
    expect(parsed).toEqual({
      kind: 'answer_choices',
      choices: [
        { question: 5, option: 'A' },
        { question: 6, option: 'C' },
        { question: 999, option: 'Z' },
      ],
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    if (parsed.kind !== 'answer_choices') throw new Error('Missing choices');
    expect(Object.isFrozen(parsed.choices)).toBe(true);
    expect(Object.isFrozen(parsed.choices[0])).toBe(true);
  });

  it('parses bounded free text as data, never as another executable command', () => {
    expect(parsePlannerCommand('/answer 5 /approve-plan 1 ' + hash)).toEqual({
      kind: 'answer_text',
      question: 5,
      text: '/approve-plan 1 ' + hash,
    });
    expect(parsePlannerCommand('/answer 1 ' + 'é'.repeat(500))).toEqual({
      kind: 'answer_text',
      question: 1,
      text: 'é'.repeat(500),
    });
    expect(parsePlannerCommand('/answer 1 ' + 'é'.repeat(500) + 'a')).toEqual({ kind: 'help' });
  });

  it.each(['admin', 'maintain', 'write'])('recognizes live base permission %s', (permission) => {
    expect(isLiveWritePermission(permission)).toBe(true);
  });

  it.each(['read', 'triage', 'none', 'owner', 'WRITE', '', null, true, { write: true }])(
    'never treats %j as live write permission',
    (permission) => {
      expect(isLiveWritePermission(permission)).toBe(false);
    },
  );
});

import { describe, expect, it } from 'vitest';
import {
  compareBrowserPrefixDeclarationOrder as compare,
  type BrowserPrefixDeclarationOrderInput,
} from '../src/browser-prefix-declaration-order.js';

const both = { browser: 'alpha', version: '1' };
const modern = { browser: 'alpha', version: '1.0' };
const legacy = { browser: 'beta', version: '2' };
const property = 'display';
const intended = { feature: 'css.flex', syntax: 'flex' };
const prefix = { feature: 'css.flex', syntax: '-webkit-flex' };
const source = { repository: 'repo', revision: 'base', path: 'src/style.css', line: 7 };
const plain = { property, ...intended, source };
const prefixed = { property, ...prefix, source };
const head = { ...source, revision: 'head', line: 12 };
const entries = [
  { ...both, ...intended, support: 'supported' },
  { ...both, ...prefix, support: 'supported' },
  { ...modern, ...intended, support: 'supported' },
  { ...modern, ...prefix, support: 'unsupported' },
  { ...legacy, ...intended, support: 'unsupported' },
  { ...legacy, ...prefix, support: 'supported' },
] as const;
const table = { revision: 'data-3', entries };
const input: BrowserPrefixDeclarationOrderInput = {
  property,
  intended,
  before: [prefixed, plain],
  after: [
    { ...plain, source: head },
    { ...prefixed, source: head },
  ],
  targets: [both],
  table,
};

describe('ordered CSS declarations', () => {
  it('finds a new loss on reorder only where both syntaxes are supported', () => {
    const result = compare({ ...input, targets: [legacy, modern, both, legacy] });
    expect(result.provenance).toMatchObject({
      validatorVersion: '1.0.0',
      checkVersion: '1.0.0',
      tableRevision: table.revision,
      evidenceLevel: 'static_tool',
    });
    expect(result.results).toMatchObject([
      {
        target: both,
        change: 'new-loss',
        before: { status: 'intended', winner: { ...plain, index: 1 } },
        after: { status: 'alternative', winner: { ...prefixed, index: 1, source: head } },
      },
      {
        target: modern,
        change: 'no-new-loss',
        before: { status: 'intended' },
        after: { status: 'intended', winner: { ...intended, index: 0 } },
      },
      {
        target: legacy,
        change: 'no-new-loss',
        before: { status: 'alternative', winner: { ...prefix, index: 0 } },
        after: { status: 'alternative' },
      },
    ]);
    expect(
      compare({
        ...input,
        targets: [both, legacy, modern],
        table: { ...table, entries: [...entries].reverse() },
      }),
    ).toEqual(result);
  });

  it('honors a prefixed intent and does not report restorations or existing losses', () => {
    expect(compare({ ...input, intended: prefix }).results[0]).toMatchObject({
      before: { status: 'alternative' },
      after: { status: 'intended' },
      change: 'no-new-loss',
    });
    expect(
      compare({ ...input, intended: prefix, before: input.after, after: input.before }).results[0]
        ?.change,
    ).toBe('new-loss');
    expect(compare({ ...input, before: input.after }).results[0]?.change).toBe('no-new-loss');
  });

  it('preserves duplicate occurrences and block indices, ignoring other properties', () => {
    const other = { ...prefixed, property: 'color', syntax: 'unlisted' };
    const result = compare({ ...input, after: [plain, other, prefixed, plain, other] });
    expect(result.results[0]).toMatchObject({
      change: 'no-new-loss',
      after: {
        winner: { ...plain, index: 3 },
        diagnostics: [
          { ...plain, index: 0 },
          { ...prefixed, index: 2 },
          { ...plain, index: 3 },
        ],
      },
    });
  });

  it('matches both feature and syntax exactly, including delimiter characters', () => {
    const first = { ...plain, feature: 'a:b', syntax: 'c' };
    const second = { ...plain, feature: 'a', syntax: 'b:c' };
    const third = { ...plain, feature: 'A', syntax: 'b:c' };
    const result = compare({
      ...input,
      intended: first,
      before: [first],
      after: [first, second, third],
      table: {
        ...table,
        entries: [
          { ...first, ...both, support: 'supported' },
          { ...second, ...both, support: 'unsupported' },
          { ...third, ...both, support: 'supported' },
        ],
      },
    });
    expect(result.results[0]).toMatchObject({
      change: 'new-loss',
      after: {
        winner: third,
        diagnostics: [{ status: 'supported' }, { status: 'unsupported' }, { status: 'supported' }],
      },
    });
  });

  it.each([
    ['table-partial', [{ ...both, ...prefix, support: 'partial' }]],
    ['table-unknown', [{ ...both, ...prefix, support: 'unknown' }]],
    ['support-flags', [{ ...both, ...prefix, support: 'supported', flags: ['z', 'a', 'z'] }]],
    ['missing-entry', []],
    ['conflicting-entries', [entries[1], { ...both, ...prefix, support: 'unsupported' }]],
  ] as const)('keeps a later %s uncertain even before an unsupported tail', (reason, rows) => {
    const tail = { ...plain, syntax: 'old' };
    const support = {
      ...table,
      entries: [
        entries[0],
        entries[0],
        ...rows,
        { ...both, ...tail, support: 'unsupported' as const },
      ],
    };
    const after = [...input.after, tail];
    const result = compare({ ...input, after, table: support });
    expect(result.results[0]).toMatchObject({
      change: 'indeterminate',
      before: { status: 'intended', winner: plain },
      after: {
        status: 'uncertain',
        winner: null,
        diagnostics: [
          { status: 'supported' },
          { reason, flags: reason === 'support-flags' ? ['a', 'z'] : [] },
          { status: 'unsupported' },
        ],
      },
    });
    expect(
      compare({ ...input, table: support, before: after, after: input.before }).results[0]?.change,
    ).toBe('indeterminate');
  });

  it.each([
    [{ targets: [] }, 'missing-targets'],
    [{ table: undefined }, 'missing-table'],
    [{ table: { entries } }, 'missing-table-revision'],
    [{ expectedTableRevision: 'data-4' }, 'table-revision-mismatch'],
  ] as const)('withholds winners for %s', (overrides, reason) => {
    const result = compare({ ...input, ...overrides });
    expect(result.results).toMatchObject([
      {
        target: 'targets' in overrides ? null : both,
        change: 'indeterminate',
        before: { status: 'uncertain', winner: null },
        after: { status: 'uncertain', winner: null, diagnostics: [{ reason }, { reason }] },
      },
    ]);
  });

  it('distinguishes absent declarations from entirely unsupported syntax', () => {
    const result = compare({
      ...input,
      targets: [modern],
      before: [{ ...plain, property: 'color' }],
      after: [prefixed],
    });
    expect(result.results[0]).toMatchObject({
      before: { status: 'absent', winner: null, diagnostics: [] },
      after: { status: 'unsupported', winner: null },
      change: 'no-winner',
    });
  });

  it('projects only normalized fields and leaves caller data alone', () => {
    const extra = { note: 'discard' };
    const decorated = {
      ...input,
      intended: { ...intended, ...extra },
      before: input.before.map((d) => ({ ...d, ...extra, source: { ...d.source, ...extra } })),
      targets: [{ ...both, ...extra }],
      table: { ...table, entries: entries.map((row) => ({ ...row, ...extra })) },
    };
    const original = structuredClone(decorated);
    expect(compare(decorated)).toEqual(compare(input));
    expect(decorated).toEqual(original);
  });

  it('uses array order across source moves and compares intent by feature as well as syntax', () => {
    const other = { ...plain, feature: 'css.other', source: { ...head, line: 1 } };
    const result = compare({
      ...input,
      after: [plain, other],
      targets: [both, modern],
      expectedTableRevision: table.revision,
      table: { ...table, entries: [...entries, { ...other, ...both, support: 'supported' }] },
    });
    expect(result.results).toMatchObject([
      { target: both, change: 'new-loss', after: { winner: other } },
      { target: modern, change: 'indeterminate', after: { status: 'uncertain', winner: null } },
    ]);
  });

  it('accepts the combined declaration and pair limits with full-length identities', () => {
    const variant = { feature: 'f'.repeat(128), syntax: 's'.repeat(128) };
    const block = Array(500).fill({ ...plain, ...variant });
    const result = compare({
      ...input,
      intended: variant,
      before: block,
      after: block,
      targets: Array(10).fill(both),
      table: { ...table, entries: [{ ...entries[0], ...variant }] },
    });
    expect(result.results).toMatchObject([
      {
        target: both,
        change: 'no-new-loss',
        after: { status: 'intended', winner: { index: 499 } },
      },
    ]);
  });

  it('rejects malformed or excessive inputs before filtering or deduplicating', () => {
    for (const patch of [
      { property: '' },
      { intended: null },
      { intended: { ...intended, syntax: 'bad syntax' } },
      { expectedTableRevision: 'x'.repeat(129) },
      { before: Array(1) },
      { after: [null] },
      { after: [{ ...plain, feature: '' }] },
      { before: [{ ...plain, property: 'other', source: { ...source, path: '../file' } }] },
      { targets: Array(1) },
      { targets: [{ ...both, version: 1 }] },
      { table: null },
      { table: { entries: Array(1) } },
      { table: { entries: [{ ...entries[0], syntax: 'x'.repeat(129) }] } },
      { table: { entries: [{ ...entries[0], flags: Array(33).fill('opt') }] } },
      { table: { entries: Array(1001).fill(entries[0]) } },
      { targets: Array(1001).fill(both) },
      { before: Array(999).fill(plain) },
      { before: Array(98).fill(plain), targets: Array(101).fill(both) },
    ]) {
      expect(() => compare({ ...input, ...patch } as BrowserPrefixDeclarationOrderInput)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});

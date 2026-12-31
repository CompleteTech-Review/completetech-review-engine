import { describe, expect, it } from 'vitest';
import { checkBrowserPartialSupportNotes } from '../src/browser-partial-support-notes.js';

const usage = {
  feature: 'css.grid',
  source: { repository: 'repo', revision: 'abc', path: 'src/a.css', line: 3 },
};
const target = { browser: 'alpha', version: '1' };
const entry = {
  feature: 'css.grid',
  ...target,
  support: 'partial' as const,
  noteTokens: ['1', '2'],
};
const table = { revision: 'table-1', entries: [entry] };
const inventory = {
  tableRevision: 'table-1',
  definitions: [
    { feature: 'css.grid', number: '1', id: 'grid-note-one' },
    { feature: 'css.grid', number: '2', id: 'grid-note-two' },
  ],
};
const run = (value: unknown) => checkBrowserPartialSupportNotes(value as never);

describe('offline browser partial support notes', () => {
  it('resolves multiple notes for a target and retains usage and identifiers', () => {
    const result = run({ usages: [usage], targets: [target], table, noteInventory: inventory });
    expect(result.diagnostics[0]).toMatchObject({
      status: 'partial',
      supportReason: 'table-partial',
      noteNumbers: ['1', '2'],
      notes: [
        { number: '1', id: 'grid-note-one', feature: 'css.grid', target, usage: usage.source },
        { number: '2', id: 'grid-note-two', feature: 'css.grid', target, usage: usage.source },
      ],
      noteReasons: ['resolved'],
    });
    expect(result.provenance).toMatchObject({
      tableRevision: 'table-1',
      evidenceLevel: 'static_tool',
    });
  });
  it('scopes identical numbers to their feature', () => {
    const other = { ...usage, feature: 'css.flex' };
    const result = run({
      usages: [usage, other],
      targets: [target],
      table: { ...table, entries: [entry, { ...entry, feature: 'css.flex', noteTokens: ['1'] }] },
      noteInventory: {
        ...inventory,
        definitions: [
          ...inventory.definitions,
          { feature: 'css.flex', number: '1', id: 'flex-note' },
        ],
      },
    });
    expect(result.diagnostics[1]?.notes).toMatchObject([{ id: 'flex-note', feature: 'css.flex' }]);
  });
  it('distinguishes absent and stale note metadata from missing feature records', () => {
    expect(run({ usages: [usage], targets: [target], table }).diagnostics[0]).toMatchObject({
      status: 'partial',
      supportReason: 'table-partial',
      noteReasons: ['missing-note-metadata'],
    });
    expect(
      run({
        usages: [usage],
        targets: [target],
        table,
        noteInventory: { ...inventory, tableRevision: 'old' },
      }).diagnostics[0]?.noteReasons,
    ).toEqual(['stale-note-inventory']);
    expect(
      run({
        usages: [usage],
        targets: [target],
        table: { revision: 'table-1', entries: [] },
        noteInventory: inventory,
      }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', supportReason: 'missing-entry', noteReasons: [] });
  });
  it('keeps fully supported controls supported and reports malformed tokens and duplicate definitions', () => {
    const controls = {
      revision: 'table-1',
      entries: [{ ...entry, support: 'supported' as const, noteTokens: [] }],
    };
    expect(
      run({ usages: [usage], targets: [target], table: controls, noteInventory: inventory })
        .diagnostics[0],
    ).toMatchObject({ status: 'supported', notes: [], noteNumbers: [] });
    const malformed = { ...entry, noteTokens: ['1', 'x'] };
    expect(
      run({
        usages: [usage],
        targets: [target],
        table: { ...table, entries: [malformed] },
        noteInventory: inventory,
      }).diagnostics[0]?.noteReasons,
    ).toEqual(['resolved', 'unrecognized-token']);
    expect(
      run({
        usages: [usage],
        targets: [target],
        table,
        noteInventory: {
          ...inventory,
          definitions: [...inventory.definitions, inventory.definitions[0]!],
        },
      }).diagnostics[0]?.noteReasons,
    ).toEqual(['duplicate-definition', 'resolved']);
  });
});

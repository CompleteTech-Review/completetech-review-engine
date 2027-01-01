import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyDeleteBlocks,
  type ForeignKeyDefinition,
  type MigrationForeignKeyDeleteBlockInput,
  type MigrationForeignKeyDeleteBlockDiagnostic,
} from '../src/migration-foreign-key-delete-block.js';

const loc = (line: number) => [{ path: 'migrations/001.sql', line }];
const fk = (
  name: string,
  source: string,
  target: string,
  onDelete: ForeignKeyDefinition['onDelete'],
  line: number,
): ForeignKeyDefinition => ({
  name,
  source: { schema: 'app', table: source },
  target: { schema: 'app', table: target },
  sourceColumns: ['parent_id'],
  targetColumns: ['id'],
  onDelete,
  sources: loc(line),
});
const input = (
  before: ForeignKeyDefinition[],
  after: ForeignKeyDefinition[],
  roots = ['root'],
): MigrationForeignKeyDeleteBlockInput => ({
  roots: roots.map((table) => ({ schema: 'app', table })),
  before: { complete: true, foreignKeys: before },
  after: { complete: true, foreignKeys: after },
});

function witnessKey(id: string, d: MigrationForeignKeyDeleteBlockDiagnostic): string {
  return JSON.stringify([
    id,
    [d.root.schema, d.root.table],
    d.cascadeChain.map((e) => [
      [e.source.schema, e.source.table],
      [e.target.schema, e.target.table],
      e.constraint,
      e.sources,
    ]),
    [
      [d.reference.source.schema, d.reference.source.table],
      [d.reference.target.schema, d.reference.target.table],
      d.reference.constraint,
      d.reference.onDelete,
      d.reference.sources,
    ],
  ]);
}

type Case = {
  id: string;
  description: string;
  roots: MigrationForeignKeyDeleteBlockInput['roots'];
  before: MigrationForeignKeyDeleteBlockInput['before'];
  after: MigrationForeignKeyDeleteBlockInput['after'];
  expected:
    { outcome: 'determinate'; witnesses: string[][] } | { outcome: 'unknown'; reason: string };
};
type Corpus = { version: number; cases: Case[] };
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/migration-foreign-key-delete-block-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

describe('migration foreign key delete block', () => {
  it('reports a newly restrictive incoming reference with a shortest chain and cautious wording', () => {
    const result = compareMigrationForeignKeyDeleteBlocks(
      input(
        [fk('root_child', 'child', 'root', 'CASCADE', 1)],
        [
          fk('root_child', 'child', 'root', 'CASCADE', 1),
          fk('external_child', 'external', 'child', 'RESTRICT', 2),
        ],
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      root: { schema: 'app', table: 'root' },
      cascadeChain: [{ constraint: 'root_child', sources: loc(1) }],
      reference: { constraint: 'external_child', onDelete: 'RESTRICT', sources: loc(2) },
      message: 'Deleting app.root may be rejected when matching rows exist in app.external.',
    });
  });

  it('normalizes paired columns and ignores constraint renames and declaration order', () => {
    const old = {
      ...fk('old_name', 'external', 'child', 'RESTRICT', 2),
      sourceColumns: ['tenant_id', 'parent_id'],
      targetColumns: ['tenant_id', 'id'],
    };
    const renamed = {
      ...old,
      name: 'new_name',
      sourceColumns: ['parent_id', 'tenant_id'],
      targetColumns: ['id', 'tenant_id'],
      sources: loc(3),
    };
    const cascade = fk('root_child', 'child', 'root', 'CASCADE', 1);
    expect(
      compareMigrationForeignKeyDeleteBlocks(input([cascade, old], [renamed, cascade])).diagnostics,
    ).toEqual([]);
  });

  it('rejects incomplete inventories and unknown or unsupported actions before producing findings', () => {
    const cascade = fk('root_child', 'child', 'root', 'CASCADE', 1);
    expect(() =>
      compareMigrationForeignKeyDeleteBlocks({
        ...input([], [cascade]),
        before: { complete: false, foreignKeys: [] },
      }),
    ).toThrow('incomplete or invalid inventory');
    expect(() =>
      compareMigrationForeignKeyDeleteBlocks(
        input(
          [],
          [{ ...fk('ext', 'external', 'child', 'RESTRICT', 2), onDelete: 'MYSTERY' as never }],
        ),
      ),
    ).toThrow('unsupported or unknown delete action');
    expect(() =>
      compareMigrationForeignKeyDeleteBlocks(
        input(
          [],
          [{ ...fk('ext', 'external', 'child', 'RESTRICT', 2), onDelete: 'SET NULL' as never }],
        ),
      ),
    ).toThrow('unsupported or unknown delete action');
  });

  it('replays the local corpus and scores exact witnesses while keeping unknowns separate', () => {
    expect(corpus.version).toBe(1);
    const expectedIds = [
      'basic-new-restrictive',
      'diamond-cycle-closure',
      'self-reference-and-inside-closure',
      'renamed-constraint-clean',
      'unrelated-root-clean',
      'incomplete-inventory-unknown',
      'unknown-action-unknown',
    ];
    expect(corpus.cases.map((c) => c.id).sort()).toEqual([...expectedIds].sort());
    const expected: string[] = [];
    const actual: string[] = [];
    const unknown: Array<{ id: string; reason: string }> = [];
    for (const item of corpus.cases) {
      const args = { roots: item.roots, before: item.before, after: item.after };
      if (item.expected.outcome === 'unknown') {
        expect(() => compareMigrationForeignKeyDeleteBlocks(args), item.id).toThrow(
          item.expected.reason,
        );
        unknown.push({ id: item.id, reason: item.expected.reason });
        continue;
      }
      const result = compareMigrationForeignKeyDeleteBlocks(args);
      for (const witness of item.expected.witnesses) expected.push(JSON.stringify(witness));
      for (const diagnostic of result.diagnostics) actual.push(witnessKey(item.id, diagnostic));
    }
    const unmatched = [...expected];
    let tp = 0;
    for (const item of actual) {
      const index = unmatched.indexOf(item);
      if (index >= 0) {
        unmatched.splice(index, 1);
        tp++;
      }
    }
    const fp = actual.length - tp;
    const fn = unmatched.length;
    console.info('Foreign key delete block corpus scores', {
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
      unknown,
    });
    expect({ tp, fp, fn, unknown }).toEqual({
      tp: expected.length,
      fp: 0,
      fn: 0,
      unknown: [
        { id: 'incomplete-inventory-unknown', reason: 'incomplete or invalid inventory' },
        { id: 'unknown-action-unknown', reason: 'unsupported or unknown delete action' },
      ],
    });
  });
});

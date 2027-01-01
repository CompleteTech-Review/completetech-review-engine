import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareMarkdownFootnoteCycles,
  MARKDOWN_FOOTNOTE_CYCLES_VERSION,
  type MarkdownFootnoteCycleDiagnostic as Diagnostic,
  type MarkdownFootnoteCycleSnapshot as Snapshot,
} from '../src/markdown-footnote-cycles.js';

type Example = {
  id: string;
  base: Snapshot;
  head: Snapshot;
  expected: Diagnostic[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/footnote-reachability-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: Example[];
};

function example(id: string) {
  const entry = corpus.cases.find((item) => item.id === id);
  if (!entry) throw new Error(`Missing case ${id}`);
  return entry;
}

// Check the supplied ring directly. Base identity survives line moves, while
// every reported location must point to an actual reference in head.
function reachableCycle(snapshot: Snapshot, hit: Diagnostic, revision: 'base' | 'head') {
  const { documentPath, occurrenceId, witness } = hit;
  const local = snapshot.uses.filter((use) => use.documentPath === documentPath);
  const body = local.find((use) => !use.owner && use.occurrenceId === occurrenceId);
  if (!body || (revision === 'head' && body.line !== hit.line)) return false;

  const definitions = snapshot.definitions.filter((d) => d.documentPath === documentPath);
  const unique = (label: string) => definitions.filter((d) => d.label === label).length === 1;
  if (!unique(body.label)) return false;
  const edges = local.filter(
    (use) => use.owner?.documentPath === documentPath && unique(use.label),
  );
  const reachable = new Set([body.label]);
  for (const source of reachable) {
    for (const edge of edges) {
      if (edge.owner?.label === source) reachable.add(edge.label);
    }
  }

  // Each step names the target. The last target owns the first reference,
  // including when a single step has to prove a self-loop.
  return witness.every(
    ({ label, line }, index) =>
      reachable.has(label) &&
      edges.some(
        (edge) =>
          edge.owner?.label === witness.at(index - 1)!.label &&
          edge.label === label &&
          (revision === 'base' || edge.line === line),
      ),
  );
}

function validWitness({ base, head }: Example, hit: Diagnostic) {
  const labels = hit.witness.map((step) => step.label);
  return (
    base.complete &&
    head.complete &&
    labels.length > 0 &&
    new Set(labels).size === labels.length &&
    reachableCycle(head, hit, 'head') &&
    !reachableCycle(base, hit, 'base')
  );
}

function identity(hit: Diagnostic) {
  const steps = hit.witness.map(({ label, line }) => [label, line]);
  const rotations = steps.map((_, i) => JSON.stringify([...steps.slice(i), ...steps.slice(0, i)]));
  return JSON.stringify([
    hit.code,
    hit.documentPath,
    hit.occurrenceId,
    hit.line,
    rotations.sort()[0],
  ]);
}

// Match only within this PR. Invalid evidence stays in the prediction count.
function score(entry: Example, actual: readonly Diagnostic[]) {
  const unmatched = entry.expected.map(identity);
  for (const hit of actual) {
    if (!validWitness(entry, hit)) continue;
    const index = unmatched.indexOf(identity(hit));
    if (index >= 0) unmatched.splice(index, 1);
  }
  const tp = entry.expected.length - unmatched.length;
  return { tp, fp: actual.length - tp, fn: unmatched.length };
}

function reversed(snapshot: Snapshot) {
  return {
    complete: snapshot.complete,
    definitions: [...snapshot.definitions].reverse(),
    uses: [...snapshot.uses].reverse(),
  };
}

describe('DocSmith footnote reachability corpus v1', () => {
  it('pins the paired inventories and the single-reference activation and repair', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'footnote-reachability-corpus-v1',
      agentId: 'docsmith',
      checkerVersion: MARKDOWN_FOOTNOTE_CYCLES_VERSION,
    });
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length])).toEqual([
      ['activate-unused-cycle', 1],
      ['converging-bodies', 2],
      ['direct-self-loop', 1],
      ['reused-labels', 2],
      ['shared-acyclic-suffix', 0],
      ['remove-one-edge', 0],
      ['moved-existing-cycle', 0],
      ['incomplete-base', 0],
      ['incomplete-head', 0],
    ]);

    const { base, head } = example('activate-unused-cycle');
    const bodies = head.uses.filter((use) => !use.owner);
    expect(bodies).toHaveLength(1);
    expect({ ...head, uses: head.uses.filter((use) => use.owner) }).toEqual(base);

    const repair = example('remove-one-edge');
    expect(repair.base).toEqual(head);
    const remaining = head.uses.filter((use) => use.occurrenceId !== 'c-to-a');
    expect(remaining).toHaveLength(head.uses.length - 1);
    expect(repair.head).toEqual({ ...head, uses: remaining });
    const [cycle] = example('activate-unused-cycle').expected;
    expect(reachableCycle(repair.base, cycle!, 'base')).toBe(true);
    expect(reachableCycle(repair.head, cycle!, 'head')).toBe(false);
    expect(example('shared-acyclic-suffix').head).toEqual(example('converging-bodies').base);
  });

  it('scores complete cases one to one and counts incomplete abstentions separately', () => {
    const incomplete: string[] = [];
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const entry of corpus.cases) {
      const { id, base, head, expected } = entry;
      const result = compareMarkdownFootnoteCycles({ base, head });
      expect(result.validatorVersion).toBe(corpus.checkerVersion);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(compareMarkdownFootnoteCycles({ base: reversed(base), head: reversed(head) })).toEqual(
        result,
      );
      if (!base.complete || !head.complete) {
        expect(result.diagnostics, id).toEqual([]);
        incomplete.push(id);
        continue;
      }
      for (const label of expected) expect(validWitness(entry, label), id).toBe(true);
      const counts = score(entry, result.diagnostics);
      expect(counts, id).toEqual({ tp: expected.length, fp: 0, fn: 0 });
      tp += counts.tp;
      fp += counts.fp;
      fn += counts.fn;
    }
    expect(incomplete).toEqual(['incomplete-base', 'incomplete-head']);
    const loop = example('direct-self-loop');
    expect(example('incomplete-base')).toMatchObject({
      base: { ...loop.base, complete: false },
      head: loop.head,
    });
    expect(example('incomplete-head')).toMatchObject({
      base: loop.base,
      head: { ...loop.head, complete: false },
    });
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn) }).toEqual({
      tp: 6,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a real cycle witness transplanted between documents with the same labels', () => {
    const entry = example('reused-labels');
    const [first, second] = compareMarkdownFootnoteCycles(entry).diagnostics;
    expect(first!.documentPath).not.toBe(second!.documentPath);
    expect(first!.witness.map((step) => step.label)).toEqual(
      second!.witness.map((step) => step.label),
    );
    const transplant = { ...second!, witness: first!.witness };
    expect(validWitness(entry, transplant)).toBe(false);
    expect(score(entry, [first!, transplant])).toEqual({ tp: 1, fp: 1, fn: 1 });
    // Even a matching but corrupted label cannot authorize the foreign lines.
    const corrupted = { ...entry, expected: [first!, transplant] };
    expect(score(corrupted, [first!, transplant])).toEqual({ tp: 1, fp: 1, fn: 1 });
  });

  it('recognizes a rotated cycle across different entry points and line moves', () => {
    const entry = example('moved-existing-cycle');
    const existing: Diagnostic = {
      code: 'new-reachable-cycle',
      documentPath: 'docs/log.md',
      occurrenceId: 'weather',
      line: 7,
      witness: [
        { label: 'rain', line: 26 },
        { label: 'snow', line: 16 },
      ],
    };
    expect(reachableCycle(entry.head, existing, 'head')).toBe(true);
    expect(validWitness(entry, existing)).toBe(false);

    const activated = example('activate-unused-cycle');
    const hit = activated.expected[0]!;
    const rotated = { ...hit, witness: [...hit.witness.slice(1), hit.witness[0]!] };
    expect(score(activated, [rotated])).toEqual({ tp: 1, fp: 0, fn: 0 });
  });

  it('rejects an unreachable loop, a broken edge sequence and a definition line', () => {
    const entry = example('activate-unused-cycle');
    const hit = entry.expected[0]!;
    for (const witness of [
      [],
      [{ label: 'aside', line: 51 }],
      [...hit.witness].reverse(),
      hit.witness.map((step) => ({ ...step, line: step.line - 1 })),
    ]) {
      expect(validWitness(entry, { ...hit, witness })).toBe(false);
    }
  });

  it('cannot use a duplicate finding to cover another body reaching the same cycle', () => {
    const entry = example('converging-bodies');
    const [first] = compareMarkdownFootnoteCycles(entry).diagnostics;
    expect(score(entry, [first!, first!])).toEqual({ tp: 1, fp: 1, fn: 1 });
  });
});

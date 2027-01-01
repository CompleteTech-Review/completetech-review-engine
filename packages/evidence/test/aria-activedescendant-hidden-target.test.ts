import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaActivedescendantHiddenTarget,
  type AriaActiveDescendantObservation,
} from '../src/aria-activedescendant-hidden-target.js';

const provenance = { status: 'executed' as const, tool: 'aria-lint', toolVersion: '1.0.0' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'aria-lint',
      toolVersion: '1.0.0',
      rule: 'hidden-active-descendant',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const observation = (
  documentId: string,
  ownerId: string | null,
  targetId: string | null,
  line: number,
  visibility: 'visible' | 'hidden' | 'dynamic',
  options: Partial<{
    path: string;
    rule: string;
    hidingAncestorLocation: AriaActiveDescendantObservation['hidingAncestorLocation'];
  }> = {},
): AriaActiveDescendantObservation => ({
  documentId,
  ownerId,
  targetId,
  effectiveVisibility: visibility,
  rule: options.rule ?? 'hidden-active-descendant',
  location: { path: options.path ?? 'src/widget.tsx', line },
  hidingAncestorLocation: options.hidingAncestorLocation ?? null,
});
const snap = (...observations: AriaActiveDescendantObservation[]) => ({
  complete: true as const,
  observations,
});
const changed = [{ path: 'src/widget.tsx', lines: [{ start: 1, end: 20 }] }];
const run = (
  before: ReturnType<typeof snap>,
  after: ReturnType<typeof snap>,
  files = changed,
  rules = mappings,
) => evaluateAriaActivedescendantHiddenTarget(provenance, rules, before, after, files);

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/aria-activedescendant-hidden-target-v1/corpus.json',
    import.meta.url,
  ),
);

describe('ARIA active descendant hidden target', () => {
  it('reports a surviving reference when its target becomes directly hidden', () => {
    const result = run(
      snap(observation('doc', 'owner', 'target', 3, 'visible')),
      snap(observation('doc', 'owner', 'target', 3, 'hidden')),
    );
    expect(result.diagnostics).toMatchObject([
      { location: { line: 3 }, mapping: 'mapped', wcag: ['4.1.2'], evidenceLevel: 'static_tool' },
    ]);
    expect(result.uncertain).toBe(0);
  });

  it('attributes ancestor hiding when the reference line stayed unchanged', () => {
    const result = run(
      snap(observation('doc', 'owner', 'target', 3, 'visible')),
      snap(
        observation('doc', 'owner', 'target', 3, 'hidden', {
          hidingAncestorLocation: { path: 'src/widget.tsx', line: 17 },
        }),
      ),
      [{ path: 'src/widget.tsx', lines: [{ start: 17, end: 17 }] }],
    );
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([17]);
  });

  it('ignores already hidden targets, visible replacements, and changes outside the diff', () => {
    const before = snap(
      observation('doc', 'owner', 'old', 3, 'hidden'),
      observation('doc', 'owner2', 'same', 5, 'visible'),
      observation('doc', 'owner3', 'same', 7, 'visible'),
    );
    const after = snap(
      observation('doc', 'owner', 'old', 3, 'hidden'),
      observation('doc', 'owner2', 'replacement', 5, 'hidden'),
      observation('doc', 'owner3', 'same', 7, 'hidden'),
    );
    const result = run(before, after, [{ path: 'src/widget.tsx', lines: [{ start: 5, end: 5 }] }]);
    expect(result.diagnostics).toEqual([]);
    expect(result.unchanged).toBe(1);
  });

  it('keeps duplicate target ids in separate documents independent', () => {
    const result = run(
      snap(
        observation('doc-a', 'owner', 'shared', 2, 'visible'),
        observation('doc-b', 'owner', 'shared', 8, 'visible'),
      ),
      snap(
        observation('doc-a', 'owner', 'shared', 2, 'hidden'),
        observation('doc-b', 'owner', 'shared', 8, 'visible'),
      ),
    );
    expect(result.diagnostics.map((item) => item.location.line)).toEqual([2]);
  });

  it('counts dynamic visibility and unresolved identities as uncertain', () => {
    const result = run(
      snap(
        observation('doc', 'dynamic', 'a', 2, 'visible'),
        observation('doc', 'unresolved', 'b', 4, 'visible'),
      ),
      snap(
        observation('doc', 'dynamic', 'a', 2, 'dynamic'),
        observation('doc', null, 'b', 4, 'hidden'),
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertain).toBe(2);
  });

  it('rejects incomplete snapshots and requires mapped rule identities to be supplied', () => {
    expect(() =>
      evaluateAriaActivedescendantHiddenTarget(
        provenance,
        mappings,
        { complete: false as never, observations: [] },
        snap(),
        changed,
      ),
    ).toThrow('invalid normalized input');
    const unmapped = run(
      snap(observation('doc', 'owner', 'target', 3, 'visible')),
      snap(observation('doc', 'owner', 'target', 3, 'hidden', { rule: 'missing-mapping' })),
    );
    expect(unmapped.diagnostics[0]).toMatchObject({ mapping: 'unmapped', wcag: [] });
  });

  it('scores seeded and clean corpus labels independently by document and affected element', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      provenance: typeof provenance;
      mappings: typeof mappings;
      cases: Array<{
        id: string;
        changedFiles: typeof changed;
        before: AriaActiveDescendantObservation[];
        after: AriaActiveDescendantObservation[];
        expected: Array<{
          documentId: string;
          ownerId: string;
          targetId: string;
          path: string;
          line: number;
        }>;
        expectedUncertain?: number;
      }>;
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id)).toEqual([
      'seeded-direct-hide-and-independent-doc-labels',
      'seeded-ancestor-hide-reference-unchanged',
      'clean-already-hidden-visible-replacement-and-dynamic',
    ]);
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let uncertainty = 0;
    for (const item of corpus.cases) {
      const result = evaluateAriaActivedescendantHiddenTarget(
        corpus.provenance,
        corpus.mappings,
        snap(...item.before),
        snap(...item.after),
        item.changedFiles,
      );
      uncertainty += result.uncertain;
      expect(result.uncertain, item.id).toBe(item.expectedUncertain ?? 0);
      const expected = item.expected.map((entry) => JSON.stringify(entry));
      const actual = result.diagnostics.flatMap((diagnostic) => {
        const owners = item.after.filter(
          (entry) =>
            entry.effectiveVisibility === 'hidden' &&
            entry.documentId &&
            entry.ownerId &&
            entry.targetId &&
            ((entry.location.path === diagnostic.location.path &&
              entry.location.line === diagnostic.location.line) ||
              (entry.hidingAncestorLocation?.path === diagnostic.location.path &&
                entry.hidingAncestorLocation.line === diagnostic.location.line)),
        );
        return owners.map((entry) =>
          JSON.stringify({
            documentId: entry.documentId,
            ownerId: entry.ownerId,
            targetId: entry.targetId,
            path: diagnostic.location.path,
            line: diagnostic.location.line,
          }),
        );
      });
      const remaining = [...expected];
      for (const label of actual) {
        const index = remaining.indexOf(label);
        if (index >= 0) {
          truePositives++;
          remaining.splice(index, 1);
        } else extras++;
      }
      misses += remaining.length;
    }
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    expect({ truePositives, extras, misses, precision, recall, uncertainty }).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      uncertainty: 1,
    });
  });
});

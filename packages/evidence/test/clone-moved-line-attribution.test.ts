import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  attributeMovedClonePairs,
  CLONE_MOVED_LINE_MAX_PAIRS,
  CLONE_MOVED_LINE_MAX_SEGMENTS,
  type AmbiguousClonePair,
  type CloneMovedLineAttributionInput,
  type CloneMovedLineSnapshot,
  type NewClonePair,
  type RetainedClonePair,
  type UnchangedLineSegment,
} from '../src/clone-moved-line-attribution.js';
import type { CloneBlock, ClonePair } from '../src/clone-block-evidence.js';
import { correlateJscpdReportPairs } from '../src/jscpd-report-pairs.js';
import { NormalizationError } from '../src/sarif.js';

const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };

const block = (path: string, start: number, end: number): CloneBlock => ({ path, start, end });
const pair = (first: CloneBlock, second: CloneBlock): ClonePair => ({ first, second });
const seg = (base: CloneBlock, head: CloneBlock): UnchangedLineSegment => ({ base, head });
const snapshot = (
  pairs: readonly ClonePair[],
  overrides: Partial<CloneMovedLineSnapshot> = {},
): CloneMovedLineSnapshot => ({
  complete: true,
  pairs,
  provenance,
  origin: 'executed',
  ...overrides,
});

interface WitnessObservation {
  readonly caseId: string;
  readonly witness: NewClonePair;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly classification: 'clean' | 'defect' | 'unknown' | 'rejected';
  readonly unknownReason?: string;
  readonly rejected?: string;
  readonly input: CloneMovedLineAttributionInput;
  readonly defectLabels?: readonly NewClonePair[];
  readonly expectedRetained?: readonly RetainedClonePair[];
  readonly expectedAmbiguous?: readonly AmbiguousClonePair[];
}

interface Corpus {
  readonly version: number;
  readonly scope: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/clone-moved-line-attribution-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredCaseIds = [
  'inserted-header-shifted-retained-clean',
  'deleted-interval-above-clone-retained-clean',
  'file-move-and-reversed-orientation-retained-clean',
  'contiguous-split-segments-retained-clean',
  'two-matching-copies-shifted-and-third-introduced-defect',
  'changed-content-inside-one-endpoint-defect',
  'new-copy-in-changed-file-with-shifted-peer-defect',
  'partial-mapping-and-deleted-interior-ambiguous-unknown',
  'incomplete-head-scan-unknown',
  'invalid-overlapping-segments-rejected-control',
];

function witnessEquals(a: NewClonePair, b: NewClonePair): boolean {
  return (
    a.code === b.code &&
    a.first.path === b.first.path &&
    a.first.start === b.first.start &&
    a.first.end === b.first.end &&
    a.first.overlapsChangedLines === b.first.overlapsChangedLines &&
    a.second.path === b.second.path &&
    a.second.start === b.second.start &&
    a.second.end === b.second.end &&
    a.second.overlapsChangedLines === b.second.overlapsChangedLines
  );
}

function scoreExactWitnesses(
  labels: readonly WitnessObservation[],
  observations: readonly WitnessObservation[],
) {
  const remaining = [...labels];
  let truePositives = 0;
  for (const observation of observations) {
    const index = remaining.findIndex(
      (label) =>
        label.caseId === observation.caseId && witnessEquals(label.witness, observation.witness),
    );
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = observations.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: observations.length ? truePositives / observations.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

function reversedEquivalent(input: CloneMovedLineAttributionInput): CloneMovedLineAttributionInput {
  const flipPairs = (pairs: readonly ClonePair[]) =>
    [...pairs].reverse().map(({ first, second }) => ({ first: second, second: first }));
  return {
    base: { ...input.base, pairs: flipPairs(input.base.pairs) },
    head: { ...input.head, pairs: flipPairs(input.head.pairs) },
    changedFiles: [...input.changedFiles]
      .reverse()
      .map((file) => ({ path: file.path, lines: [...file.lines].reverse() })),
    unchangedSegments: [...input.unchangedSegments].reverse(),
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map(({ id }) => id);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(ids).size).toBe(ids.length);
  return corpus;
}

describe('clone moved-line attribution', () => {
  it('accepts pairs compatible with the existing jscpd adapter and normalizes per-revision roots', () => {
    const baseRoot = '/work/base';
    const headRoot = '/work/head';
    const headJscpd = correlateJscpdReportPairs(
      {
        duplicates: [
          {
            firstFile: { name: `${headRoot}/src/a.ts`, start: 16, end: 24 },
            secondFile: { name: './src/b.ts', start: 30, end: 38 },
          },
        ],
      },
      headRoot,
      [{ path: 'src/a.ts', lines: [{ start: 16, end: 24 }] }],
      provenance,
      'executed',
    );

    const result = attributeMovedClonePairs({
      base: snapshot(
        [pair(block(`${baseRoot}/src/b.ts`, 30, 38), block(`${baseRoot}/src/a.ts`, 10, 18))],
        { repositoryRoot: baseRoot },
      ),
      head: snapshot(headJscpd.diagnostics, { repositoryRoot: headRoot }),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 6 }] }],
      unchangedSegments: [
        seg(block(`${baseRoot}/src/a.ts`, 1, 40), block(`${headRoot}/src/a.ts`, 7, 46)),
        seg(block(`${baseRoot}/src/b.ts`, 1, 50), block(`${headRoot}/src/b.ts`, 1, 50)),
      ],
    });

    expect(result).toEqual({
      status: 'complete',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      retained: [
        {
          code: 'retained-duplicate-block',
          first: { base: block('src/a.ts', 10, 18), head: block('src/a.ts', 16, 24) },
          second: { base: block('src/b.ts', 30, 38), head: block('src/b.ts', 30, 38) },
        },
      ],
      newPairs: [],
      ambiguous: [],
    });
  });

  it('distinguishes two matching copies where one shifts cleanly and the other changes inside', () => {
    const result = attributeMovedClonePairs({
      base: snapshot([
        pair(block('src/a.ts', 10, 15), block('src/shared.ts', 1, 6)),
        pair(block('src/a.ts', 30, 35), block('src/shared.ts', 1, 6)),
      ]),
      head: snapshot([
        pair(block('src/a.ts', 14, 19), block('src/shared.ts', 1, 6)),
        pair(block('src/a.ts', 34, 39), block('src/shared.ts', 1, 6)),
      ]),
      changedFiles: [
        {
          path: 'src/a.ts',
          lines: [
            { start: 1, end: 4 },
            { start: 36, end: 36 },
          ],
        },
      ],
      unchangedSegments: [
        seg(block('src/a.ts', 1, 31), block('src/a.ts', 5, 35)),
        seg(block('src/a.ts', 33, 50), block('src/a.ts', 37, 54)),
        seg(block('src/shared.ts', 1, 20), block('src/shared.ts', 1, 20)),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.retained).toEqual([
      {
        code: 'retained-duplicate-block',
        first: { base: block('src/a.ts', 10, 15), head: block('src/a.ts', 14, 19) },
        second: { base: block('src/shared.ts', 1, 6), head: block('src/shared.ts', 1, 6) },
      },
    ]);
    expect(result.newPairs).toEqual([
      {
        code: 'new-duplicate-block',
        first: { ...block('src/a.ts', 34, 39), overlapsChangedLines: true },
        second: { ...block('src/shared.ts', 1, 6), overlapsChangedLines: false },
      },
    ]);
    expect(result.ambiguous).toEqual([]);
  });

  it('never infers unchanged content from equal lengths and separates all ambiguous mapping classes', () => {
    const result = attributeMovedClonePairs({
      base: snapshot([
        pair(block('src/unmapped-a.ts', 10, 15), block('src/unmapped-b.ts', 20, 25)),
        pair(block('src/one-side-a.ts', 10, 15), block('src/one-side-b.ts', 20, 25)),
        pair(block('src/reordered.ts', 10, 19), block('src/peer.ts', 1, 10)),
      ]),
      head: snapshot([
        // Both endpoints unmapped despite identical paths and lengths.
        pair(block('src/unmapped-a.ts', 10, 15), block('src/unmapped-b.ts', 20, 25)),
        // Only one endpoint mapped despite equal length on the other.
        pair(block('src/one-side-a.ts', 10, 15), block('src/one-side-b.ts', 20, 25)),
        // Both endpoints mapped contiguously, but base did not contain the pair.
        pair(block('src/mapped-x.ts', 5, 10), block('src/mapped-y.ts', 5, 10)),
        // Split across reordered base chunks (non-contiguous on base).
        pair(block('src/reordered.ts', 10, 19), block('src/peer.ts', 1, 10)),
        // Split across two distinct base files stitched into one head block.
        pair(block('src/stitched.ts', 1, 10), block('src/peer.ts', 1, 10)),
      ]),
      changedFiles: [],
      unchangedSegments: [
        seg(block('src/one-side-a.ts', 1, 20), block('src/one-side-a.ts', 1, 20)),
        seg(block('src/mapped-x.ts', 1, 20), block('src/mapped-x.ts', 1, 20)),
        seg(block('src/mapped-y.ts', 1, 20), block('src/mapped-y.ts', 1, 20)),
        seg(block('src/peer.ts', 1, 20), block('src/peer.ts', 1, 20)),
        seg(block('src/reordered.ts', 15, 19), block('src/reordered.ts', 10, 14)),
        seg(block('src/reordered.ts', 10, 14), block('src/reordered.ts', 15, 19)),
        seg(block('src/part-a.ts', 1, 5), block('src/stitched.ts', 1, 5)),
        seg(block('src/part-b.ts', 1, 5), block('src/stitched.ts', 6, 10)),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.retained).toEqual([]);
    expect(result.newPairs).toEqual([]);
    expect(
      result.ambiguous.map((item) => ({
        first: item.first.path,
        second: item.second.path,
        reason: item.reason,
      })),
    ).toEqual([
      { first: 'src/mapped-x.ts', second: 'src/mapped-y.ts', reason: 'unmatched_mapped_pair' },
      { first: 'src/one-side-a.ts', second: 'src/one-side-b.ts', reason: 'partial_pair_mapping' },
      {
        first: 'src/peer.ts',
        second: 'src/reordered.ts',
        reason: 'non_contiguous_segment_mapping',
      },
      { first: 'src/peer.ts', second: 'src/stitched.ts', reason: 'non_contiguous_segment_mapping' },
      { first: 'src/unmapped-a.ts', second: 'src/unmapped-b.ts', reason: 'unmapped_endpoints' },
    ]);
  });

  it('handles safe integer boundaries without overflow and leaves inputs unmutated', () => {
    const high = Number.MAX_SAFE_INTEGER - 20;
    const input: CloneMovedLineAttributionInput = {
      base: snapshot([pair(block('src/a.ts', high, high + 5), block('src/b.ts', 1, 6))]),
      head: snapshot([pair(block('src/a.ts', high + 10, high + 15), block('src/b.ts', 1, 6))]),
      changedFiles: [],
      unchangedSegments: [
        seg(block('src/a.ts', high, high + 2), block('src/a.ts', high + 10, high + 12)),
        seg(block('src/a.ts', high + 3, high + 5), block('src/a.ts', high + 13, high + 15)),
        seg(block('src/b.ts', 1, 10), block('src/b.ts', 1, 10)),
      ],
    };
    const beforeSnapshot = JSON.stringify(input);
    const result = attributeMovedClonePairs(input);
    expect(JSON.stringify(input)).toBe(beforeSnapshot);
    expect(result.status).toBe('complete');
    expect(result.retained).toEqual([
      {
        code: 'retained-duplicate-block',
        first: {
          base: block('src/a.ts', high, high + 5),
          head: block('src/a.ts', high + 10, high + 15),
        },
        second: { base: block('src/b.ts', 1, 6), head: block('src/b.ts', 1, 6) },
      },
    ]);
  });

  it('returns incomplete static_tool results when either base or head scan is incomplete', () => {
    const baseIncomplete = attributeMovedClonePairs({
      base: snapshot([], { complete: false }),
      head: snapshot([pair(block('src/a.ts', 1, 5), block('src/b.ts', 1, 5))]),
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 5 }] }],
      unchangedSegments: [],
    });
    expect(baseIncomplete).toEqual({
      status: 'incomplete',
      reason: 'incomplete_scan',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '4.0.5', tier: 0 },
      retained: [],
      newPairs: [],
      ambiguous: [],
    });
  });

  it('enforces static_tool executed jscpd tier-0 provenance and matching versions even on incomplete scans', () => {
    const base = snapshot([], { complete: false });
    const head = snapshot([], { complete: false });

    expect(() =>
      attributeMovedClonePairs({
        base,
        head: { ...head, origin: 'caller_claimed' },
        changedFiles: [],
        unchangedSegments: [],
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));

    expect(() =>
      attributeMovedClonePairs({
        base: { ...base, origin: 'model_inferred' },
        head,
        changedFiles: [],
        unchangedSegments: [],
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));

    expect(() =>
      attributeMovedClonePairs({
        base,
        head: { ...head, provenance: { toolName: 'eslint', toolVersion: '4.0.5', tier: 0 } },
        changedFiles: [],
        unchangedSegments: [],
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));

    expect(() =>
      attributeMovedClonePairs({
        base,
        head: { ...head, provenance: { toolName: 'jscpd', toolVersion: '4.0.5', tier: 1 } },
        changedFiles: [],
        unchangedSegments: [],
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));

    expect(() =>
      attributeMovedClonePairs({
        base,
        head: { ...head, provenance: { toolName: 'jscpd', toolVersion: '4.0.6', tier: 0 } },
        changedFiles: [],
        unchangedSegments: [],
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));
  });

  it('rejects overlapping base/head segments, fan-out copies, mismatched lengths, self-pairs, and bounds violations', () => {
    const run = (
      segments: readonly UnchangedLineSegment[],
      pairs: readonly ClonePair[] = [],
      complete = true,
    ) =>
      attributeMovedClonePairs({
        base: snapshot(pairs, { complete }),
        head: snapshot(pairs, { complete }),
        changedFiles: [],
        unchangedSegments: segments,
      });

    // Overlapping base ranges in same file (even when scan is incomplete).
    expect(() =>
      run(
        [
          seg(block('src/a.ts', 1, 10), block('src/a.ts', 1, 10)),
          seg(block('src/a.ts', 10, 15), block('src/a.ts', 20, 25)),
        ],
        [],
        false,
      ),
    ).toThrow(new NormalizationError('invalid_input'));

    // Overlapping base range fanned out into two head files (copy masquerading as unchanged).
    expect(() =>
      run([
        seg(block('src/a.ts', 1, 10), block('src/a.ts', 1, 10)),
        seg(block('src/a.ts', 5, 10), block('src/copy.ts', 1, 6)),
      ]),
    ).toThrow(new NormalizationError('invalid_input'));

    // Overlapping head ranges in same file.
    expect(() =>
      run([
        seg(block('src/a.ts', 1, 5), block('src/x.ts', 10, 14)),
        seg(block('src/b.ts', 1, 5), block('src/x.ts', 14, 18)),
      ]),
    ).toThrow(new NormalizationError('invalid_input'));

    // Mismatched segment lengths.
    expect(() => run([seg(block('src/a.ts', 1, 10), block('src/a.ts', 1, 11))])).toThrow(
      new NormalizationError('invalid_input'),
    );

    // Self-identical clone pair.
    expect(() => run([], [pair(block('src/a.ts', 1, 5), block('src/a.ts', 1, 5))])).toThrow(
      new NormalizationError('invalid_input'),
    );

    // Path traversal.
    expect(() => run([seg(block('../secret.ts', 1, 2), block('src/a.ts', 1, 2))])).toThrow(
      new NormalizationError('invalid_input'),
    );

    // Sparse segment array.
    const sparse = new Array<UnchangedLineSegment>(2);
    sparse[1] = seg(block('src/a.ts', 1, 2), block('src/a.ts', 1, 2));
    expect(() => run(sparse)).toThrow(new NormalizationError('invalid_input'));

    // Size limits on pairs and segments.
    const tooManyPairs = Array.from({ length: CLONE_MOVED_LINE_MAX_PAIRS + 1 }, (_, i) =>
      pair(block('src/a.ts', i + 1, i + 1), block('src/b.ts', i + 1, i + 1)),
    );
    expect(() => run([], tooManyPairs)).toThrow(new NormalizationError('size_limit'));

    const tooManySegments = Array.from({ length: CLONE_MOVED_LINE_MAX_SEGMENTS + 1 }, (_, i) =>
      seg(block('src/a.ts', i + 1, i + 1), block('src/a.ts', i + 1, i + 1)),
    );
    expect(() => run(tooManySegments)).toThrow(new NormalizationError('size_limit'));
  });
});

describe('clone moved-line attribution corpus v1', () => {
  it('replays clean and defect labels with exact-witness precision and recall, keeping unknowns separate', () => {
    const corpus = loadCorpus();
    const expectedDefects: WitnessObservation[] = [];
    const observedDefects: WitnessObservation[] = [];
    const cleanCases: string[] = [];
    const defectCases: string[] = [];
    const unknownCases: string[] = [];
    const rejectedCases: string[] = [];
    let retainedWitnessCount = 0;
    let ambiguousWitnessCount = 0;

    for (const item of corpus.cases) {
      if (item.classification === 'rejected') {
        expect(() => attributeMovedClonePairs(item.input), item.id).toThrow(
          new NormalizationError(item.rejected as NormalizationError['reason']),
        );
        rejectedCases.push(item.id);
        continue;
      }

      const result = attributeMovedClonePairs(item.input);
      expect(result.source, item.id).toBe('static_tool');
      expect(result.evidenceLevel, item.id).toBe('static_tool');
      expect(
        attributeMovedClonePairs(reversedEquivalent(item.input)),
        `${item.id}: order invariance`,
      ).toEqual(result);

      if (item.classification === 'unknown') {
        expect(item.defectLabels, `${item.id}: unknown has no scored defect labels`).toEqual([]);
        if (item.unknownReason === 'incomplete_scan') {
          expect(result.status, item.id).toBe('incomplete');
          if (result.status === 'incomplete') expect(result.reason).toBe('incomplete_scan');
        } else {
          expect(result.status, item.id).toBe('complete');
          expect(result.retained, item.id).toEqual(item.expectedRetained);
          expect(result.newPairs, item.id).toEqual([]);
          expect(result.ambiguous, item.id).toEqual(item.expectedAmbiguous);
          ambiguousWitnessCount += result.ambiguous.length;
        }
        unknownCases.push(item.id);
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      expect(result.retained, `${item.id}: exact retained witnesses`).toEqual(
        item.expectedRetained,
      );
      expect(result.ambiguous, `${item.id}: no unexpected unknowns`).toEqual(
        item.expectedAmbiguous,
      );
      retainedWitnessCount += result.retained.length;

      const caseLabels = item.defectLabels!.map((witness) => ({ caseId: item.id, witness }));
      const caseObserved = result.newPairs.map((witness) => ({ caseId: item.id, witness }));
      expectedDefects.push(...caseLabels);
      observedDefects.push(...caseObserved);

      if (item.classification === 'clean') {
        expect(caseLabels, `${item.id}: clean case has empty defect labels`).toEqual([]);
        expect(caseObserved, `${item.id}: clean case produces no defect witnesses`).toEqual([]);
        cleanCases.push(item.id);
      } else {
        expect(caseLabels.length, `${item.id}: defect case has labels`).toBeGreaterThan(0);
        defectCases.push(item.id);
      }
    }

    const measured = scoreExactWitnesses(expectedDefects, observedDefects);
    console.info('clone moved-line attribution local score', measured, {
      cleanCases,
      defectCases,
      unknownCases,
      rejectedCases,
      retainedWitnessCount,
      ambiguousWitnessCount,
    });

    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(cleanCases).toEqual([
      'inserted-header-shifted-retained-clean',
      'deleted-interval-above-clone-retained-clean',
      'file-move-and-reversed-orientation-retained-clean',
      'contiguous-split-segments-retained-clean',
    ]);
    expect(defectCases).toEqual([
      'two-matching-copies-shifted-and-third-introduced-defect',
      'changed-content-inside-one-endpoint-defect',
      'new-copy-in-changed-file-with-shifted-peer-defect',
    ]);
    expect(unknownCases).toEqual([
      'partial-mapping-and-deleted-interior-ambiguous-unknown',
      'incomplete-head-scan-unknown',
    ]);
    expect(rejectedCases).toEqual(['invalid-overlapping-segments-rejected-control']);
    expect(retainedWitnessCount).toBe(5);
    expect(ambiguousWitnessCount).toBe(2);
  });

  it('rejects deliberately altered exact witness coordinates and changed-line flags', () => {
    const item = loadCorpus().cases.find(
      ({ id }) => id === 'changed-content-inside-one-endpoint-defect',
    )!;
    const result = attributeMovedClonePairs(item.input);
    const observed = result.newPairs.map((witness) => ({ caseId: item.id, witness }));

    const wrongLine = item.defectLabels!.map((witness) => ({
      caseId: item.id,
      witness: { ...witness, first: { ...witness.first, end: witness.first.end + 1 } },
    }));
    expect(scoreExactWitnesses(wrongLine, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const wrongFlag = item.defectLabels!.map((witness) => ({
      caseId: item.id,
      witness: {
        ...witness,
        first: { ...witness.first, overlapsChangedLines: !witness.first.overlapsChangedLines },
      },
    }));
    expect(scoreExactWitnesses(wrongFlag, observed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});

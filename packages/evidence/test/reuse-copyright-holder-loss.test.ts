import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateReuseCopyrightHolderLoss,
  REUSE_COPYRIGHT_HOLDER_LOSS_VERSION,
  type ReuseCopyrightHolderLossInput,
} from '../src/reuse-copyright-holder-loss.js';
import { ReuseCoverageError } from '../src/reuse-file-coverage.js';

const provenance = { origin: 'executed' as const, tool: 'reuse', version: '4.0.3' };
const declaration = (holderId: string, yearRange = '2020-2024', path = 'src/a.ts', line = 1) => ({
  holderId,
  yearRange,
  source: { path, line, column: 1 },
});
const file = (path: string, declarations: ReturnType<typeof declaration>[]) => ({
  path,
  declarations,
});
const snapshot = (
  files = [file('src/a.ts', [declaration('h1'), declaration('h2', '2022-2024', 'REUSE.toml', 8)])],
  complete = true,
) => ({ schemaVersion: 1 as const, complete, files });
const input = (
  before = snapshot(),
  after = snapshot(),
  origin: 'executed' | 'caller_claimed' | 'model_inferred' = 'executed',
): ReuseCopyrightHolderLossInput => ({ before, after, provenance: { ...provenance, origin } });

describe('evaluateReuseCopyrightHolderLoss', () => {
  it('detects one holder disappearing while another remains and keeps source locations', () => {
    const result = evaluateReuseCopyrightHolderLoss(
      input(
        snapshot(),
        snapshot([file('src/a.ts', [declaration('h2', '2022-2024', 'REUSE.toml', 8)])]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'holder_lost_partial',
        path: 'src/a.ts',
        holderId: 'h1',
        beforeSources: [{ path: 'src/a.ts', line: 1, column: 1 }],
      },
    ]);
    expect(result.summary.partialHolderLosses).toBe(1);
  });

  it('treats repeated declarations as one holder and compares holders within each exact file', () => {
    const before = snapshot([
      file('src/a.ts', [
        declaration('shared', '2020', 'REUSE.toml', 2),
        declaration('shared', '2021', 'REUSE.toml', 3),
        declaration('stay'),
      ]),
      file('src/b.ts', [declaration('shared')]),
    ]);
    const after = snapshot([
      file('src/a.ts', [declaration('stay')]),
      file('src/b.ts', [declaration('shared')]),
    ]);
    const result = evaluateReuseCopyrightHolderLoss(input(before, after));
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'holder_lost_partial',
      path: 'src/a.ts',
      holderId: 'shared',
    });
    expect(result.diagnostics[0]?.beforeSources).toHaveLength(2);
  });

  it('separates a changed year range from partial holder loss and retains changed source metadata', () => {
    const result = evaluateReuseCopyrightHolderLoss(
      input(
        snapshot([file('src/a.ts', [declaration('h1', '2020-2024')])]),
        snapshot([file('src/a.ts', [declaration('h1', '2021-2025', 'COPYRIGHTS', 6)])]),
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'year_range_changed',
        path: 'src/a.ts',
        holderId: 'h1',
        beforeSources: [{ path: 'src/a.ts', line: 1, column: 1 }],
        afterSources: [{ path: 'COPYRIGHTS', line: 6, column: 1 }],
        beforeYearRanges: ['2020-2024'],
        afterYearRanges: ['2021-2025'],
      },
    ]);
  });

  it('keeps a file with no remaining notice distinct from partial loss', () => {
    const result = evaluateReuseCopyrightHolderLoss(
      input(snapshot(), snapshot([file('src/a.ts', [])])),
    );
    expect(result.diagnostics).toEqual([{ code: 'notice_removed', path: 'src/a.ts' }]);
    expect(result.summary.partialHolderLosses).toBe(0);
    expect(result.summary.removedNotices).toBe(1);
  });

  it('keeps incomplete comparisons unknown and caller-claimed evidence model-inferred', () => {
    const result = evaluateReuseCopyrightHolderLoss(
      input(snapshot(), snapshot([file('src/a.ts', [declaration('h2')])], false), 'caller_claimed'),
    );
    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.summary.unknownFiles).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects incomplete schema versions, malformed locations, duplicate paths and sparse declarations', () => {
    expect(() =>
      evaluateReuseCopyrightHolderLoss({
        ...input(),
        before: { ...snapshot(), schemaVersion: 2 as 1 },
      }),
    ).toThrowError(ReuseCoverageError);
    const malformed = { ...declaration('h'), source: { path: 'REUSE.toml', line: 0, column: 1 } };
    expect(() =>
      evaluateReuseCopyrightHolderLoss(input(snapshot([file('src/a.ts', [malformed])]))),
    ).toThrowError(ReuseCoverageError);
    expect(() =>
      evaluateReuseCopyrightHolderLoss(
        input(snapshot([file('src/a.ts', []), file('src/a.ts', [])])),
      ),
    ).toThrowError(ReuseCoverageError);
    const sparse = new Array<ReturnType<typeof declaration>>(1);
    expect(() =>
      evaluateReuseCopyrightHolderLoss(input(snapshot([file('src/a.ts', sparse)]))),
    ).toThrowError(ReuseCoverageError);
  });

  it('bounds diagnostics and never returns holder names or raw notice fields', () => {
    const before = snapshot(
      Array.from({ length: 210 }, (_, i) => file(`src/${i}.ts`, [declaration(`opaque-${i}`)])),
    );
    const after = snapshot(Array.from({ length: 210 }, (_, i) => file(`src/${i}.ts`, [])));
    const result = evaluateReuseCopyrightHolderLoss(input(before, after));
    expect(result.totalDiagnostics).toBe(210);
    expect(result.diagnostics).toHaveLength(200);
    expect(result.diagnosticsTruncated).toBe(true);
    const text = JSON.stringify(
      evaluateReuseCopyrightHolderLoss(
        input(
          snapshot([
            file('src/a.ts', [
              {
                ...declaration('opaque-id'),
                holderName: 'Private Holder',
                rawNotice: 'Copyright 2020 Private Holder',
              } as ReturnType<typeof declaration>,
            ]),
          ]),
          snapshot([file('src/a.ts', [])]),
        ),
      ),
    );
    expect(text).not.toContain('Private Holder');
    expect(text).not.toContain('rawNotice');
  });

  it('replays the local corpus with exact witness scoring and unknowns outside the denominator', () => {
    const path = fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/reuse-copyright-holder-loss-v1/corpus.json',
        import.meta.url,
      ),
    );
    const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
      schemaVersion: number;
      corpusId: string;
      checkerVersion: string;
      cases: {
        id: string;
        input: ReuseCopyrightHolderLossInput;
        label: { code: string; path: string; holderId?: string }[];
        unknown: boolean;
      }[];
    };
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.checkerVersion).toBe(REUSE_COPYRIGHT_HOLDER_LOSS_VERSION);
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let unknown = 0;
    for (const item of corpus.cases) {
      const result = evaluateReuseCopyrightHolderLoss(item.input);
      if (item.unknown) {
        unknown++;
        expect(result.complete, item.id).toBe(false);
        continue;
      }
      const key = (x: { code: string; path: string; holderId?: string }) =>
        JSON.stringify([x.code, x.path, x.holderId ?? null]);
      const remaining = item.label.map(key);
      const actual = result.diagnostics.map(key);
      for (const witness of actual) {
        const index = remaining.indexOf(witness);
        if (index < 0) fp++;
        else {
          tp++;
          remaining.splice(index, 1);
        }
      }
      fn += remaining.length;
    }
    expect(unknown).toBeGreaterThan(0);
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn) }).toEqual({
      tp: 2,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
  });
});

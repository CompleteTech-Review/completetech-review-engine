import { describe, expect, it } from 'vitest';
import { planIncrementalReview } from '../src/incremental-plan.js';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function replaceIterator<T>(values: T[], iterator: () => Iterator<T>): T[] {
  Object.defineProperty(values, Symbol.iterator, { value: iterator });
  return values;
}

describe('incremental review plan input consistency', () => {
  it('uses indexed changed paths even when the changes iterator substitutes paths', () => {
    const changes = replaceIterator<{ path: string; previousPath?: string }>(
      [{ path: 'new.ts', previousPath: 'old.ts' }],
      function* () {
        yield { path: 'unrelated.ts' };
      },
    );

    expect(
      planIncrementalReview({
        baseSha,
        headSha,
        changes,
        agents: [
          { id: 'old', paths: ['old.ts'] },
          { id: 'new', paths: ['new.ts'] },
          { id: 'unrelated', paths: ['unrelated.ts'] },
        ],
        findings: [],
      }).agents,
    ).toEqual(['new', 'old']);
  });

  it('verifies every indexed open finding even when the findings iterator omits it', () => {
    const findings = replaceIterator(
      [
        { id: 'open', status: 'open' as const },
        { id: 'closed', status: 'closed' as const },
      ],
      function* () {
        yield { id: 'closed', status: 'closed' as const };
      },
    );

    expect(
      planIncrementalReview({ baseSha, headSha, changes: [], agents: [], findings }).verifications,
    ).toEqual([{ findingId: 'open', headSha }]);
  });

  it('rejects sparse changes and findings arrays', () => {
    const changes = new Array<{ path: string }>(1);
    const findings = new Array<{ id: string; status: 'open' }>(1);

    expect(() =>
      planIncrementalReview({ baseSha, headSha, changes, agents: [], findings: [] }),
    ).toThrow();
    expect(() =>
      planIncrementalReview({ baseSha, headSha, changes: [], agents: [], findings }),
    ).toThrow();
  });

  it('captures the head SHA once for validation and every verification', () => {
    let reads = 0;
    const input = {
      baseSha,
      get headSha() {
        reads += 1;
        return reads === 1 ? headSha : 'c'.repeat(40);
      },
      changes: [],
      agents: [],
      findings: [
        { id: 'first', status: 'open' as const },
        { id: 'second', status: 'open' as const },
      ],
    };

    expect(planIncrementalReview(input).verifications).toEqual([
      { findingId: 'first', headSha },
      { findingId: 'second', headSha },
    ]);
    expect(reads).toBe(1);
  });
});

import { describe, expect, it } from 'vitest';
import type {
  DependencyReviewBinding,
  DependencyReviewChange,
} from '../src/dependency-review-delta.js';
import {
  DEPENDENCY_REVIEW_MAX_CURSOR_LENGTH,
  DEPENDENCY_REVIEW_MAX_PAGES,
  DEPENDENCY_REVIEW_MAX_RECORDS,
  readDependencyReviewPages,
  type DependencyReviewPage,
} from '../src/dependency-review-pages.js';

const binding: DependencyReviewBinding = {
  repository: 'acme/service',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
};

function change(overrides: Partial<DependencyReviewChange> = {}): DependencyReviewChange {
  return {
    ...binding,
    packageName: 'left-pad',
    ecosystem: 'npm',
    manifest: 'packages/app/package-lock.json',
    action: 'added',
    version: '2.0.0',
    source: 'dependency-review',
    ...overrides,
  };
}

function page(
  changes: readonly DependencyReviewChange[],
  nextCursor: string | null,
  complete: boolean,
  pageBinding: DependencyReviewBinding = binding,
): DependencyReviewPage {
  return {
    binding: pageBinding,
    changes,
    nextCursor,
    complete,
  };
}

describe('readDependencyReviewPages', () => {
  it('collects a version replacement spanning pages with explicit terminal coverage', async () => {
    const result = await readDependencyReviewPages({
      binding,
      readPage: async (cursor) =>
        cursor === null
          ? page([change({ action: 'removed', version: '1.0.0' })], 'page-2', false)
          : page([change({ action: 'added', version: '2.0.0' })], null, true),
    });

    expect(result.complete).toBe(true);
    expect(result.binding).toEqual(binding);
    expect(result.changes).toHaveLength(2);
    expect(result.changes).toContainEqual({
      packageName: 'left-pad',
      ecosystem: 'npm',
      manifest: 'packages/app/package-lock.json',
      action: 'removed',
      version: '1.0.0',
      source: 'dependency-review',
    });
    expect(result.changes).toContainEqual({
      packageName: 'left-pad',
      ecosystem: 'npm',
      manifest: 'packages/app/package-lock.json',
      action: 'added',
      version: '2.0.0',
      source: 'dependency-review',
    });
  });

  it('collapses exact overlapping records across pages', async () => {
    const entry = change();
    const result = await readDependencyReviewPages({
      binding,
      readPage: async (cursor) =>
        cursor === null ? page([entry], 'page-2', false) : page([entry], null, true),
    });

    expect(result.complete).toBe(true);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({
      packageName: 'left-pad',
      version: '2.0.0',
    });
  });

  it('rejects conflicting versions for the same identity across pages', async () => {
    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async (cursor) =>
          cursor === null
            ? page([change({ version: '1.0.0' })], 'page-2', false)
            : page([change({ version: '2.0.0' })], null, true),
      }),
    ).rejects.toThrow('invalid dependency review input');
  });

  it('snapshots reused input buffers and trusted binding before advancing', async () => {
    const reusableBinding = { ...binding };
    const buffer: DependencyReviewChange[] = [];
    const reusableRecord = change({
      packageName: 'first-pkg',
      version: '1.0.0',
    }) as { -readonly [K in keyof DependencyReviewChange]: DependencyReviewChange[K] };

    const result = await readDependencyReviewPages({
      binding: reusableBinding,
      readPage: async (cursor) => {
        if (cursor === null) {
          buffer.splice(0, buffer.length, reusableRecord);
          return page(buffer, 'page-2', false, reusableBinding);
        }
        reusableRecord.packageName = 'second-pkg';
        reusableRecord.version = '2.0.0';
        reusableBinding.headSha = 'c'.repeat(40);
        buffer.splice(0, buffer.length, reusableRecord);
        return page(buffer, null, true, binding);
      },
    });

    expect(result.complete).toBe(true);
    expect(result.binding).toEqual(binding);
    expect(result.changes).toHaveLength(2);
    expect(result.changes.map((item) => item.packageName)).toEqual(['first-pkg', 'second-pkg']);
  });

  it('rejects mismatched base, head or repository bindings before advancing', async () => {
    let calls = 0;
    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => {
          calls += 1;
          return page([], 'page-2', false, { ...binding, baseSha: 'c'.repeat(40) });
        },
      }),
    ).rejects.toThrow('invalid dependency review input');
    expect(calls).toBe(1);

    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => page([], null, true, { ...binding, headSha: 'd'.repeat(40) }),
      }),
    ).rejects.toThrow('invalid dependency review input');

    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => page([], null, true, { ...binding, repository: 'other/service' }),
      }),
    ).rejects.toThrow('invalid dependency review input');

    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => page([change({ baseSha: 'c'.repeat(40) })], null, true),
      }),
    ).rejects.toThrow('invalid dependency review input');
  });

  it('rejects malformed requests and invalid trusted bindings without calling the reader', async () => {
    let calls = 0;
    const readPage = async () => {
      calls += 1;
      return page([], null, true);
    };

    await expect(
      readDependencyReviewPages({
        binding: { ...binding, baseSha: 'not-a-sha' },
        readPage,
      }),
    ).rejects.toThrow('invalid dependency review input');
    await expect(
      readDependencyReviewPages({
        binding,
        readPage: null as unknown as () => Promise<DependencyReviewPage>,
      }),
    ).rejects.toThrow('invalid dependency review input');
    expect(calls).toBe(0);
  });

  it('returns incomplete on cursor cycles, missing terminal confirmation and ambiguous completion', async () => {
    let cycleCalls = 0;
    const cycle = await readDependencyReviewPages({
      binding,
      readPage: async () => {
        cycleCalls += 1;
        return page([change({ packageName: `pkg-${cycleCalls}` })], 'repeat', false);
      },
    });
    expect(cycle.complete).toBe(false);
    expect(cycleCalls).toBe(2);
    expect(cycle.changes).toHaveLength(2);

    const missingTerminal = await readDependencyReviewPages({
      binding,
      readPage: async () => page([change()], null, false),
    });
    expect(missingTerminal.complete).toBe(false);
    expect(missingTerminal.changes).toHaveLength(1);

    const ambiguousTerminal = await readDependencyReviewPages({
      binding,
      readPage: async () => page([change()], 'unexpected-cursor', true),
    });
    expect(ambiguousTerminal.complete).toBe(false);
    expect(ambiguousTerminal.changes).toHaveLength(1);
  });

  it('enforces page budget exhaustion while allowing explicit completion on the final page', async () => {
    let exhaustedCalls = 0;
    const exhausted = await readDependencyReviewPages({
      binding,
      readPage: async () => {
        exhaustedCalls += 1;
        return page(
          [change({ packageName: `pkg-${exhaustedCalls}` })],
          `c-${exhaustedCalls}`,
          false,
        );
      },
    });
    expect(exhausted.complete).toBe(false);
    expect(exhaustedCalls).toBe(DEPENDENCY_REVIEW_MAX_PAGES);
    expect(exhausted.changes).toHaveLength(DEPENDENCY_REVIEW_MAX_PAGES);

    let finalCalls = 0;
    const completedOnFinal = await readDependencyReviewPages({
      binding,
      readPage: async () => {
        finalCalls += 1;
        const isLast = finalCalls === DEPENDENCY_REVIEW_MAX_PAGES;
        return page([], isLast ? null : `c-${finalCalls}`, isLast);
      },
    });
    expect(completedOnFinal.complete).toBe(true);
    expect(finalCalls).toBe(DEPENDENCY_REVIEW_MAX_PAGES);
  });

  it('enforces cursor size and empty cursor bounds', async () => {
    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => page([], '', false),
      }),
    ).rejects.toThrow('invalid dependency review input');

    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async () => page([], 'x'.repeat(DEPENDENCY_REVIEW_MAX_CURSOR_LENGTH + 1), false),
      }),
    ).rejects.toThrow('invalid dependency review input');
  });

  it('enforces the raw record limit across pages before deduplication', async () => {
    const duplicate = change();
    const halfPlusOne = Array.from(
      { length: DEPENDENCY_REVIEW_MAX_RECORDS / 2 + 1 },
      () => duplicate,
    );

    await expect(
      readDependencyReviewPages({
        binding,
        readPage: async (cursor) =>
          cursor === null ? page(halfPlusOne, 'page-2', false) : page(halfPlusOne, null, true),
      }),
    ).rejects.toThrow('invalid dependency review input');
  });

  it('preserves partial changes as incomplete when a later reader call fails', async () => {
    const result = await readDependencyReviewPages({
      binding,
      readPage: async (cursor) => {
        if (cursor === null) {
          return page([change({ packageName: 'partial-pkg' })], 'page-2', false);
        }
        throw new Error('reader failed');
      },
    });

    expect(result.complete).toBe(false);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({ packageName: 'partial-pkg' });
  });

  it('distinguishes a complete empty comparison from a failed initial read', async () => {
    const emptyComplete = await readDependencyReviewPages({
      binding,
      readPage: async () => page([], null, true),
    });
    expect(emptyComplete.complete).toBe(true);
    expect(emptyComplete.changes).toEqual([]);

    const failedInitial = await readDependencyReviewPages({
      binding,
      readPage: async () => {
        throw new Error('offline failure');
      },
    });
    expect(failedInitial.complete).toBe(false);
    expect(failedInitial.changes).toEqual([]);
  });
});

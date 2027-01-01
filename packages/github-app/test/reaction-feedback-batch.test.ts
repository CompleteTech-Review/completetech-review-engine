import { describe, expect, it } from 'vitest';
import { FeedbackPayloadError } from '../src/feedback-signals.js';
import {
  DEFAULT_MAX_REACTION_OBSERVATIONS,
  DEFAULT_MAX_REACTION_PAGES,
  ReactionBatchError,
  mapCommentReactionPages,
  type CommentReactionBinding,
  type CommentReactionPage,
} from '../src/reaction-feedback-batch.js';

const f1 = { findingId: 'finding-1', reviewRunId: 'run-1' };
const f2 = { findingId: 'finding-2', reviewRunId: 'run-2' };
const human = { login: 'dev', id: 7, type: 'User' };
const collaborator = { login: 'reviewer', id: 9, type: 'User' };
const outsider = { login: 'drive-by', id: 4242, type: 'User' };
const bot = { login: 'other[bot]', id: 8, type: 'Bot' };
const t1 = '2026-11-03T12:01:00Z';
const t2 = '2026-11-03T12:02:00Z';
const t3 = '2026-11-03T12:03:00Z';

function binding(
  commentId = 101,
  finding = f1,
  eligibleReactorIds: ReadonlySet<number> = new Set([7, 9]),
): CommentReactionBinding {
  return { commentId, finding, eligibleReactorIds };
}

function page(
  commentId: number,
  reactions: unknown,
  nextCursor: string | null,
): CommentReactionPage {
  return { commentId, reactions, nextCursor };
}

describe('mapCommentReactionPages', () => {
  it('maps reactions across multiple complete pages and collapses identical overlap by reaction identity', () => {
    const r1 = { id: 1, content: '+1', user: human, created_at: t1 };
    const r2 = { id: 2, content: 'confused', user: collaborator, created_at: t2 };
    const r3 = { id: 3, content: 'heart', user: human, created_at: t3 };

    const pages: CommentReactionPage[] = [
      page(101, [r1, r2], 'cursor-2'),
      page(101, [r2, r3], null),
    ];

    const result = mapCommentReactionPages(binding(), pages);
    expect(result).toEqual({
      commentId: 101,
      finding: f1,
      pageCount: 2,
      complete: true,
      signals: [
        {
          findingId: 'finding-1',
          reviewRunId: 'run-1',
          kind: 'thumbs_up',
          source: 'github_reaction',
          actorType: 'user',
          actorId: 'github:7',
          occurredAt: t1,
          idempotencyKey: 'github:reaction:1:finding-1',
        },
        {
          findingId: 'finding-1',
          reviewRunId: 'run-1',
          kind: 'thumbs_down',
          source: 'github_reaction',
          actorType: 'user',
          actorId: 'github:9',
          occurredAt: t2,
          idempotencyKey: 'github:reaction:2:finding-1',
        },
        {
          findingId: 'finding-1',
          reviewRunId: 'run-1',
          kind: 'thumbs_up',
          source: 'github_reaction',
          actorType: 'user',
          actorId: 'github:7',
          occurredAt: t3,
          idempotencyKey: 'github:reaction:3:finding-1',
        },
      ],
    });
  });

  it('produces identical signals on replay of the same pages', () => {
    const pages = [
      page(
        101,
        [
          { id: 1, content: '+1', user: human, created_at: t1 },
          { id: 2, content: '-1', user: collaborator, created_at: t2 },
        ],
        'page-2',
      ),
      page(101, [{ id: 2, content: '-1', user: collaborator, created_at: t2 }], null),
    ];

    const first = mapCommentReactionPages(binding(), pages);
    const second = mapCommentReactionPages(binding(), pages);
    expect(second).toEqual(first);
  });

  it('handles a single empty complete page and empty pages mixed with populated pages', () => {
    expect(mapCommentReactionPages(binding(), [page(101, [], null)])).toEqual({
      commentId: 101,
      finding: f1,
      pageCount: 1,
      complete: true,
      signals: [],
    });

    const mixed = mapCommentReactionPages(binding(), [
      page(101, [], 'p2'),
      page(101, [{ id: 1, content: 'rocket', user: human, created_at: t1 }], 'p3'),
      page(101, [], null),
    ]);
    expect(mixed.pageCount).toBe(3);
    expect(mixed.complete).toBe(true);
    expect(mixed.signals.map((s) => s.idempotencyKey)).toEqual(['github:reaction:1:finding-1']);
  });

  it('skips bots, ghost, unattributable, neutral and ineligible reactors via mapCommentReactions', () => {
    const result = mapCommentReactionPages(binding(), [
      page(
        101,
        [
          { id: 1, content: '+1', user: outsider, created_at: t1 },
          { id: 2, content: '-1', user: bot, created_at: t1 },
          { id: 3, content: '+1', user: { ...human, login: 'ghost' }, created_at: t1 },
          { id: 4, content: '+1', user: null, created_at: t1 },
          { id: 5, content: '+1', user: { id: 3, type: 'Mannequin' }, created_at: t1 },
          { id: 6, content: 'eyes', user: human, created_at: t1 },
          { id: 7, content: 'laugh', user: collaborator, created_at: t1 },
          { id: 8, content: 'hooray', user: collaborator, created_at: t2 },
        ],
        null,
      ),
    ]);

    expect(result.signals.map((s) => [s.kind, s.actorId, s.idempotencyKey])).toEqual([
      ['thumbs_up', 'github:9', 'github:reaction:8:finding-1'],
    ]);
  });

  it('keeps separate comment bindings isolated for different findings', () => {
    const pagesA = [page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], null)];
    const pagesB = [
      page(102, [{ id: 1, content: '-1', user: collaborator, created_at: t2 }], null),
    ];

    const resultA = mapCommentReactionPages(binding(101, f1), pagesA);
    const resultB = mapCommentReactionPages(binding(102, f2), pagesB);

    expect(resultA.signals).toEqual([
      {
        findingId: 'finding-1',
        reviewRunId: 'run-1',
        kind: 'thumbs_up',
        source: 'github_reaction',
        actorType: 'user',
        actorId: 'github:7',
        occurredAt: t1,
        idempotencyKey: 'github:reaction:1:finding-1',
      },
    ]);
    expect(resultB.signals).toEqual([
      {
        findingId: 'finding-2',
        reviewRunId: 'run-2',
        kind: 'thumbs_down',
        source: 'github_reaction',
        actorType: 'user',
        actorId: 'github:9',
        occurredAt: t2,
        idempotencyKey: 'github:reaction:1:finding-2',
      },
    ]);
  });

  it('captures binding and eligible actor set before consuming pages', () => {
    const eligible = new Set([7]);
    const mutableFinding = { findingId: 'finding-1', reviewRunId: 'run-1' };
    const mutableBinding: {
      commentId: number;
      finding: { findingId: string; reviewRunId: string };
      eligibleReactorIds: Set<number>;
    } = {
      commentId: 101,
      finding: mutableFinding,
      eligibleReactorIds: eligible,
    };

    function* pages(): Generator<CommentReactionPage> {
      yield page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], 'p2');
      // Mutate caller-owned objects mid-iteration; captured snapshot must hold.
      eligible.delete(7);
      eligible.add(9);
      mutableFinding.findingId = 'mutated-finding';
      mutableFinding.reviewRunId = 'mutated-run';
      mutableBinding.commentId = 999;
      yield page(
        101,
        [
          { id: 2, content: '-1', user: human, created_at: t2 },
          { id: 3, content: '+1', user: collaborator, created_at: t3 },
        ],
        null,
      );
    }

    const result = mapCommentReactionPages(mutableBinding, pages());
    expect(result.commentId).toBe(101);
    expect(result.finding).toEqual({ findingId: 'finding-1', reviewRunId: 'run-1' });
    expect(result.signals.map((s) => [s.findingId, s.reviewRunId, s.actorId, s.kind])).toEqual([
      ['finding-1', 'run-1', 'github:7', 'thumbs_up'],
      ['finding-1', 'run-1', 'github:7', 'thumbs_down'],
    ]);
  });

  it('rejects a foreign comment page without returning partial signals', () => {
    expect(() =>
      mapCommentReactionPages(binding(101, f1), [
        page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], 'p2'),
        page(102, [{ id: 2, content: '+1', user: human, created_at: t2 }], null),
      ]),
    ).toThrow(new ReactionBatchError('scope_mismatch'));
  });

  it.each([
    [
      'different verdict',
      { id: 1, content: '+1', user: human, created_at: t1 },
      { id: 1, content: '-1', user: human, created_at: t1 },
    ],
    [
      'different actor',
      { id: 1, content: '+1', user: human, created_at: t1 },
      { id: 1, content: '+1', user: collaborator, created_at: t1 },
    ],
    [
      'different timestamp',
      { id: 1, content: '+1', user: human, created_at: t1 },
      { id: 1, content: '+1', user: human, created_at: t2 },
    ],
    [
      'different timestamp format',
      { id: 1, content: '+1', user: human, created_at: '2026-11-03T12:01:00Z' },
      { id: 1, content: '+1', user: human, created_at: '2026-11-03T12:01:00.000Z' },
    ],
  ])('rejects conflicting duplicate reaction identity (%s)', (_label, first, second) => {
    expect(() =>
      mapCommentReactionPages(binding(), [page(101, [first], 'p2'), page(101, [second], null)]),
    ).toThrow(new ReactionBatchError('conflicting_duplicate'));
  });

  it('rejects missing completion, empty sequence, repeated continuation and pages after completion', () => {
    expect(() => mapCommentReactionPages(binding(), [])).toThrow(
      new ReactionBatchError('incomplete'),
    );

    expect(() =>
      mapCommentReactionPages(binding(), [
        page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], 'p2'),
      ]),
    ).toThrow(new ReactionBatchError('incomplete'));

    expect(() =>
      mapCommentReactionPages(binding(), [
        page(101, [], 'same-cursor'),
        page(101, [], 'same-cursor'),
      ]),
    ).toThrow(new ReactionBatchError('repeated_continuation'));

    expect(() =>
      mapCommentReactionPages(binding(), [page(101, [], null), page(101, [], null)]),
    ).toThrow(new ReactionBatchError('after_completion'));

    expect(() => mapCommentReactionPages(binding(), [page(101, [], '')])).toThrow(
      new ReactionBatchError('continuation'),
    );

    expect(() => mapCommentReactionPages(binding(), [page(101, [], ' cursor ')])).toThrow(
      new ReactionBatchError('continuation'),
    );

    expect(() =>
      mapCommentReactionPages(binding(), [page(101, [], undefined as unknown as string | null)]),
    ).toThrow(new ReactionBatchError('continuation'));
  });

  it('propagates a later page payload error or iterator error without returning partial signals', () => {
    expect(() =>
      mapCommentReactionPages(binding(), [
        page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], 'p2'),
        page(101, [{ id: 2, content: '+1', user: human }], null),
      ]),
    ).toThrow(FeedbackPayloadError);

    function* failingPages(): Generator<CommentReactionPage> {
      yield page(101, [{ id: 1, content: '+1', user: human, created_at: t1 }], 'p2');
      throw new Error('network reset');
    }
    expect(() => mapCommentReactionPages(binding(), failingPages())).toThrow('network reset');
  });

  it('enforces bounded page and raw reaction observation limits', () => {
    expect(DEFAULT_MAX_REACTION_PAGES).toBeGreaterThan(0);
    expect(DEFAULT_MAX_REACTION_OBSERVATIONS).toBeGreaterThan(0);

    expect(() =>
      mapCommentReactionPages(binding(), [page(101, [], 'p2'), page(101, [], null)], {
        maxPages: 1,
      }),
    ).toThrow(new ReactionBatchError('page_limit'));

    const repeated = { id: 1, content: '+1', user: human, created_at: t1 };
    expect(() =>
      mapCommentReactionPages(
        binding(),
        [page(101, [repeated, repeated], 'p2'), page(101, [repeated], null)],
        { maxReactions: 2 },
      ),
    ).toThrow(new ReactionBatchError('reaction_limit'));

    expect(() => mapCommentReactionPages(binding(), [], { maxPages: 0 })).toThrow(
      new ReactionBatchError('limits'),
    );
    expect(() => mapCommentReactionPages(binding(), [], { maxReactions: -1 })).toThrow(
      new ReactionBatchError('limits'),
    );
  });

  it('validates the caller binding before consuming any page', () => {
    let consumed = false;
    function* trackingPages(): Generator<CommentReactionPage> {
      consumed = true;
      yield page(101, [], null);
    }

    expect(() => mapCommentReactionPages(binding(0, f1), trackingPages())).toThrow(
      new ReactionBatchError('binding'),
    );
    expect(() =>
      mapCommentReactionPages(
        binding(101, { findingId: '', reviewRunId: 'run-1' }),
        trackingPages(),
      ),
    ).toThrow(new ReactionBatchError('binding'));
    expect(() =>
      mapCommentReactionPages(
        binding(101, { findingId: 'finding-1', reviewRunId: 'x'.repeat(201) }),
        trackingPages(),
      ),
    ).toThrow(new ReactionBatchError('binding'));
    expect(() =>
      mapCommentReactionPages(
        binding(101, f1, [7] as unknown as ReadonlySet<number>),
        trackingPages(),
      ),
    ).toThrow(new ReactionBatchError('eligible_reactors'));
    expect(() => mapCommentReactionPages(binding(101, f1, new Set([0])), trackingPages())).toThrow(
      new ReactionBatchError('eligible_reactors'),
    );
    expect(consumed).toBe(false);
  });

  it('rejects non-iterable pages and malformed page entries', () => {
    expect(() =>
      mapCommentReactionPages(binding(), null as unknown as Iterable<CommentReactionPage>),
    ).toThrow(new ReactionBatchError('pages'));

    expect(() =>
      mapCommentReactionPages(binding(), [null as unknown as CommentReactionPage]),
    ).toThrow(new ReactionBatchError('page'));

    expect(() => mapCommentReactionPages(binding(), [page(101, { items: [] }, null)])).toThrow(
      FeedbackPayloadError,
    );
  });
});

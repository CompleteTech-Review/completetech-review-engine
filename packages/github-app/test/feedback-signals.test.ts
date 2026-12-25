import { sanitizePublishedText } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  FeedbackPayloadError,
  extractSuggestion,
  mapAppliedSuggestion,
  mapCommentReactions,
  mapGitHubFeedbackDelivery,
  type PublishedFindingIndex,
} from '../src/feedback-signals.js';

const f1 = { findingId: 'finding-1', reviewRunId: 'run-1' };
const f2 = { findingId: 'finding-2', reviewRunId: 'run-1' };
const index: PublishedFindingIndex = {
  comments: new Map([
    [101, f1],
    [102, f2],
  ]),
  reviews: new Map([[900, [f1, f2]]]),
};
const human = { login: 'dev', id: 7, type: 'User' };
// Caller-vetted reactors (for example PR author and collaborators); 9 is a second collaborator.
const eligible: ReadonlySet<number> = new Set([7, 9]);
const bot = { login: 'other[bot]', id: 8, type: 'Bot' };
const receivedAt = '2026-11-03T12:00:00.000Z';

// Shapes follow the GitHub webhook and REST payloads; values are synthetic.
function thread(action: string, sender = human, rootId = 101) {
  return {
    event: 'pull_request_review_thread',
    deliveryId: 'delivery-1',
    receivedAt,
    payload: {
      action,
      sender,
      thread: {
        node_id: 'PRRT_x',
        comments: [
          { id: 555, in_reply_to_id: rootId, body: 'reply' },
          { id: rootId, body: 'finding' },
        ],
      },
    },
  };
}

describe('GitHub webhook feedback mapping', () => {
  it('maps thread resolution on our comment to a resolve signal linked to the finding', () => {
    expect(mapGitHubFeedbackDelivery(thread('resolved'), index)).toEqual([
      {
        ...f1,
        kind: 'resolve',
        source: 'github_review_thread',
        actorType: 'user',
        actorId: 'github:7',
        occurredAt: receivedAt,
        idempotencyKey: 'github:delivery:delivery-1:finding-1',
      },
    ]);
    expect(mapGitHubFeedbackDelivery(thread('unresolved'), index)[0]?.kind).toBe('reopen');
  });

  it('rejects an unsupported null reply target instead of inferring a thread root', () => {
    const delivery = thread('resolved');
    const root = { id: 101, in_reply_to_id: null, body: 'finding' };
    expect(() =>
      mapGitHubFeedbackDelivery(
        { ...delivery, payload: { ...delivery.payload, thread: { comments: [root] } } },
        index,
      ),
    ).toThrow('thread_root');
  });

  it('rejects ambiguous thread roots regardless of order', () => {
    const delivery = thread('resolved');
    const roots = [{ id: 101 }, { id: 102 }];
    for (const comments of [roots, [...roots].reverse()]) {
      expect(() =>
        mapGitHubFeedbackDelivery(
          { ...delivery, payload: { ...delivery.payload, thread: { comments } } },
          index,
        ),
      ).toThrow('thread_root');
    }
  });

  it('ignores bots, other actions, other events and threads we did not publish', () => {
    expect(mapGitHubFeedbackDelivery(thread('resolved', bot), index)).toEqual([]);
    expect(mapGitHubFeedbackDelivery(thread('created'), index)).toEqual([]);
    expect(mapGitHubFeedbackDelivery(thread('resolved', human, 999), index)).toEqual([]);
    expect(mapGitHubFeedbackDelivery({ ...thread('resolved'), event: 'push' }, index)).toEqual([]);
  });

  it('does not attribute thread feedback to the reserved ghost placeholder', () => {
    expect(
      mapGitHubFeedbackDelivery(thread('resolved', { ...human, login: 'ghost' }), index),
    ).toEqual([]);
  });

  it('does not attribute review dismissal to the reserved ghost placeholder', () => {
    expect(
      mapGitHubFeedbackDelivery(
        {
          event: 'pull_request_review',
          deliveryId: 'ghost-review',
          receivedAt,
          payload: {
            action: 'dismissed',
            sender: { ...human, login: 'ghost' },
            review: { id: 900 },
          },
        },
        index,
      ),
    ).toEqual([]);
  });

  it('maps a dismissed review to an override for each finding it carried', () => {
    const signals = mapGitHubFeedbackDelivery(
      {
        event: 'pull_request_review',
        deliveryId: 'delivery-2',
        receivedAt,
        payload: { action: 'dismissed', sender: human, review: { id: 900, state: 'dismissed' } },
      },
      index,
    );
    expect(signals.map((s) => [s.findingId, s.kind, s.source])).toEqual([
      ['finding-1', 'override', 'github_review'],
      ['finding-2', 'override', 'github_review'],
    ]);
    expect(new Set(signals.map((s) => s.idempotencyKey)).size).toBe(2);
  });

  it.each([{ id: 7, type: 'Organization' }, { id: 7, type: 'Mannequin' }, null])(
    'emits no signal for an unattributable webhook sender (%j), like reactions',
    (user) => {
      const delivery = thread('resolved');
      expect(
        mapGitHubFeedbackDelivery(
          { ...delivery, payload: { ...delivery.payload, sender: user } },
          index,
        ),
      ).toEqual([]);
    },
  );

  it('ignores reactions from users outside the caller-vetted reactor set', () => {
    const outsider = { login: 'drive-by', id: 4242, type: 'User' };
    const signals = mapCommentReactions(
      101,
      [
        { id: 1, content: '+1', user: human, created_at: '2026-11-03T12:00:00Z' },
        { id: 2, content: 'confused', user: outsider, created_at: '2026-11-03T12:05:00Z' },
      ],
      index,
      eligible,
    );
    expect(signals.map((s) => [s.kind, s.actorId])).toEqual([['thumbs_up', 'github:7']]);
    expect(
      mapCommentReactions(
        101,
        [{ id: 3, content: '-1', user: human, created_at: receivedAt }],
        index,
        new Set(),
      ),
    ).toEqual([]);
    expect(() =>
      mapCommentReactions(101, [], index, [7] as unknown as ReadonlySet<number>),
    ).toThrow('eligible_reactors');
  });

  it('reports an invalid signal timestamp as a FeedbackPayloadError, not a ZodError', () => {
    expect(() =>
      mapCommentReactions(
        101,
        [{ id: 1, content: '+1', user: human, created_at: '2026-11-03T12:01:00' }],
        index,
        eligible,
      ),
    ).toThrow(FeedbackPayloadError);
    const delivery = thread('resolved');
    expect(() =>
      mapGitHubFeedbackDelivery({ ...delivery, receivedAt: 'not-a-time' }, index),
    ).toThrow(FeedbackPayloadError);
  });

  it.each([{ id: 7 }, { id: 7, type: false }])(
    'requires a structurally valid webhook sender (%j)',
    (user) => {
      const delivery = thread('resolved');
      expect(() =>
        mapGitHubFeedbackDelivery(
          { ...delivery, payload: { ...delivery.payload, sender: user } },
          index,
        ),
      ).toThrow('sender');
    },
  );

  it.each([{ id: 7 }, { id: 7, type: false }, { id: 'x', type: 'User' }, 'dev'])(
    'rejects a structurally malformed reaction user (%j)',
    (user) => {
      expect(() =>
        mapCommentReactions(
          101,
          [{ id: 1, content: '+1', user, created_at: receivedAt }],
          index,
          eligible,
        ),
      ).toThrow('reaction_user');
    },
  );

  it('fails closed on malformed payloads', () => {
    const bad =
      (payload: unknown, event = 'pull_request_review_thread') =>
      () =>
        mapGitHubFeedbackDelivery({ event, deliveryId: 'd', receivedAt, payload }, index);
    expect(bad(null)).toThrow(FeedbackPayloadError);
    expect(bad({ action: 'resolved', sender: human, thread: { comments: [] } })).toThrow(
      'thread_comments',
    );
    expect(
      bad({
        action: 'resolved',
        sender: human,
        thread: { comments: [{ id: 1, in_reply_to_id: 2 }] },
      }),
    ).toThrow('thread_root');
    expect(bad({ action: 'resolved', sender: { ...human, id: 'x' }, thread: {} })).toThrow(
      'sender',
    );
    expect(
      bad({ action: 'dismissed', sender: human, review: { id: -1 } }, 'pull_request_review'),
    ).toThrow('review_id');
    expect(() =>
      mapGitHubFeedbackDelivery({ ...thread('resolved'), receivedAt: 'yesterday' }, index),
    ).toThrow();
    expect(() =>
      mapGitHubFeedbackDelivery({ ...thread('resolved'), deliveryId: '' }, index),
    ).toThrow('delivery_id');
  });
});

describe('reaction feedback mapping', () => {
  const reactions = [
    { id: 1, content: '+1', user: human, created_at: '2026-11-03T12:01:00Z' },
    { id: 2, content: 'confused', user: { ...human, id: 9 }, created_at: '2026-11-03T12:02:00Z' },
    { id: 3, content: 'eyes', user: human, created_at: '2026-11-03T12:03:00Z' },
    { id: 4, content: '-1', user: bot, created_at: '2026-11-03T12:04:00Z' },
  ];

  it('maps verdict reactions from humans and skips neutral and bot reactions', () => {
    expect(
      mapCommentReactions(101, reactions, index, eligible).map((s) => [
        s.kind,
        s.actorId,
        s.idempotencyKey,
      ]),
    ).toEqual([
      ['thumbs_up', 'github:7', 'github:reaction:1:finding-1'],
      ['thumbs_down', 'github:9', 'github:reaction:2:finding-1'],
    ]);
    expect(mapCommentReactions(404, reactions, index, eligible)).toEqual([]);
  });

  it('returns only the current reaction observation without retracting previous signals', () => {
    const previous = mapCommentReactions(101, reactions, index, eligible);
    const current = mapCommentReactions(101, [], index, eligible);
    expect(current).toEqual([]);
    expect(previous.map((signal) => signal.idempotencyKey)).toEqual([
      'github:reaction:1:finding-1',
      'github:reaction:2:finding-1',
    ]);
  });

  it('does not attribute a reaction to the reserved ghost placeholder', () => {
    expect(
      mapCommentReactions(
        101,
        [{ id: 1, content: '+1', user: { ...human, login: 'ghost' }, created_at: receivedAt }],
        index,
        eligible,
      ),
    ).toEqual([]);
  });

  it.each([null, { login: 'm', id: 3, type: 'Mannequin' }, { id: 4, type: 'Organization' }])(
    'skips an unattributable reaction user without discarding the listing (%j)',
    (user) => {
      const listing = [{ id: 6, content: '-1', user, created_at: receivedAt }, ...reactions];
      expect(mapCommentReactions(101, listing, index, eligible)).toEqual(
        mapCommentReactions(101, reactions, index, eligible),
      );
    },
  );

  it.each(['unknown', 'constructor'])('skips unsupported reactions (%s)', (content) => {
    const unsupported = { id: 5, content, user: human, created_at: receivedAt };
    expect(mapCommentReactions(101, [unsupported], index, eligible)).toEqual([]);
  });

  it('rejects malformed reaction listings', () => {
    expect(() => mapCommentReactions(101, { items: [] }, index, eligible)).toThrow('reactions');
    expect(() =>
      mapCommentReactions(101, [{ id: 1, content: '+1', user: human }], index, eligible),
    ).toThrow('reaction_created_at');
    expect(() => mapCommentReactions(0, [], index, eligible)).toThrow('comment_id');
    expect(() => mapCommentReactions(101, [null], index, eligible)).toThrow('reaction');
    expect(() =>
      mapCommentReactions(
        101,
        [{ id: 0, content: '+1', user: human, created_at: receivedAt }],
        index,
        eligible,
      ),
    ).toThrow('reaction_id');
  });
});

describe('applied suggestion detection', () => {
  const body = 'Use a constant.\n\n```suggestion\nconst limit = MAX;\nreturn limit;\n```\n';
  const observation = {
    commentId: 102,
    observedAt: '2026-11-03T12:05:00Z',
    commentBody: body,
    startLine: 2,
    original: 'return 10;',
    change: { startLine: 2, removed: 'return 10;', added: 'const limit = MAX;\nreturn limit;' },
    fileAtCommit: 'function f() {\nconst limit = MAX;\nreturn limit;\n}\n',
    commit: {
      sha: 'a'.repeat(40),
      authorId: 7,
      authorIsBot: false,
      committedAt: '2099-11-03T12:05:00Z',
    },
  };

  it('extracts exactly one suggestion block', () => {
    expect(extractSuggestion(body)).toBe('const limit = MAX;\nreturn limit;');
    expect(extractSuggestion('no suggestion')).toBeUndefined();
    expect(extractSuggestion(`${body}\n${body}`)).toBeUndefined();
  });

  it.each([
    ['four-backtick example', '````markdown', '````'],
    ['tilde example', '~~~markdown', '~~~'],
    ['longer outer closing fence', '````markdown', '`````'],
    ['unclosed outer fence', '````markdown', ''],
    ['outer closing fence too short', '`````markdown', '````'],
  ])('does not count a literal suggestion in a %s', (_name, opening, closing) => {
    const example = `Example syntax:\n\n${opening}\n${body}\n${closing}\n`;
    expect(extractSuggestion(example)).toBeUndefined();
    expect(mapAppliedSuggestion({ ...observation, commentBody: example }, index)).toEqual([]);
  });

  it('ignores a fenced example before extracting the one actionable suggestion', () => {
    const commentBody = `\`\`\`\`markdown\n${body}\n\`\`\`\`\n\n${body}`;
    expect(extractSuggestion(commentBody)).toBe('const limit = MAX;\nreturn limit;');
    expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual(
      mapAppliedSuggestion(observation, index),
    );
  });

  it('accepts a longer matching closing fence and normalizes CRLF', () => {
    const commentBody = body.replace(/```\n$/, '````\n').replace(/\n/g, '\r\n');
    expect(extractSuggestion(commentBody)).toBe('const limit = MAX;\nreturn limit;');
    expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual(
      mapAppliedSuggestion(observation, index),
    );
  });

  it.each(['    ', '\t', '      \t '])(
    'treats a whitespace-only line (%j) as a blank line, not indented code',
    (blank) => {
      const commentBody = body.replace('Use a constant.\n\n', `Use a constant.\n${blank}\n`);
      expect(extractSuggestion(commentBody)).toBe('const limit = MAX;\nreturn limit;');
      expect(extractSuggestion(`${body}${blank}\n`)).toBe('const limit = MAX;\nreturn limit;');
      expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual(
        mapAppliedSuggestion(observation, index),
      );
    },
  );

  it('keeps whitespace-only lines inside the suggestion as replacement content', () => {
    expect(extractSuggestion('```suggestion\nfirst\n    \nlast\n```\n')).toBe('first\n    \nlast');
  });

  it('keeps a shorter fence as literal replacement content', () => {
    expect(extractSuggestion('```suggestion\nfirst\n``\nlast\n```\n')).toBe('first\n``\nlast');
  });

  it.each([
    ['unclosed actionable fence', '```suggestion\nconst limit = MAX;\nreturn limit;\n'],
    ['unclosed following fence', `${body}\n~~~markdown\n`],
    ['raw HTML container', `<pre>\n${body}\n</pre>\n`],
    ['blockquote container', `> example\n${body}`],
    ['list container', `- example\n${body}`],
    ['indented code context', `    example\n${body}`],
    ['inline backtick context', `A \`literal example\n${body}\n\`\n`],
    ['unsupported indented suggestion', body.replace('```suggestion', ' ```suggestion')],
    ['unsupported longer suggestion', body.replace(/```/g, '````')],
    ['unsupported tilde suggestion', body.replace(/```/g, '~~~')],
    ['unsupported spaced info string', body.replace('```suggestion', '``` suggestion')],
    ['unsupported range modifier', body.replace('```suggestion', '```suggestion:-1+1')],
    ['bare carriage return', `example\r${body}`],
  ])('fails closed for unsupported Markdown: %s', (_name, commentBody) => {
    expect(extractSuggestion(commentBody)).toBeUndefined();
    expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual([]);
  });

  it('does not inspect comments above the bounded extraction size', () => {
    const commentBody = `${'x'.repeat(65_536)}\n${body}`;
    expect(extractSuggestion(commentBody)).toBeUndefined();
    expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual([]);
  });

  it('emits suggestion_applied when the commit makes the range equal the suggestion', () => {
    expect(mapAppliedSuggestion(observation, index)).toEqual([
      {
        ...f2,
        kind: 'suggestion_applied',
        source: 'github_suggestion',
        actorType: 'user',
        actorId: 'github:7',
        occurredAt: '2026-11-03T12:05:00Z',
        idempotencyKey: `github:suggestion:102:${'a'.repeat(40)}:finding-2`,
      },
    ]);
  });

  it('ignores future, backdated and absent Git timestamps on replay', () => {
    const expected = mapAppliedSuggestion(observation, index);
    const { sha, authorId, authorIsBot } = observation.commit;
    const commit = { sha, authorId, authorIsBot };
    for (const metadata of [commit, { ...commit, committedAt: '1999-01-01T00:00:00Z' }]) {
      expect(mapAppliedSuggestion({ ...observation, commit: metadata }, index)).toEqual(expected);
    }
  });

  it.each([undefined, null, 'invalid', '2026-11-03T12:05:00'])(
    'rejects a missing or malformed first observation (%s) even with commit metadata',
    (observedAt) => {
      const invalid = { ...observation, observedAt } as unknown as typeof observation;
      expect(() => mapAppliedSuggestion(invalid, index)).toThrow(
        new FeedbackPayloadError('signal'),
      );
    },
  );

  it('emits nothing when the range differs, the author is a bot or the comment is not ours', () => {
    expect(mapAppliedSuggestion({ ...observation, startLine: 1 }, index)).toEqual([]);
    expect(
      mapAppliedSuggestion(
        { ...observation, fileAtCommit: 'function f() {\nconst limit = MAX;\n' },
        index,
      ),
    ).toEqual([]);
    expect(
      mapAppliedSuggestion(
        { ...observation, commit: { ...observation.commit, authorIsBot: true } },
        index,
      ),
    ).toEqual([]);
    expect(mapAppliedSuggestion({ ...observation, commentId: 404 }, index)).toEqual([]);
    expect(
      mapAppliedSuggestion(
        { ...observation, original: 'const limit = MAX;\nreturn limit;' },
        index,
      ),
    ).toEqual([]);
  });

  it('requires the anchored replacement in the candidate commit diff', () => {
    const laterCommit = {
      ...observation,
      fileAtCommit: `${observation.fileAtCommit}const unrelated = true;\n`,
      commit: { ...observation.commit, sha: 'b'.repeat(40) },
    };
    const { change, ...withoutChange } = laterCommit;
    expect(mapAppliedSuggestion(withoutChange, index)).toEqual([]);
    expect(
      mapAppliedSuggestion(
        { ...laterCommit, change: { startLine: 5, removed: '', added: 'const unrelated = true;' } },
        index,
      ),
    ).toEqual([]);
    expect(
      mapAppliedSuggestion({ ...observation, change: { ...change, removed: 'return 20;' } }, index),
    ).toEqual([]);
    expect(
      mapAppliedSuggestion({ ...observation, change: { ...change, added: '' } }, index),
    ).toEqual([]);
  });

  it.each([undefined, null, 0, 'false'])(
    'requires explicit non-bot commit authorship (%s)',
    (authorIsBot) => {
      const commit = { ...observation.commit, authorIsBot };
      expect(
        mapAppliedSuggestion(
          { ...observation, commit: commit as unknown as typeof observation.commit },
          index,
        ),
      ).toEqual([]);
    },
  );

  it('does not report an empty (deletion) suggestion as applied', () => {
    const deletion = {
      ...observation,
      commentBody: 'Remove this line.\n\n```suggestion\n```\n',
      startLine: 2,
      fileAtCommit: 'function f() {\n\nreturn limit;\n}\n',
    };
    expect(extractSuggestion(deletion.commentBody)).toBe('');
    expect(mapAppliedSuggestion(deletion, index)).toEqual([]);
  });

  it('emits nothing for a commit author without a GitHub account', () => {
    const commit = { ...observation.commit, authorId: null };
    expect(mapAppliedSuggestion({ ...observation, commit }, index)).toEqual([]);
  });

  it('rejects malformed observations', () => {
    expect(() =>
      mapAppliedSuggestion(
        { ...observation, commit: { ...observation.commit, sha: 'HEAD' } },
        index,
      ),
    ).toThrow('commit_sha');
    expect(() => mapAppliedSuggestion({ ...observation, startLine: 0 }, index)).toThrow(
      'start_line',
    );
    for (const authorId of [0, -1, 1.5, '7']) {
      expect(() =>
        mapAppliedSuggestion(
          {
            ...observation,
            commit: { ...observation.commit, authorId: authorId as unknown as number },
          },
          index,
        ),
      ).toThrow('commit_author');
    }
  });

  it('ignores suggestion fences smuggled through sanitized titles and finding prose', () => {
    const findingBody = `Use a constant.\n\n\`\`\`suggestion\nconst limit = MAX;\n\`\`\`\n`;
    const title = '```suggestion';
    const commentBody = `**HIGH · verified**\n\n${sanitizePublishedText(title, { maxLength: 500 })}\n\n${sanitizePublishedText(findingBody)}`;
    expect(commentBody).not.toMatch(/(^|[^\\])```/);
    expect(extractSuggestion(commentBody)).toBeUndefined();
    expect(mapAppliedSuggestion({ ...observation, commentBody }, index)).toEqual([]);
  });
});

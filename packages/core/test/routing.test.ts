import { describe, expect, it } from 'vitest';
import {
  MandatoryWhenSchema,
  RoutingContextSchema,
  buildRoutingDecision,
  evaluateMandatoryWhen,
  matchesRepositoryPath,
} from '../src/index.js';

describe('mandatory_when path matching', () => {
  it.each([
    ['src/index.ts', 'src/index.ts', true],
    ['src/index.ts', 'src/other.ts', false],
    ['src/**', 'src/index.ts', true],
    ['src/**', 'src/a/b.ts', true],
    ['src/**', 'docs/index.ts', false],
    ['src/**/*.test.ts', 'src/a.test.ts', true],
    ['src/**/*.test.ts', 'src/x/y.test.ts', true],
    ['src/**/*.test.ts', 'src/a.ts', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/x/a.ts', false],
    ['**/*.md', 'README.md', true],
    ['**/*.md', 'docs/a.md', true],
    ['**/*.md', 'docs/a.txt', false],
    ['file?.ts', 'file1.ts', true],
    ['file?.ts', 'file.ts', false],
    ['file?.ts', 'file12.ts', false],
    ['./src\\index.ts', 'src/index.ts', true],
  ])('%s against %s -> %s', (pattern, path, expected) => {
    expect(matchesRepositoryPath(pattern, path)).toBe(expected);
  });

  it('rejects embedded ** instead of treating it as two single-segment wildcards', () => {
    expect(() => matchesRepositoryPath('src/**foo', 'src/a/foo')).toThrow(
      '** must be a whole path segment',
    );
  });

  it('anchors matching to the whole path', () => {
    expect(matchesRepositoryPath('src', 'src/index.ts')).toBe(false);
    expect(matchesRepositoryPath('src/*', 'src/index.ts')).toBe(true);
  });

  it('matches non-BMP characters as one code point', () => {
    const emoji = '\u{1F600}';
    const emojiPath = `src/${emoji}.ts`;
    expect(matchesRepositoryPath(emojiPath, emojiPath)).toBe(true);
    expect(matchesRepositoryPath('src/?.ts', emojiPath)).toBe(true);
    expect(matchesRepositoryPath('src/*.ts', emojiPath)).toBe(true);
    expect(matchesRepositoryPath('src/?.ts', `src/${emoji.repeat(2)}.ts`)).toBe(false);
  });
});

describe('mandatory_when evaluation', () => {
  const context = {
    changedPaths: ['src/auth/session.ts', 'docs/readme.md'],
    labels: ['security'],
    risk: 'high' as const,
  };

  it('treats an empty condition as unconditional', () => {
    expect(evaluateMandatoryWhen({}, context)).toEqual({
      mandatory: true,
      reasons: ['unconditional'],
    });
  });

  it('requires every configured dimension to match', () => {
    expect(
      evaluateMandatoryWhen(
        { paths: ['src/auth/**'], labels: ['security'], minimumRisk: 'high' },
        context,
      ),
    ).toEqual({
      mandatory: true,
      reasons: ['label:security', 'path:src/auth/**', 'risk:high>=high'],
    });

    expect(
      evaluateMandatoryWhen(
        { paths: ['src/auth/**'], labels: ['docs'], minimumRisk: 'high' },
        context,
      ),
    ).toEqual({ mandatory: false, reasons: ['no label matched'] });
  });

  it('fails a path-only condition when no changed path matches', () => {
    expect(evaluateMandatoryWhen({ paths: ['src/payments/**'] }, context)).toEqual({
      mandatory: false,
      reasons: ['no changed path matched'],
    });
  });

  it('fails a risk-only condition below the minimum', () => {
    expect(evaluateMandatoryWhen({ minimumRisk: 'critical' }, context)).toEqual({
      mandatory: false,
      reasons: ['risk high is below critical'],
    });
  });

  it('records sorted, deduplicated match reasons', () => {
    expect(
      evaluateMandatoryWhen(
        {
          paths: ['src/auth/**', 'src/auth/**', 'src/**'],
          labels: ['security', 'security'],
        },
        context,
      ),
    ).toEqual({
      mandatory: true,
      reasons: ['label:security', 'path:src/**', 'path:src/auth/**'],
    });
  });
});

describe('routing decision', () => {
  it('records normalized context, conditions and deterministic verdicts', () => {
    const decision = buildRoutingDecision(
      {
        'security-reviewer': { paths: ['src/auth/**'], minimumRisk: 'high' },
        'docs-reviewer': { paths: ['docs/**'] },
        'test-runner': { labels: ['security'] },
      },
      {
        changedPaths: ['./src/auth/session.ts', 'src/auth/session.ts', 'docs/readme.md'],
        labels: ['security', 'security'],
        risk: 'high',
      },
    );

    expect(decision.context).toEqual({
      changedPaths: ['docs/readme.md', 'src/auth/session.ts'],
      labels: ['security'],
      risk: 'high',
    });
    expect(decision.mandatoryAgents).toEqual(['docs-reviewer', 'security-reviewer', 'test-runner']);
    expect(decision.optionalAgents).toEqual([]);
    expect(decision.evaluations.map((evaluation) => evaluation.agentKey)).toEqual([
      'docs-reviewer',
      'security-reviewer',
      'test-runner',
    ]);
    expect(decision.evaluations[0]?.condition).toEqual({ paths: ['docs/**'], labels: [] });
  });

  it('is independent of object insertion order and input array order', () => {
    const first = buildRoutingDecision(
      {
        beta: { paths: ['src/**'] },
        alpha: { labels: ['security'] },
      },
      { changedPaths: ['src/a.ts'], labels: ['security'], risk: 'low' },
    );
    const second = buildRoutingDecision(
      {
        alpha: { labels: ['security'] },
        beta: { paths: ['src/**'] },
      },
      { changedPaths: ['src/a.ts'], labels: ['security'], risk: 'low' },
    );
    expect(second).toEqual(first);
  });

  it('keeps non-matching agents optional and records why', () => {
    const decision = buildRoutingDecision(
      {
        'security-reviewer': { paths: ['src/auth/**'] },
        'docs-reviewer': { paths: ['docs/**'] },
      },
      { changedPaths: ['src/index.ts'], labels: [], risk: 'low' },
    );
    expect(decision.mandatoryAgents).toEqual([]);
    expect(decision.optionalAgents).toEqual(['docs-reviewer', 'security-reviewer']);
    expect(decision.evaluations[1]?.reasons).toEqual(['no changed path matched']);
  });

  it('validates conditions and context instead of silently defaulting a typo', () => {
    expect(() =>
      buildRoutingDecision(
        { 'security-reviewer': { path: ['src/**'] } as never },
        { changedPaths: [], labels: [], risk: 'low' },
      ),
    ).toThrow();
    expect(() =>
      RoutingContextSchema.parse({ changedPaths: [], labels: [], risk: 'unknown' }),
    ).toThrow();
    expect(() => MandatoryWhenSchema.parse({ paths: ['src/**'], label: 'security' })).toThrow();
  });
});

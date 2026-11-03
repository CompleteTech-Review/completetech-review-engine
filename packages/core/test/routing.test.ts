import { describe, expect, it } from 'vitest';
import {
  MandatoryWhenSchema,
  RoutingContextSchema,
  applyDocsOnlySecuritySkip,
  buildRoutingDecision,
  evaluateMandatoryWhen,
  isDocsOnlyChange,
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

describe('docs-only security review', () => {
  const docsContext = {
    changedPaths: ['docs/guide.md', 'README.md'],
    labels: [],
    risk: 'low' as const,
  };
  const mixedContext = {
    changedPaths: ['docs/guide.md', 'src/index.ts'],
    labels: [],
    risk: 'low' as const,
  };

  it('classifies only all-documentation changes as docs-only', () => {
    expect(isDocsOnlyChange(['docs/guide.md', 'README.md', 'LICENSE'])).toBe(true);
    expect(isDocsOnlyChange(['docs/guide.md', 'src/index.ts'])).toBe(false);
    expect(isDocsOnlyChange([])).toBe(false);
    expect(isDocsOnlyChange(['.github/workflows/ci.yml'])).toBe(false);
    expect(isDocsOnlyChange(['docs/example.ts'])).toBe(false);
    expect(isDocsOnlyChange(['README.sh'])).toBe(false);
    expect(isDocsOnlyChange(['SECURITY.ts'])).toBe(false);
    expect(isDocsOnlyChange(['LICENSE.js'])).toBe(false);
    expect(isDocsOnlyChange(['CHANGELOG'])).toBe(true);
  });

  it('skips the security review for docs-only changes and records why', () => {
    const decision = buildRoutingDecision(
      {
        'security-reviewer': { paths: ['**'] },
        'docs-reviewer': { paths: ['docs/**'] },
      },
      docsContext,
    );

    expect(decision.mandatoryAgents).toEqual(['docs-reviewer']);
    expect(decision.optionalAgents).toEqual(['security-reviewer']);
    expect(
      decision.evaluations.find((evaluation) => evaluation.agentKey === 'security-reviewer'),
    ).toMatchObject({
      mandatory: false,
      reasons: ['docs-only change'],
    });
  });

  it('keeps the security review when policy mandates it', () => {
    const decision = buildRoutingDecision(
      {
        'security-reviewer': { paths: ['**'] },
        'docs-reviewer': { paths: ['docs/**'] },
      },
      docsContext,
      { mandatoryAgents: ['security-reviewer'] },
    );

    expect(decision.mandatoryAgents).toEqual(['docs-reviewer', 'security-reviewer']);
    expect(decision.optionalAgents).toEqual([]);
  });

  it('keeps the security review for mixed or code changes', () => {
    const mixed = buildRoutingDecision({ 'security-reviewer': { paths: ['**'] } }, mixedContext);
    expect(mixed.mandatoryAgents).toEqual(['security-reviewer']);
    expect(mixed.optionalAgents).toEqual([]);

    const code = buildRoutingDecision(
      { 'security-reviewer': { paths: ['**'] } },
      { changedPaths: ['src/index.ts'], labels: [], risk: 'high' },
    );
    expect(code.mandatoryAgents).toEqual(['security-reviewer']);
  });

  it('skips only the security reviewer, not other mandatory docs agents', () => {
    const decision = buildRoutingDecision(
      {
        'security-reviewer': { paths: ['**'] },
        'docs-reviewer': { paths: ['docs/**'] },
        'compliance-reviewer': { paths: ['docs/**'] },
      },
      docsContext,
    );

    expect(decision.mandatoryAgents).toEqual(['compliance-reviewer', 'docs-reviewer']);
    expect(decision.optionalAgents).toEqual(['security-reviewer']);
  });

  it('supports a custom security reviewer key', () => {
    const decision = buildRoutingDecision({ 'trust-reviewer': { paths: ['**'] } }, docsContext, {
      securityReviewerAgent: 'trust-reviewer',
    });
    expect(decision.optionalAgents).toEqual(['trust-reviewer']);
  });

  it('leaves decisions without a mandatory security evaluation untouched', () => {
    const noSecurity = buildRoutingDecision(
      { 'docs-reviewer': { paths: ['docs/**'] } },
      docsContext,
    );
    expect(noSecurity.mandatoryAgents).toEqual(['docs-reviewer']);

    const alreadyOptional = buildRoutingDecision(
      { 'security-reviewer': { paths: ['src/**'] } },
      docsContext,
    );
    expect(alreadyOptional.optionalAgents).toEqual(['security-reviewer']);
  });

  it('can apply the skip to an existing forced decision', () => {
    const forced = buildRoutingDecision({ 'security-reviewer': { paths: ['**'] } }, docsContext, {
      mandatoryAgents: ['security-reviewer'],
    });
    expect(forced.mandatoryAgents).toEqual(['security-reviewer']);

    const skipped = applyDocsOnlySecuritySkip(forced);
    expect(skipped.mandatoryAgents).toEqual([]);
    expect(skipped.optionalAgents).toEqual(['security-reviewer']);
    expect(skipped.evaluations[0]?.reasons).toEqual(['docs-only change']);
  });
});

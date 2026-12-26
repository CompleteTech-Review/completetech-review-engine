import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import { evaluateAdditiveRouter } from '@ctr/core/additive-router';
import { expect, it } from 'vitest';

it('preserves independently expected floors across seeded additive proposals', () => {
  const paths = ['notes.txt', 'docs/guide.md', 'styles/spacing.css', 'locales/en.po'];
  const policies = ['copy-editor', 'style-guide-reviewer', 'doc-smith'];
  const conditions = {
    'handbook-editor': { paths: ['docs/**'] },
    'locale-editor': { paths: ['locales/**'] },
    'absent-editor': { labels: ['approved'] },
  };
  let state = 0x353d0027;
  const masks = new Set<number>();
  while (masks.size < 48) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    masks.add((state >>> 0) % 128);
  }
  const proposals = [
    { proposal: undefined, additions: [] as string[], depth: 2, justification: null },
    { proposal: { justification: ' ' }, additions: [], depth: 2, justification: null },
    {
      proposal: { additionalAgents: ['unlisted'], justification: 'Review.' },
      additions: [],
      depth: 2,
      justification: 'Review.',
    },
    {
      proposal: {
        additionalAgents: ['layout-editor', 'layout-editor'],
        depth: 4,
        justification: ' Review. ',
      },
      additions: ['layout-editor'],
      depth: 4,
      justification: 'Review.',
    },
    {
      proposal: { additionalAgents: ['copy-editor'], depth: 1, justification: 'Review.' },
      additions: ['copy-editor'],
      depth: 2,
      justification: 'Review.',
    },
  ];
  for (const mask of masks) {
    const selectedPaths = paths.filter((_, i) => (mask & (1 << i)) !== 0);
    const mandatoryAgents = policies.filter((_, i) => (mask & (1 << (i + 4))) !== 0);
    const expected = [
      ...new Set([
        ...(selectedPaths.includes('notes.txt') ? ['clean-code'] : []),
        ...(selectedPaths.includes('docs/guide.md') ? ['doc-smith', 'handbook-editor'] : []),
        ...(selectedPaths.includes('styles/spacing.css') ? ['frontend-forge'] : []),
        ...(selectedPaths.includes('locales/en.po') ? ['locale-guard', 'locale-editor'] : []),
        ...mandatoryAgents,
      ]),
    ].sort();
    for (const scenario of proposals) {
      const result = evaluateAdditiveRouter({
        floor: {
          classification: classifyChangedAreas(selectedPaths),
          context: { risk: 'low', labels: ['draft'] },
          conditions,
          policy: { mandatoryAgents },
        },
        floorDepth: 2,
        eligibleAgentKeys: ['layout-editor', 'copy-editor'],
        proposal: scenario.proposal,
      });
      expect(result.mandatoryAgents).toEqual(expected);
      expect(result.selectedAgents).toEqual(
        [...new Set([...expected, ...scenario.additions])].sort(),
      );
      expect(result.depth).toBe(scenario.depth);
      expect(result.justification).toBe(scenario.justification);
    }
  }
});

it('preserves the evaluated floor through seeded bot and ordinary routing decisions', () => {
  const scope = { repositoryId: '123', pullNumber: 12, headSha: 'a'.repeat(40) };
  const authors = [
    { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
    { host: 'github.com', id: '29139614', login: 'renovate[bot]', type: 'Bot' },
  ];
  const paths = ['src/api/routes.ts', 'docs/guide.md', 'package.json', 'locales/en.po'];
  const policies = ['policy-a', 'policy-b', 'supply-shield'];
  let seed = 0x351353;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let i = 0; i < 256; i++) {
    const changedPaths = paths.filter(() => (next() & 1) !== 0);
    const mandatoryAgents = policies.filter(() => (next() & 1) !== 0);
    const mode = i % 4;
    const dependencyBot =
      mode === 0
        ? undefined
        : {
            author: authors[Math.floor(i / 4) % 2]!,
            scope,
            ...(mode < 2
              ? {}
              : {
                  request: {
                    command: '/review full',
                    actorId: '44',
                    permission: mode === 2 ? ('read' as const) : ('write' as const),
                    scope,
                  },
                }),
          };
    const floor = {
      classification: classifyChangedAreas(changedPaths),
      context: { risk: 'low' as const, labels: ['review'] },
      conditions: {
        'condition-reviewer': { labels: ['review'] },
        'path-reviewer': { paths: ['docs/**'] },
      },
      policy: { mandatoryAgents },
      ...(dependencyBot ? { dependencyBot } : {}),
    };
    const floorDepth = next() % 4;
    const proposedDepth = next() % 6;
    const result = evaluateAdditiveRouter({
      floor,
      floorDepth,
      eligibleAgentKeys: ['extra-reviewer'],
      proposal: {
        additionalAgents: ['extra-reviewer', 'unapproved'],
        depth: proposedDepth,
        justification: ' Check this change. ',
      },
    });
    const restricted = mode === 1 || mode === 2;
    const expectedFloor = evaluateRoutingFloor(floor).mandatoryAgents;
    expect(result.mandatoryAgents).toEqual(expectedFloor);
    expect(result.selectedAgents).toEqual(
      [...new Set([...expectedFloor, ...(restricted ? [] : ['extra-reviewer'])])].sort(),
    );
    for (const required of [...mandatoryAgents, 'condition-reviewer']) {
      expect(result.selectedAgents).toContain(required);
    }
    expect(result.depth).toBe(restricted ? floorDepth : Math.max(floorDepth, proposedDepth));
    expect(JSON.parse(JSON.stringify(result)).justification).toBe('Check this change.');
    if (restricted) {
      expect(result.selectedAgents).toContain('release-guard');
      expect(result.selectedAgents).toContain('supply-shield');
    }
  }
});

import { classifyChangedAreas } from '@ctr/core';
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

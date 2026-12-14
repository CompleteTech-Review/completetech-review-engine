import { expect, it } from 'vitest';
import {
  buildRoutingDecision,
  classifyChangedAreas,
  evaluateRoutingFloor,
  type RoutingFloorInput,
} from '../src/index.js';

// Fixed seed keeps this small family reproducible while varying paths and policy.
it('preserves deterministic floor sources across seeded path and policy sets', () => {
  const paths = ['notes.txt', 'docs/guide.md', 'styles/spacing.css', 'locales/en.po'];
  const policyIds = ['copy-editor', 'style-guide-reviewer', 'doc-smith'];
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

  for (const mask of masks) {
    const selectedPaths = paths.filter((_, index) => (mask & (1 << index)) !== 0);
    const mandatoryAgents = policyIds.filter((_, index) => (mask & (1 << (index + 4))) !== 0);
    const input: RoutingFloorInput = {
      classification: classifyChangedAreas(selectedPaths),
      context: { risk: 'low', labels: ['draft'] },
      conditions,
      policy: { mandatoryAgents },
    };
    const floor = evaluateRoutingFloor(input);
    const decision = buildRoutingDecision(
      conditions,
      { ...input.context, changedPaths: selectedPaths },
      { mandatoryAgents },
    );

    for (const agent of [...decision.mandatoryAgents, ...mandatoryAgents]) {
      expect(floor.mandatoryAgents, `mask ${mask} missing ${agent}`).toContain(agent);
    }
    // Table rows are independently pinned for these fictional paths.
    const expected = [
      ...(selectedPaths.includes('notes.txt') ? ['clean-code'] : []),
      ...(selectedPaths.includes('docs/guide.md') ? ['doc-smith', 'handbook-editor'] : []),
      ...(selectedPaths.includes('styles/spacing.css') ? ['frontend-forge'] : []),
      ...(selectedPaths.includes('locales/en.po') ? ['locale-guard', 'locale-editor'] : []),
      ...mandatoryAgents,
    ];
    expect(floor.mandatoryAgents, `mask ${mask}`).toEqual([...new Set(expected)].sort());
    expect(
      evaluateRoutingFloor({
        ...input,
        classification: classifyChangedAreas([...selectedPaths.toReversed(), ...selectedPaths]),
        context: { risk: 'low', labels: ['draft', 'draft'] },
        conditions: Object.fromEntries(Object.entries(conditions).reverse()),
        policy: { mandatoryAgents: [...mandatoryAgents.toReversed(), ...mandatoryAgents] },
      }),
      `permutation for mask ${mask}`,
    ).toEqual(floor);
  }
});

import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import { expect, it } from 'vitest';

it('retains area, policy and matching context requirements across risk and label combinations', () => {
  const risks = ['low', 'medium', 'high', 'critical'] as const;
  const labelSets: string[][] = [[], ['editorial'], ['other'], ['other', 'editorial']];
  for (const [index, risk] of risks.entries()) {
    for (const labels of labelSets) {
      const result = evaluateRoutingFloor({
        classification: classifyChangedAreas(['docs/guide.md']),
        context: { risk, labels: [...labels] },
        conditions: {
          'risk-editor': { minimumRisk: 'high' },
          'label-editor': { labels: ['editorial'] },
          'combined-editor': { labels: ['editorial'], minimumRisk: 'medium' },
          'absent-editor': { labels: ['unrelated'] },
        },
        policy: { mandatoryAgents: ['policy-editor'] },
      });
      const editorial = labels.includes('editorial');
      expect(result.mandatoryAgents, `${risk}: ${labels.join(',')}`).toEqual(
        [
          'doc-smith',
          'policy-editor',
          ...(index >= 2 ? ['risk-editor'] : []),
          ...(editorial ? ['label-editor'] : []),
          ...(editorial && index >= 1 ? ['combined-editor'] : []),
        ].sort(),
      );
    }
  }
});

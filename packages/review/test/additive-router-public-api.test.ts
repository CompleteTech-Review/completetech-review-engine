import { classifyChangedAreas, ROUTING_FLOOR_TABLE_VERSION } from '@ctr/core';
import { evaluateAdditiveRouter, type AdditiveRouterInput } from '@ctr/core/additive-router';
import { expect, it } from 'vitest';

const input: AdditiveRouterInput = {
  floor: {
    classification: classifyChangedAreas(['docs/formatting.md']),
    context: { risk: 'low' },
    conditions: {
      'handbook-editor': { paths: ['docs/**'] },
      'example-editor': { paths: ['examples/**'] },
    },
    policy: { mandatoryAgents: ['style-guide-reviewer'] },
  },
  floorDepth: 2,
  eligibleAgentKeys: ['word-wrap-editor', 'heading-editor', 'doc-smith'],
};

const floorResult = {
  tableVersion: ROUTING_FLOOR_TABLE_VERSION,
  mandatoryAgents: ['doc-smith', 'handbook-editor', 'style-guide-reviewer'],
  selectedAgents: ['doc-smith', 'handbook-editor', 'style-guide-reviewer'],
  depth: 2,
  justification: null,
};

it('unions eligible additions with every floor source and accepts a higher depth', () => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      proposal: {
        additionalAgents: [
          'word-wrap-editor',
          'example-editor',
          'heading-editor',
          'doc-smith',
          'heading-editor',
        ],
        depth: 4,
        justification: '  Check headings and line wrapping.  ',
      },
    }),
  ).toEqual({
    ...floorResult,
    selectedAgents: [
      'doc-smith',
      'handbook-editor',
      'heading-editor',
      'style-guide-reviewer',
      'word-wrap-editor',
    ],
    depth: 4,
    justification: 'Check headings and line wrapping.',
  });
});

it('retains the floor depth for a lower depth and accepts omitted additions', () => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      proposal: { depth: 0, justification: 'Use the existing editors.' },
    }),
  ).toEqual({ ...floorResult, justification: 'Use the existing editors.' });
});

it('accepts eligible additions when depth is omitted', () => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      proposal: { additionalAgents: ['heading-editor'], justification: 'Check headings.' },
    }),
  ).toEqual({
    ...floorResult,
    selectedAgents: ['doc-smith', 'handbook-editor', 'heading-editor', 'style-guide-reviewer'],
    justification: 'Check headings.',
  });
});

it('returns the deterministic floor when the proposal is omitted', () => {
  expect(evaluateAdditiveRouter(input)).toEqual(floorResult);
});

it('returns the floor for a null proposal', () => {
  expect(evaluateAdditiveRouter({ ...input, proposal: null })).toEqual(floorResult);
});

it.each([
  { label: 'missing justification', proposal: { justification: undefined } },
  { label: 'blank justification', proposal: { justification: '   ' } },
  { label: 'empty agent key', proposal: { additionalAgents: ['heading-editor', ''] } },
  { label: 'fractional depth', proposal: { depth: 2.5 } },
  { label: 'unsafe integer depth', proposal: { depth: Number.MAX_SAFE_INTEGER + 1 } },
  { label: 'requested removal', proposal: { removeAgents: ['handbook-editor'] } },
])('returns the whole floor for an invalid proposal ($label)', ({ proposal }) => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      proposal: {
        additionalAgents: ['heading-editor'],
        depth: 4,
        justification: 'Check headings.',
        ...proposal,
      },
    }),
  ).toEqual(floorResult);
});

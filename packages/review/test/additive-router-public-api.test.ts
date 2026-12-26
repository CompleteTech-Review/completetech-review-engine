import { readFileSync } from 'node:fs';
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
  { label: 'negative depth', proposal: { depth: -1 } },
  { label: 'non-array additions', proposal: { additionalAgents: 'heading-editor' } },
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

it.each([-1, 1.5, Number.POSITIVE_INFINITY, Number.NaN])(
  'rejects invalid floor depth %s',
  (floorDepth) => {
    expect(() => evaluateAdditiveRouter({ ...input, floorDepth })).toThrow();
  },
);

const scope = { repositoryId: '123', pullNumber: 12, headSha: 'a'.repeat(40) };
const author = { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' };
const fullRequest = { command: '/review full', actorId: '44', permission: 'write' as const, scope };
const botProposal = {
  additionalAgents: ['heading-editor'],
  depth: 4,
  justification: 'Check headings.',
};
const botFloor = ['handbook-editor', 'release-guard', 'style-guide-reviewer', 'supply-shield'];

it.each([
  { additionalAgents: ['heading-editor'], justification: 'Check headings.' },
  { depth: 4, justification: 'Review more deeply.' },
])('keeps each restricted bot limit independently', (proposal) => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      floor: { ...input.floor, dependencyBot: { author, scope } },
      proposal,
    }),
  ).toEqual({
    tableVersion: ROUTING_FLOOR_TABLE_VERSION,
    mandatoryAgents: botFloor,
    selectedAgents: botFloor,
    depth: 2,
    justification: proposal.justification,
  });
});

it.each([
  { label: 'without a full request', request: undefined },
  {
    label: 'with a request for a different head',
    request: { ...fullRequest, scope: { ...scope, headSha: 'b'.repeat(40) } },
  },
])('keeps the restricted bot floor $label', ({ request }) => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      floor: { ...input.floor, dependencyBot: { author, scope, ...(request ? { request } : {}) } },
      proposal: botProposal,
    }),
  ).toEqual({
    tableVersion: ROUTING_FLOOR_TABLE_VERSION,
    mandatoryAgents: botFloor,
    selectedAgents: botFloor,
    depth: 2,
    justification: 'Check headings.',
  });
});

it.each([
  { label: 'an authorized full request', author, request: fullRequest },
  { label: 'a spoofed bot identity', author: { ...author, id: '12345' }, request: undefined },
])('uses ordinary routing for $label', ({ author: botAuthor, request }) => {
  expect(
    evaluateAdditiveRouter({
      ...input,
      floor: {
        ...input.floor,
        dependencyBot: { author: botAuthor, scope, ...(request ? { request } : {}) },
      },
      proposal: botProposal,
    }),
  ).toEqual({
    ...floorResult,
    selectedAgents: ['doc-smith', 'handbook-editor', 'heading-editor', 'style-guide-reviewer'],
    depth: 4,
    justification: 'Check headings.',
  });
});

// Keep the handbook's runnable proposal and expected decision in sync with the public API.
it.each([
  { lineEnding: 'LF', newline: '\n' },
  { lineEnding: 'CRLF', newline: '\r\n' },
])('matches the documented synthetic example with $lineEnding line endings', ({ newline }) => {
  const doc = readFileSync(
    new URL('../../../docs/architecture/additive-router.md', import.meta.url),
    'utf8',
  ).replace(/\r?\n/g, newline);

  const normalizedDoc = doc.replace(/\r\n/g, '\n');
  const example = (name: string) => {
    const match = normalizedDoc.match(
      new RegExp('```json router-example-' + name + '\\n([\\s\\S]*?)\\n```'),
    );
    expect(match).not.toBeNull();
    return JSON.parse(match![1]!);
  };
  expect(evaluateAdditiveRouter({ ...input, proposal: example('proposal') })).toEqual(
    example('result'),
  );
});

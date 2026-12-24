import { describe, expect, it } from 'vitest';
import {
  AGENT_CATALOG,
  classifyChangedAreas,
  evaluateRoutingFloor,
  type RoutingFloorInput,
} from '../src/index.js';

const scope = { repositoryId: '123', pullNumber: 12, headSha: 'a'.repeat(40) };
const authors = [
  { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
  { host: 'github.com', id: '29139614', login: 'renovate[bot]', type: 'Bot' },
] as const;
const input = {
  classification: classifyChangedAreas(['src/api/routes.ts', 'package.json']),
  context: { risk: 'high' },
  conditions: {},
  policy: { mandatoryAgents: [] },
} satisfies RoutingFloorInput;
const botFloor = ['release-guard', 'supply-shield'];
const ordinaryFloor = evaluateRoutingFloor(input).mandatoryAgents;

describe('dependency bot routing floor', () => {
  it.each(authors)('routes $login to the bot floor', (author) => {
    const agents = evaluateRoutingFloor({
      ...input,
      dependencyBot: { author, scope },
    }).mandatoryAgents;
    expect(agents).toEqual(botFloor);
    const names = new Map(AGENT_CATALOG.map(({ key, name }) => [key, name]));
    expect(agents.map((key) => ({ key, name: names.get(key) }))).toEqual([
      { key: 'release-guard', name: 'ReleaseGuard' },
      { key: 'supply-shield', name: 'SupplyShield' },
    ]);
  });

  it.each(authors)(
    'preserves both matching mandatory conditions and effective policy for $login',
    (author) => {
      expect(
        evaluateRoutingFloor({
          ...input,
          conditions: {
            'special-security': { paths: ['src/**'] },
            ignored: { labels: ['missing'] },
          },
          policy: { mandatoryAgents: ['custom-reviewer', 'special-security'] },
          dependencyBot: { author, scope },
        }).mandatoryAgents,
      ).toEqual(['custom-reviewer', 'release-guard', 'special-security', 'supply-shield']);
    },
  );

  it.each(authors)(
    'honors only an authorized full command for the same repository, PR and head for $login',
    (author) => {
      const base = { author, scope };
      const request = {
        command: '/review full',
        actorId: '44',
        permission: 'write' as const,
        scope,
      };
      for (const permission of ['write', 'maintain', 'admin'] as const) {
        expect(
          evaluateRoutingFloor({
            ...input,
            dependencyBot: { ...base, request: { ...request, permission } },
          }).mandatoryAgents,
        ).toEqual(ordinaryFloor);
      }
      for (const badRequest of [
        { ...request, permission: 'read' as const },
        { ...request, permission: 'triage' as const },
        { ...request, permission: 'none' as const },
        { ...request, command: '/review' },
        { ...request, command: 'please /review full' },
        { ...request, command: '/review full ' },
        { ...request, scope: { ...scope, repositoryId: '124' } },
        { ...request, scope: { ...scope, pullNumber: 13 } },
        { ...request, scope: { ...scope, headSha: 'b'.repeat(40) } },
      ]) {
        expect(
          evaluateRoutingFloor({ ...input, dependencyBot: { ...base, request: badRequest } })
            .mandatoryAgents,
        ).toEqual(botFloor);
      }
    },
  );

  it.each(authors)(
    'preserves mandatory conditions and policy on full requests for $login',
    (author) => {
      expect(
        evaluateRoutingFloor({
          ...input,
          conditions: { 'special-security': { paths: ['src/**'] } },
          policy: { mandatoryAgents: ['custom-reviewer', 'special-security'] },
          dependencyBot: {
            author,
            scope,
            request: { command: '/review full', actorId: '44', permission: 'write', scope },
          },
        }).mandatoryAgents,
      ).toEqual([...new Set([...ordinaryFloor, 'custom-reviewer', 'special-security'])].sort());
    },
  );

  it.each([
    { ...authors[0], id: '1' },
    { ...authors[0], login: 'renovate[bot]' },
    { ...authors[0], type: 'User' },
    { ...authors[0], host: 'github.example.com' },
    { host: 'github.com', id: '42', login: 'some-bot[bot]', type: 'Bot' },
    { host: 'github.com', id: '43', login: 'person', type: 'User' },
  ])('does not restrict a nonmatching identity %#', (author) => {
    expect(
      evaluateRoutingFloor({ ...input, dependencyBot: { author, scope } }).mandatoryAgents,
    ).toEqual(ordinaryFloor);
  });
});

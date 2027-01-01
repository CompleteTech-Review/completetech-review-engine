import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import { compareJourneyEventPathCoverage } from '../src/journey-event-path-coverage.js';
import { compareJourneyRequiredStepBypass } from '../src/journey-required-step-bypass.js';

type Edge = {
  from: string;
  action: string;
  to: string;
  events: string[];
  condition?: 'known' | 'unknown';
};
type Bypass = {
  obligation: 'step' | 'event';
  target: string;
  terminal: string;
  path: readonly string[];
};
type Case = {
  id: string;
  kind: 'seeded' | 'clean' | 'inconclusive';
  existing?: Edge[];
  added: Edge[];
  expected: Bypass[];
  preExistingSteps?: { terminal: string; path: string[] }[];
};
type Corpus = {
  version: number;
  checkout: {
    flowId: string;
    startStateId: string;
    requiredStepId: string;
    event: string;
    terminals: string[];
    edges: Edge[];
  };
  cases: Case[];
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/journey-mandatory-paths-corpus-v1/corpus.json',
  import.meta.url,
);
const { version, checkout, cases } = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const { flowId, startStateId, requiredStepId, event, terminals } = checkout;

function revision(edges: Edge[]) {
  const states = new Set(edges.flatMap(({ from, to }) => [from, to]));
  return {
    step: {
      flows: [
        {
          id: flowId,
          status: 'complete' as const,
          startStateId,
          states: [...states].map((id) => ({ id })),
          edges: edges.map(({ from, to, condition = 'known' }) => ({ from, to, condition })),
        },
      ],
    },
    event: {
      complete: true,
      flows: [
        {
          flowId,
          startStateId,
          successTerminals: terminals,
          // The event API has no edge conditions. An unknown route leaves the flow incomplete.
          complete: !edges.some(({ condition }) => condition === 'unknown'),
          transitions: edges.map(({ from, action, to, events }) => ({
            stateId: from,
            actionId: action,
            nextStateId: to,
            emittedEvents: events,
          })),
        },
      ],
    },
  };
}

function compare(previous: Edge[], head: Edge[]) {
  const before = revision(previous);
  const after = revision(head);
  return {
    step: compareJourneyRequiredStepBypass({
      previous: before.step,
      head: after.step,
      requiredSteps: [{ flowId, stateId: requiredStepId }],
      terminals: terminals.map((stateId) => ({ flowId, stateId })),
    }),
    event: compareJourneyEventPathCoverage({ event, before: before.event, after: after.event }),
  };
}

function replay(item: Case) {
  const previous = [...checkout.edges, ...(item.existing ?? [])];
  const head = [...previous, ...item.added];
  const result = compare(previous, head);
  expect(compare(previous.toReversed(), head.toReversed()), item.id).toEqual(result);

  const status = item.kind === 'inconclusive' ? 'inconclusive' : 'complete';
  for (const report of [result.step, result.event]) {
    expect(report.status, item.id).toBe(status);
    expect(report.evidenceLevel).toBe('model_inferred');
  }
  if (status === 'inconclusive') {
    expect(result.step.diagnostics).toEqual([{ code: 'inconclusive' }]);
    expect(result.step.findings).toEqual([]);
    expect(result.event.diagnostics).toEqual([
      { code: 'inconclusive', reason: 'incomplete-flow', flowId, evidenceLevel: 'model_inferred' },
    ]);
    return [];
  }

  const actual: Bypass[] = [];
  const preExistingSteps = [];
  expect(result.step.diagnostics).toEqual([]);
  for (const finding of result.step.findings) {
    const { stateIds, transitions } = finding.path;
    const terminal = finding.terminalStateId;
    expect(finding).toMatchObject({ flowId, requiredStepId, evidenceLevel: 'model_inferred' });
    expect(stateIds[0]).toBe(startStateId);
    expect(stateIds.at(-1)).toBe(terminal);
    expect(stateIds).not.toContain(requiredStepId);
    expect(transitions).toEqual(stateIds.slice(1).map((to, i) => ({ from: stateIds[i], to })));
    for (const edge of transitions) expect(head).toContainEqual(expect.objectContaining(edge));
    if (finding.classification === 'pre-existing') {
      preExistingSteps.push({ terminal, path: stateIds });
    } else {
      expect(finding.classification).toBe('new-reachability');
      actual.push({ obligation: 'step', target: finding.requiredStepId, terminal, path: stateIds });
    }
  }
  expect(preExistingSteps, item.id).toEqual(item.preExistingSteps ?? []);

  for (const diagnostic of result.event.diagnostics) {
    assert(diagnostic.code === 'event-bypassable', `${item.id} expected an event bypass`);
    expect(diagnostic).toMatchObject({ flowId, event, evidenceLevel: 'model_inferred' });
    let cursor = startStateId;
    const path = [];
    for (const { stateId, actionId, nextStateId } of diagnostic.bypassPath) {
      expect(stateId).toBe(cursor);
      const edge = head.find(
        ({ from, action, to }) => from === stateId && action === actionId && to === nextStateId,
      );
      assert.isDefined(
        edge,
        `${item.id} missing head action ${actionId} from ${stateId} to ${nextStateId}`,
      );
      expect(edge.events).not.toContain(event);
      path.push(actionId);
      cursor = nextStateId;
    }
    expect(cursor).toBe(diagnostic.terminalStateId);
    actual.push({
      obligation: 'event',
      target: diagnostic.event,
      terminal: diagnostic.terminalStateId,
      path,
    });
  }
  return actual;
}

type Label = Omit<Bypass, 'path'> & { caseId: string };
const identity = ({ caseId, obligation, target, terminal }: Label) =>
  JSON.stringify([caseId, obligation, target, terminal]);

function score(actual: Label[], expected: Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('JourneyWise mandatory checkout paths v1', () => {
  it('covers the seeded, clean and unknown cases exactly once', () => {
    expect(version).toBe(1);
    expect(flowId).toBe('checkout');
    expect(terminals).toEqual(['delivery', 'pickup']);
    const ids = (kind: Case['kind']) =>
      cases
        .filter((item) => item.kind === kind)
        .map(({ id }) => id)
        .sort();
    expect(ids('seeded')).toEqual([
      'both-terminals',
      'event-only',
      'existing-and-new',
      'screen-only',
      'shortcut-skips-both',
      'tied-routes',
    ]);
    expect(ids('clean')).toEqual(['existing-bypass', 'protected-branch', 'unchanged']);
    expect(ids('inconclusive')).toEqual(['unknown-condition']);
    expect(cases).toHaveLength(10);
    for (const item of cases)
      expect(item.expected.length > 0, item.id).toBe(item.kind === 'seeded');
  });

  it.each(cases)('checks classifications and exact head witnesses for $id', (item) => {
    expect(replay(item)).toEqual(item.expected);
  });

  it('scores new bypasses one to one per obligation and detects a wrong terminal', () => {
    const actual: Label[] = [];
    const expected: Label[] = [];
    for (const item of cases) {
      if (item.kind === 'inconclusive') continue;
      actual.push(...replay(item).map((label) => ({ caseId: item.id, ...label })));
      expected.push(...item.expected.map((label) => ({ caseId: item.id, ...label })));
    }
    const expectedCounts = {
      step: { delivery: 3, pickup: 3 },
      event: { delivery: 3, pickup: 2 },
    };
    const perfect = (truePositives: number) => ({
      truePositives,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    for (const obligation of ['step', 'event'] as const) {
      const observed = actual.filter((label) => label.obligation === obligation);
      const labels = expected.filter((label) => label.obligation === obligation);
      const counts = expectedCounts[obligation];
      for (const [terminal, hits] of Object.entries(counts)) {
        const atTerminal = (label: Label) => label.terminal === terminal;
        expect(
          score(observed.filter(atTerminal), labels.filter(atTerminal)),
          `${obligation}/${terminal}`,
        ).toEqual(perfect(hits));
      }

      const count = counts.delivery + counts.pickup;
      const measured = score(observed, labels);
      console.info(obligation, measured);
      expect(measured).toEqual(perfect(count));

      const wrong = labels.map((label) =>
        label.caseId === 'shortcut-skips-both' ? { ...label, terminal: 'pickup' } : label,
      );
      expect(score(observed, wrong)).toEqual({
        truePositives: count - 1,
        falsePositives: 1,
        misses: 1,
        precision: (count - 1) / count,
        recall: (count - 1) / count,
      });
      expect(score([...observed, observed[0]!], labels)).toEqual({
        truePositives: count,
        falsePositives: 1,
        misses: 0,
        precision: count / (count + 1),
        recall: 1,
      });
    }
  });
});

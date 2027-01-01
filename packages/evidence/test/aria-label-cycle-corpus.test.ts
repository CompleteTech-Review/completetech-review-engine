import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaLabelReferenceCycles,
  type AriaLabelReferenceCycle,
  type AriaLabelReferenceCycleInput,
} from '../src/aria-label-reference-cycles.js';
import {
  inspectAriaRelationshipTargets,
  type AriaRelationshipResult,
} from '../src/aria-relationship-targets.js';

type Component = Pick<AriaLabelReferenceCycle, 'document' | 'treeScope' | 'locations'>;
interface PullRequest extends AriaLabelReferenceCycleInput {
  id: string;
  expectedComponents: Component[];
  unproven: AriaRelationshipResult[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/aria-label-cycle-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  cases: PullRequest[];
};

// All v1 components fit within the witness limit. Check the closing edge too.
function validWitness(input: AriaLabelReferenceCycleInput, cycle: AriaLabelReferenceCycle) {
  const { document, treeScope, locations, witness } = cycle;
  const nodes = input.documents.find((doc) => doc.id === document)?.nodes;
  if (!nodes || cycle.witnessTruncated || witness.length < 3) return false;
  if (!isDeepStrictEqual(witness[0], witness.at(-1))) return false;

  const seen = new Set<string>();
  for (const [index, step] of witness.slice(0, -1).entries()) {
    if (seen.has(step.id)) return false;
    seen.add(step.id);
    const matches = nodes.filter((node) => node.treeScope === treeScope && node.id === step.id);
    if (matches.length !== 1 || !isDeepStrictEqual(matches[0]!.location, step.location))
      return false;
    if (!locations.some((location) => isDeepStrictEqual(location, step.location))) return false;
    const tokens = matches[0]!.ariaLabelledby?.split(/[\t\n\f\r ]+/);
    if (!tokens?.includes(witness[index + 1]!.id)) return false;
  }
  return true;
}

function score(pr: PullRequest, cycles: readonly AriaLabelReferenceCycle[]) {
  const remaining = [...pr.expectedComponents];
  let truePositives = 0;
  for (const cycle of cycles) {
    const { document, treeScope, locations } = cycle;
    const index = remaining.findIndex((label) =>
      isDeepStrictEqual(label, { document, treeScope, locations }),
    );
    if (index < 0 || cycle.memberCount !== locations.length || !validWitness(pr, cycle)) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return { truePositives, extras: cycles.length - truePositives, misses: remaining.length };
}

describe('AccessFirst ARIA label cycle corpus v1', () => {
  it('scores each confirmed component once and accounts for unproven references separately', () => {
    expect(corpus.version).toBe(1);
    expect(
      corpus.cases.map((pr) => [pr.id, pr.expectedComponents.length, pr.unproven.length]),
    ).toEqual([
      ['linked-summary', 2, 0],
      ['shared-cards', 2, 1],
      ['self-reference', 0, 0],
      ['repaired-summary', 0, 0],
      ['unproven-links', 0, 3],
    ]);
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let unproven = 0;
    for (const pr of corpus.cases) {
      const input = { documents: pr.documents };
      const { cycles, observations } = inspectAriaLabelReferenceCycles(input);
      const targets = inspectAriaRelationshipTargets(input).results.filter(
        (result) => result.status !== 'resolved',
      );
      expect(targets, pr.id).toEqual(pr.unproven);
      unproven += targets.length;
      expect(observations, pr.id).toEqual(
        pr.expectedComponents.map(({ locations }) => ({
          rule: 'aria/labelledby-reference-cycle',
          location: locations[0],
        })),
      );
      const measured = score(pr, cycles);
      expect(measured, pr.id).toEqual({
        truePositives: pr.expectedComponents.length,
        extras: 0,
        misses: 0,
      });
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }

    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('ARIA label cycle corpus v1', { ...totals, unproven, precision, recall });
    expect(totals).toEqual({ truePositives: 4, extras: 0, misses: 0 });
  });

  it('counts a repeated component replacing a disjoint one as an extra and a miss', () => {
    const pr = corpus.cases.find(({ id }) => id === 'linked-summary')!;
    const { cycles } = inspectAriaLabelReferenceCycles(pr);
    expect(score(pr, [cycles[0]!, cycles[0]!])).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });

  it('rejects an incoming node substituted for a member outside the short witness', () => {
    const pr = corpus.cases.find(({ id }) => id === 'linked-summary')!;
    const { cycles } = inspectAriaLabelReferenceCycles(pr);
    const overlap = cycles[0]!;
    const incoming = pr.documents[0]!.nodes.find((node) => node.id === 'summary')!;
    const forged = { ...overlap, locations: overlap.locations.with(2, incoming.location) };
    expect(validWitness(pr, forged)).toBe(true);
    expect(score(pr, [forged, cycles[1]!])).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });

  it('rejects a closed walk with an unsupported final edge inside the overlapping component', () => {
    const pr = corpus.cases.find(({ id }) => id === 'linked-summary')!;
    const { cycles } = inspectAriaLabelReferenceCycles(pr);
    const overlap = cycles[0]!;
    const [title, caption] = overlap.witness;
    const total = { id: 'total', location: overlap.locations[2]! };
    const forged = { ...overlap, witness: [title!, caption!, total, title!] };
    expect(score(pr, [forged, cycles[1]!])).toEqual({ truePositives: 1, extras: 1, misses: 1 });
  });

  it('rejects an identically named witness step from a different tree scope', () => {
    const pr = corpus.cases.find(({ id }) => id === 'shared-cards')!;
    const { cycles } = inspectAriaLabelReferenceCycles(pr);
    const root = cycles[0]!;
    const shadow = cycles[1]!;
    expect(shadow.document).toBe(root.document);
    expect(shadow.treeScope).not.toBe(root.treeScope);
    const foreign = shadow.witness[1]!;
    expect(foreign.id).toBe(root.witness[1]!.id);
    expect(foreign.location).not.toEqual(root.witness[1]!.location);
    const forged = { ...root, witness: root.witness.with(1, foreign) };
    expect(score(pr, [forged, shadow])).toEqual({ truePositives: 1, extras: 1, misses: 1 });
    // Even if the component itself also claims the foreign location, scoped resolution must fail.
    expect(
      validWitness(pr, { ...forged, locations: root.locations.with(1, foreign.location) }),
    ).toBe(false);
  });
});

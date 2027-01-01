import { describe, expect, it } from 'vitest';
import {
  compareGherkinExamplesTraceReassignment,
  type GherkinExamplesTraceRevisionInput,
  type GherkinExamplesTraceScenario,
} from '../src/gherkin-examples-trace-reassignment.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const target = (identifier: string, source = 'github-issue'): AuthorizedRequirementTraceTarget => ({
  kind: 'issue',
  identifier,
  source,
});
const ref = (identifier: string) => ({ kind: 'issue' as const, identifier });
const row = (id: string, line: number, values = ['one']) => ({ id, line, values });
const scenario = (
  overrides: Partial<GherkinExamplesTraceScenario> &
    Pick<GherkinExamplesTraceScenario, 'id' | 'blocks'>,
): GherkinExamplesTraceScenario => ({
  path: 'features/orders.feature',
  line: 1,
  name: `Outline ${overrides.id}`,
  references: [],
  ...overrides,
});
const block = (
  id: string,
  line: number,
  identifier: string,
  rows = [row('example:a', line + 1)],
) => ({
  id,
  line,
  references: [ref(identifier)],
  rows,
});
const revision = (
  scenarios: GherkinExamplesTraceScenario[],
  targets = [target('acme/orders#1'), target('acme/orders#2')],
): GherkinExamplesTraceRevisionInput => ({
  scenarios,
  authorizedTargets: targets,
  inventoryComplete: true,
});
const compare = (
  previous: GherkinExamplesTraceScenario[],
  head: GherkinExamplesTraceScenario[],
  targets?: AuthorizedRequirementTraceTarget[],
) =>
  compareGherkinExamplesTraceReassignment({
    previous: revision(previous, targets),
    head: revision(head, targets),
  });

describe('gherkin examples trace reassignment', () => {
  it('attributes a two-way block exchange to both stable rows even when outline totals stay the same', () => {
    const before = scenario({
      id: 'orders:outline',
      blocks: [
        block('block:a', 10, 'acme/orders#1', [row('row:a', 11)]),
        block('block:b', 20, 'acme/orders#2', [row('row:b', 21)]),
      ],
    });
    const after = scenario({
      id: 'orders:outline',
      blocks: [
        block('block:a', 10, 'acme/orders#1', [row('row:b', 11)]),
        block('block:b', 20, 'acme/orders#2', [row('row:a', 21)]),
      ],
    });
    const result = compare([before], [after]);
    expect(result.reassignments).toEqual([
      {
        scenarioId: 'orders:outline',
        rowId: 'row:a',
        previousBlockId: 'block:a',
        headBlockId: 'block:b',
        lostRequirements: [{ kind: 'issue', identifier: 'acme/orders#1', source: 'github-issue' }],
        gainedRequirements: [
          { kind: 'issue', identifier: 'acme/orders#2', source: 'github-issue' },
        ],
        evidenceLevel: 'model_inferred',
      },
      {
        scenarioId: 'orders:outline',
        rowId: 'row:b',
        previousBlockId: 'block:b',
        headBlockId: 'block:a',
        lostRequirements: [{ kind: 'issue', identifier: 'acme/orders#2', source: 'github-issue' }],
        gainedRequirements: [
          { kind: 'issue', identifier: 'acme/orders#1', source: 'github-issue' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.assessedRowIds).toEqual(['orders:outline:row:a', 'orders:outline:row:b']);
  });

  it('uses scenario and block references together and ignores same-link moves and pure reorderings', () => {
    const before = scenario({
      id: 'orders:outline',
      references: [ref('acme/orders#1')],
      blocks: [
        {
          id: 'a',
          line: 10,
          references: [ref('acme/orders#2')],
          rows: [row('same', 11), row('move', 12)],
        },
        { id: 'b', line: 20, references: [ref('acme/orders#2')], rows: [] },
      ],
    });
    const after = scenario({
      id: 'orders:outline',
      references: [ref('acme/orders#1')],
      blocks: [
        { id: 'b', line: 20, references: [ref('acme/orders#2')], rows: [row('move', 21)] },
        { id: 'a', line: 10, references: [ref('acme/orders#2')], rows: [row('same', 11)] },
      ],
    });
    expect(compare([before], [after]).reassignments).toEqual([]);
  });

  it('marks duplicate row identities, unresolved links, and unauthorized targets unassessed', () => {
    const before = scenario({
      id: 'orders:outline',
      blocks: [
        block('a', 10, 'acme/orders#1', [row('dup', 11), row('dup', 12)]),
        block('b', 20, 'acme/orders#404', [row('unknown', 21)]),
      ],
    });
    const after = scenario({
      id: 'orders:outline',
      blocks: [
        block('b', 20, 'acme/orders#404', [row('unknown', 21)]),
        block('a', 10, 'acme/orders#1', [row('dup', 11)]),
      ],
    });
    const result = compare([before], [after]);
    expect(result.reassignments).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rowId: 'dup', reason: 'ambiguous_row_match' }),
        expect.objectContaining({
          rowId: 'unknown',
          reason: 'unresolved_link',
          identifier: 'acme/orders#404',
        }),
      ]),
    );
  });

  it('keeps partial and incomplete inventories unassessed', () => {
    const previous = scenario({
      id: 'orders:outline',
      blocks: [{ ...block('a', 10, 'acme/orders#1'), rowInventoryComplete: false }],
    });
    const head = scenario({ id: 'orders:outline', blocks: [block('b', 20, 'acme/orders#2')] });
    const result = compareGherkinExamplesTraceReassignment({
      previous: { ...revision([previous]), inventoryComplete: false },
      head: revision([head]),
    });
    expect(result.reassignments).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: 'partial_row_inventory', stage: 'previous' }),
        expect.objectContaining({ reason: 'incomplete_inventory', stage: 'previous' }),
      ]),
    );
  });
});

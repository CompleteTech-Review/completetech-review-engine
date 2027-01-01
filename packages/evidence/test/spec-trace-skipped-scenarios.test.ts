import { describe, expect, it } from 'vitest';
import { correlateRequirementScenarioSelection } from '../src/spec-trace-skipped-scenarios.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

const target = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-7' };
const scenario = (path: string, line: number, name: string, identifier = target.identifier) => ({
  path,
  line,
  name,
  references: [{ kind: 'project_requirement' as const, identifier }],
});
const location = (
  path: string,
  line: number,
  scenario: string,
  status: 'selected' | 'excluded',
) => ({
  path,
  line,
  scenario,
  status,
});

const correlate = (
  scenarios: ReturnType<typeof scenario>[],
  selection: ReturnType<typeof location>[],
  selectionComplete = true,
  authorizedTargets: readonly AuthorizedRequirementTraceTarget[] = [target],
) =>
  correlateRequirementScenarioSelection({
    scenarios,
    authorizedTargets,
    inventoryComplete: true,
    selection,
    selectionComplete,
  });

describe('SpecTrace selected and excluded scenario coverage', () => {
  it('reports selected coverage when a referenced location is selected', () => {
    const result = correlate(
      [scenario('features/a.feature', 8, 'places order')],
      [location('features/a.feature', 8, 'places order', 'selected')],
    );
    expect(result.targets[0]).toMatchObject({
      status: 'selected',
      selectedScenarios: [
        {
          path: 'features/a.feature',
          line: 8,
          scenario: 'places order',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports excluded-only references when every exact location is excluded', () => {
    const result = correlate(
      [scenario('features/a.feature', 8, 'places order')],
      [location('features/a.feature', 8, 'places order', 'excluded')],
    );
    expect(result.targets[0]).toMatchObject({
      status: 'excluded_only',
      excludedScenarios: [{ path: 'features/a.feature', line: 8, scenario: 'places order' }],
    });
  });

  it('keeps equal titles in separate files as distinct locations', () => {
    const result = correlate(
      [
        scenario('features/a.feature', 8, 'same title'),
        scenario('features/b.feature', 8, 'same title'),
      ],
      [
        location('features/a.feature', 8, 'same title', 'selected'),
        location('features/b.feature', 8, 'same title', 'excluded'),
      ],
    );
    expect(result.targets[0]).toMatchObject({ status: 'selected' });
    expect(result.targets[0]?.selectedScenarios).toHaveLength(1);
    expect(result.targets[0]?.excludedScenarios).toHaveLength(1);
  });

  it('returns unknown when the selection inventory is partial and no selected location is known', () => {
    const result = correlate([scenario('features/a.feature', 8, 'places order')], [], false);
    expect(result.targets[0]).toMatchObject({ status: 'unknown' });
  });

  it('keeps unreferenced requirements distinct when selection is complete', () => {
    const result = correlate([], [], true);
    expect(result.targets[0]).toMatchObject({ status: 'unreferenced' });
  });

  it('rejects references outside the authorized target set', () => {
    expect(() =>
      correlate([scenario('features/a.feature', 8, 'unauthorized', 'acme/roadmap/REQ-8')], []),
    ).toThrow('Unauthorized requirement scenario reference');
  });

  it('rejects selection rows that do not exactly match a scenario location', () => {
    expect(() =>
      correlate(
        [scenario('features/a.feature', 8, 'places order')],
        [location('features/a.feature', 9, 'places order', 'selected')],
      ),
    ).toThrow('Invalid scenario selection inventory');
  });

  it('rejects contradictory selection rows for one exact location', () => {
    expect(() =>
      correlate(
        [scenario('features/a.feature', 8, 'places order')],
        [
          location('features/a.feature', 8, 'places order', 'selected'),
          location('features/a.feature', 8, 'places order', 'excluded'),
        ],
      ),
    ).toThrow('Contradictory scenario selection rows');
  });

  it('preserves authorized source ambiguity', () => {
    const result = correlate(
      [scenario('features/a.feature', 8, 'places order')],
      [location('features/a.feature', 8, 'places order', 'selected')],
      true,
      [
        { ...target, source: 'linked-issue' },
        { ...target, source: 'project-field' },
      ],
    );
    expect(result.targets.map(({ status }) => status)).toEqual(['ambiguous', 'ambiguous']);
  });
});

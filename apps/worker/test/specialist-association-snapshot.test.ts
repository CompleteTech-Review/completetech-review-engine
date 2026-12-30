import { classifyChangedAreas } from '@ctr/core';
import { describe, expect, it } from 'vitest';
import {
  evaluateReferencedIssueSpecialists,
  type IssueAssociations,
  type ReferencedIssueRoutingInput,
  type SpecialistsFieldRead,
} from '../src/referenced-issue-specialists.js';

const binding = {
  repositoryId: '42',
  pullNumber: 7,
  headSha: '0123456789abcdef0123456789abcdef01234567',
};
const projectId = 'PVT_project';
const fieldId = 'PVTSSF_specialists';
const floor = {
  classification: classifyChangedAreas(['docs/guide.md']),
  context: { labels: [], risk: 'low' as const },
  conditions: {},
  policy: { mandatoryAgents: ['house-style'] },
};

function inputWith(reader: ReferencedIssueRoutingInput['reader']): ReferencedIssueRoutingInput {
  const associations: IssueAssociations = {
    binding,
    referencedIssueNumbers: [101, 202],
    closingIssueNumbers: [],
    itemByIssue: new Map([
      [101, 'item-101'],
      [202, 'item-202'],
      [303, 'item-303'],
    ]),
  };
  return {
    projectId,
    fieldId,
    binding: { ...binding },
    associations,
    mapping: [{ specialistId: 'api-shield', optionId: 'opt_api' }],
    reader,
    maxReadAgeMs: 100,
    now: 1_050,
    floor,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function read(items: SpecialistsFieldRead['items'], observedAt = 1_000): SpecialistsFieldRead {
  return {
    projectId,
    fieldId,
    complete: true,
    observedAt: new Date(observedAt).toISOString(),
    items,
  };
}

describe('referenced issue Specialists association snapshot', () => {
  it('keeps validated issue-to-item pairs when the association map changes during the read', async () => {
    const gate = deferred<SpecialistsFieldRead>();
    const input = inputWith({ readSpecialistsField: () => gate.promise });
    const resultPromise = evaluateReferencedIssueSpecialists(input);
    const itemByIssue = input.associations.itemByIssue as Map<number, string>;
    itemByIssue.set(101, 'item-303');
    itemByIssue.set(303, 'item-101');
    gate.resolve(
      read([
        { itemId: 'item-101', optionIds: ['opt_api'] },
        { itemId: 'item-202', optionIds: [] },
      ]),
    );
    await expect(resultPromise).resolves.toMatchObject({
      mandatoryAgents: expect.arrayContaining(['api-shield', 'house-style']),
    });
  });

  it('rejects a Project item that was not requested for the associated issues', async () => {
    const input = inputWith({
      readSpecialistsField: async () =>
        read([
          { itemId: 'item-101', optionIds: [] },
          { itemId: 'item-202', optionIds: [] },
          { itemId: 'item-303', optionIds: ['opt_api'] },
        ]),
    });
    await expect(evaluateReferencedIssueSpecialists(input)).rejects.toThrow(
      /unexpected or duplicate Specialists item observation/,
    );
  });

  it('uses the validated binding snapshot to validate and build the floor', async () => {
    const gate = deferred<SpecialistsFieldRead>();
    const input = inputWith({ readSpecialistsField: () => gate.promise });
    const resultPromise = evaluateReferencedIssueSpecialists(input);
    Object.assign(input.binding, { repositoryId: '43' });
    gate.resolve(
      read([
        { itemId: 'item-101', optionIds: [] },
        { itemId: 'item-202', optionIds: [] },
      ]),
    );
    await expect(resultPromise).resolves.toMatchObject({
      mandatoryAgents: ['doc-smith', 'house-style'],
    });
  });

  it('uses the age bound captured before dispatch', async () => {
    const gate = deferred<SpecialistsFieldRead>();
    const input = inputWith({ readSpecialistsField: () => gate.promise });
    const resultPromise = evaluateReferencedIssueSpecialists(input);
    Object.assign(input, { maxReadAgeMs: 10_000 });
    gate.resolve(
      read(
        [
          { itemId: 'item-101', optionIds: [] },
          { itemId: 'item-202', optionIds: [] },
        ],
        900,
      ),
    );
    await expect(resultPromise).rejects.toThrow(/stale Specialists field observation/);
  });

  it('samples the default observation clock after the read resolves', async () => {
    const gate = deferred<SpecialistsFieldRead>();
    const input = inputWith({ readSpecialistsField: () => gate.promise });
    const { now: _explicitNow, ...withoutExplicitNow } = input;
    const resultPromise = evaluateReferencedIssueSpecialists(withoutExplicitNow);
    const observedAt = Date.now() + 10;
    await new Promise((resolve) => setTimeout(resolve, 25));
    gate.resolve(
      read(
        [
          { itemId: 'item-101', optionIds: [] },
          { itemId: 'item-202', optionIds: [] },
        ],
        observedAt,
      ),
    );
    await expect(resultPromise).resolves.toMatchObject({
      mandatoryAgents: ['doc-smith', 'house-style'],
    });
  });

  it('preserves mandatory floor agents when linked selections are empty', async () => {
    const input = inputWith({
      readSpecialistsField: async () =>
        read([{ itemId: 'item-101', optionIds: [] }, { itemId: 'item-202', optionIds: [] }]),
    });
    await expect(evaluateReferencedIssueSpecialists(input)).resolves.toMatchObject({
      mandatoryAgents: ['doc-smith', 'house-style'],
    });
  });
});

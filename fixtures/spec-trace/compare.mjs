import { readFileSync } from 'node:fs';

function requireId(value, field) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${field} must be a nonempty identifier without surrounding whitespace`);
  }
}

function indexRequirements(requirements) {
  const indexed = new Map();
  for (const [index, requirement] of requirements.entries()) {
    const field = `requirements[${index}]`;
    const { id, criterionIds } = requirement ?? {};
    requireId(id, `${field}.id`);
    if (indexed.has(id)) throw new TypeError(`Duplicate requirement ID ${id}`);
    if (!Array.isArray(criterionIds) || criterionIds.length === 0) {
      throw new TypeError(`${field}.criterionIds must be a nonempty array`);
    }

    const criteria = new Set();
    for (const [criterionIndex, criterionId] of criterionIds.entries()) {
      requireId(criterionId, `${field}.criterionIds[${criterionIndex}]`);
      if (criteria.has(criterionId)) {
        throw new TypeError(`Duplicate criterion ID ${criterionId} under requirement ${id}`);
      }
      criteria.add(criterionId);
    }
    indexed.set(id, criteria);
  }
  return indexed;
}

function indexTraces(traces) {
  const indexed = new Map();
  for (const [index, trace] of traces.entries()) {
    const { requirementId, criterionId } = trace ?? {};
    requireId(requirementId, `traces[${index}].requirementId`);
    requireId(criterionId, `traces[${index}].criterionId`);

    if (!indexed.has(requirementId)) indexed.set(requirementId, new Set());
    indexed.get(requirementId).add(criterionId);
  }
  return indexed;
}

export function compareTraceability(input) {
  if (!Array.isArray(input?.requirements) || !Array.isArray(input?.traces)) {
    throw new TypeError('Fixture must supply requirements and traces arrays');
  }

  const approved = indexRequirements(input.requirements);
  const observed = indexTraces(input.traces);
  const requirements = { referenced: [], missing: [], unknown: [] };
  const criteria = { linked: [], unlinked: [], unresolved: [] };
  const requirementIds = [...new Set([...approved.keys(), ...observed.keys()])].sort();

  for (const requirementId of requirementIds) {
    const expected = approved.get(requirementId);
    const actual = observed.get(requirementId);

    if (!expected) requirements.unknown.push(requirementId);
    else if (!actual) requirements.missing.push(requirementId);
    else requirements.referenced.push(requirementId);

    for (const criterionId of [...(expected ?? [])].sort()) {
      const bucket = actual?.has(criterionId) ? criteria.linked : criteria.unlinked;
      bucket.push({ requirementId, criterionId });
    }

    for (const criterionId of [...(actual ?? [])].sort()) {
      if (expected?.has(criterionId)) continue;
      const reason = expected ? 'unknown-criterion' : 'unknown-requirement';
      criteria.unresolved.push({ requirementId, criterionId, reason });
    }
  }

  return { requirements, criteria };
}

if (import.meta.main) {
  const input = JSON.parse(readFileSync(new URL('./library-holds.json', import.meta.url), 'utf8'));
  process.stdout.write(`${JSON.stringify(compareTraceability(input), null, 2)}\n`);
}

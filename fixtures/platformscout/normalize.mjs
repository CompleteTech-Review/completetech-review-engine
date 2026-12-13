import { readFileSync } from 'node:fs';
import process from 'node:process';

const targetFields = [
  'os',
  'osVersion',
  'architecture',
  'toolchain',
  'toolchainVersion',
  'capability',
];
const observationFields = [...targetFields, 'status'];
const statuses = new Set(['supported', 'unsupported', 'unknown']);

function requireFields(value, fields, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }

  for (const field of fields) {
    if (!Object.hasOwn(value, field)) {
      throw new TypeError(`${path} is missing ${field}`);
    }
  }

  for (const field of Object.keys(value)) {
    if (!fields.includes(field)) {
      throw new TypeError(`${path} has unexpected field ${JSON.stringify(field)}`);
    }
  }
}

function normalizeLabel(value, path) {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-zA-Z0-9]+(?:[ _\t-]+[a-zA-Z0-9]+)*$/u.test(label)) {
    throw new TypeError(`${path} must be an ASCII label`);
  }
  return label.toLowerCase().replace(/[ _\t-]+/gu, '-');
}

function normalizeVersion(value, path) {
  const version = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-zA-Z0-9]+(?:[._+-][a-zA-Z0-9]+)*$/u.test(version)) {
    throw new TypeError(`${path} must be a version token`);
  }
  return version;
}

export function normalizeCompatibilityObservations(input) {
  requireFields(input, ['schemaVersion', 'observations'], 'input');
  if (input.schemaVersion !== 1) {
    throw new TypeError('input.schemaVersion must be 1');
  }
  if (!Array.isArray(input.observations)) {
    throw new TypeError('input.observations must be an array');
  }

  const byTarget = new Map();
  for (const [index, observation] of input.observations.entries()) {
    const path = `observations[${index}]`;
    requireFields(observation, observationFields, path);

    const target = {
      os: normalizeLabel(observation.os, `${path}.os`),
      osVersion: normalizeVersion(observation.osVersion, `${path}.osVersion`),
      architecture: normalizeLabel(observation.architecture, `${path}.architecture`),
      toolchain: normalizeLabel(observation.toolchain, `${path}.toolchain`),
      toolchainVersion: normalizeVersion(observation.toolchainVersion, `${path}.toolchainVersion`),
      capability: normalizeLabel(observation.capability, `${path}.capability`),
    };
    const status =
      typeof observation.status === 'string' ? observation.status.trim().toLowerCase() : '';
    if (!statuses.has(status)) {
      throw new TypeError(`${path}.status must be supported, unsupported, or unknown`);
    }

    // Validated tokens cannot contain the tuple separator.
    const key = Object.values(target).join('\0');
    const group = byTarget.get(key) ?? { target, statuses: new Set() };
    group.statuses.add(status);
    byTarget.set(key, group);
  }

  const observations = [...byTarget.keys()].sort().map((key) => {
    const group = byTarget.get(key);
    const observedStatuses = [...group.statuses].sort();
    const determinateStatuses = observedStatuses.filter((status) => status !== 'unknown');
    return {
      ...group.target,
      status:
        determinateStatuses.length > 1 ? 'conflicting' : (determinateStatuses[0] ?? 'unknown'),
      observedStatuses,
    };
  });

  return {
    schemaVersion: 1,
    agent: 'platform-scout',
    synthetic: true,
    maxEvidenceLevel: 'static_tool',
    ciEvidence: 'none',
    observations,
  };
}

function main(args) {
  if (args.length !== 1) {
    process.stderr.write('Usage: node normalize.mjs <observations.json>\n');
    process.exitCode = 2;
    return;
  }

  try {
    const input = JSON.parse(readFileSync(args[0], 'utf8'));
    const output = normalizeCompatibilityObservations(input);
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`PlatformScout fixture: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2));
}

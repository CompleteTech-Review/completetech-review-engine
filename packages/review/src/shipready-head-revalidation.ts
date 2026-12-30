import { assessRequiredChecks } from './required-checks.js';
import {
  assessRequiredChecksFromReaders,
  type ShipReadyCheckBinding,
  type ShipReadyCheckReaders,
} from './shipready-check-snapshot.js';

export type ShipReadyHeadRevalidationReaders = ShipReadyCheckReaders &
  Readonly<{
    readBinding(): Promise<ShipReadyCheckBinding>;
  }>;

const unknown = { status: 'unknown' as const, checks: [] };

function isValidBinding(binding: ShipReadyCheckBinding): boolean {
  // Reuse the assessor's binding schema without duplicating its branch reference rules.
  return (
    assessRequiredChecks(
      binding,
      {
        complete: true,
        value: {
          repositoryId: binding.repositoryId,
          baseBranch: binding.baseBranch,
          requirements: [],
        },
      },
      {
        complete: true,
        value: {
          installationId: binding.installationId,
          repositoryId: binding.repositoryId,
          headSha: binding.headSha,
          runs: [],
        },
      },
    ).status !== 'unknown'
  );
}

function matches(expected: ShipReadyCheckBinding, observed: ShipReadyCheckBinding): boolean {
  return (
    observed.installationId === expected.installationId &&
    observed.repositoryId === expected.repositoryId &&
    observed.baseBranch === expected.baseBranch &&
    observed.headSha === expected.headSha
  );
}

async function observe(readBinding: () => Promise<ShipReadyCheckBinding>) {
  try {
    return structuredClone(await readBinding());
  } catch {
    return undefined;
  }
}

/** Assess required checks only when the authorized pull request binding stays stable across reads. */
export async function assessRequiredChecksWithHeadRevalidation(
  input: ShipReadyCheckBinding,
  readers: ShipReadyHeadRevalidationReaders,
) {
  let binding: ShipReadyCheckBinding;
  try {
    binding = structuredClone(input);
  } catch {
    return unknown;
  }
  if (!isValidBinding(binding)) return unknown;

  const before = await observe(() => readers.readBinding());
  if (!before || !isValidBinding(before) || !matches(binding, before)) return unknown;

  let assessment;
  try {
    assessment = await assessRequiredChecksFromReaders(binding, readers);
  } catch {
    assessment = unknown;
  }
  const after = await observe(() => readers.readBinding());
  if (!after || !isValidBinding(after) || !matches(binding, after)) return unknown;
  return assessment;
}

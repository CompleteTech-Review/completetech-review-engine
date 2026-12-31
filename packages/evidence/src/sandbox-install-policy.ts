import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';

export type PackageManager = 'npm' | 'pip' | 'cargo' | 'go';
export type PackagePreparationOperation = 'metadata' | 'artifact';

/** Profile contents are provisioned by the platform, never read from the repository. */
export interface TrustedPackagePreparationProfile {
  readonly id: string;
  readonly operations: Readonly<
    Partial<Record<PackageManager, readonly PackagePreparationOperation[]>>
  >;
}

export interface PackagePreparationInput {
  readonly manager: PackageManager;
  readonly operation: PackagePreparationOperation;
  readonly profileId: string;
  readonly repositoryIdentity: ToolConfigSelectionInput['snapshot'];
  readonly repositoryConfigRef?: string;
  readonly platformConfigRef?: string;
}

export interface PackagePreparationRequest {
  readonly manager: PackageManager;
  readonly operation: PackagePreparationOperation;
  readonly configuration: Readonly<{ source: 'platform' | 'repository'; ref: string }>;
  readonly argv: readonly string[];
  readonly restrictions: Readonly<{
    scripts: 'disabled';
    sourceBuilds: 'disabled';
    profileId: string;
  }>;
}

export type PackagePreparationDecision =
  | { readonly status: 'allowed'; readonly request: PackagePreparationRequest }
  | {
      readonly status: 'refused';
      readonly reason:
        'profile_unavailable' | 'operation_unsupported' | 'configuration_unavailable';
      readonly detail?: string;
    };

const argv: Record<PackageManager, Record<PackagePreparationOperation, readonly string[]>> = {
  npm: { metadata: ['view', '--json'], artifact: ['pack', '--ignore-scripts'] },
  pip: { metadata: ['index', 'versions'], artifact: ['download', '--only-binary=:all:'] },
  cargo: {
    metadata: ['metadata', '--no-deps', '--format-version', '1'],
    artifact: ['fetch', '--locked'],
  },
  go: { metadata: ['list', '-m', '-json'], artifact: ['mod', 'download'] },
};

const managers = new Set<PackageManager>(['npm', 'pip', 'cargo', 'go']);
const operations = new Set<PackagePreparationOperation>(['metadata', 'artifact']);

/** Resolves only platform-owned command shapes and fails closed for unknown profiles or modes. */
export function resolvePackagePreparation(
  input: PackagePreparationInput,
  trustedProfiles: Readonly<Record<string, TrustedPackagePreparationProfile>>,
): PackagePreparationDecision {
  if (!input || !managers.has(input.manager) || !operations.has(input.operation))
    return Object.freeze({ status: 'refused', reason: 'operation_unsupported' });
  const profile = trustedProfiles[input.profileId];
  if (!profile || profile.id !== input.profileId)
    return Object.freeze({ status: 'refused', reason: 'profile_unavailable' });
  if (!profile.operations[input.manager]?.includes(input.operation))
    return Object.freeze({ status: 'refused', reason: 'operation_unsupported' });
  const selection = selectToolConfigSource({
    snapshot: input.repositoryIdentity,
    ...(input.repositoryConfigRef === undefined
      ? {}
      : { repositoryConfigRef: input.repositoryConfigRef }),
    ...(input.platformConfigRef === undefined
      ? {}
      : { platformConfigRef: input.platformConfigRef }),
  });
  if (selection.status === 'unavailable')
    return Object.freeze({
      status: 'refused',
      reason: 'configuration_unavailable',
      detail: selection.reason,
    });
  const request: PackagePreparationRequest = Object.freeze({
    manager: input.manager,
    operation: input.operation,
    configuration: Object.freeze({ source: selection.source, ref: selection.configurationRef }),
    argv: Object.freeze([...argv[input.manager][input.operation]]),
    restrictions: Object.freeze({
      scripts: 'disabled',
      sourceBuilds: 'disabled',
      profileId: profile.id,
    }),
  });
  return Object.freeze({ status: 'allowed', request });
}

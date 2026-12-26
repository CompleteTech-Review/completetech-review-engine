/** Repository IDs are canonical decimal GitHub repository IDs, supplied by a trusted caller. */
export interface ToolConfigSelectionInput {
  readonly snapshot: {
    readonly baseRepositoryId?: string;
    readonly headRepositoryId?: string;
  };
  /** A trusted reference for the same repository, never a value taken from the PR. */
  readonly repositoryConfigRef?: string;
  /** A reference from the platform's trusted configuration catalog. */
  readonly platformConfigRef?: string;
}

export type ToolConfigSelection =
  | {
      readonly status: 'selected';
      readonly source: 'platform' | 'repository';
      readonly configurationRef: string;
    }
  | {
      readonly status: 'unavailable';
      readonly reason:
        'repository_identity_unknown' | 'repository_config_invalid' | 'platform_config_unavailable';
    };

const repositoryId = /^[1-9][0-9]{0,19}$/u;
const reference = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** Select references only; the caller must establish admission, identity and reference trust. */
export function selectToolConfigSource(input: ToolConfigSelectionInput): ToolConfigSelection {
  const base = input.snapshot?.baseRepositoryId;
  const head = input.snapshot?.headRepositoryId;
  if (
    typeof base !== 'string' ||
    typeof head !== 'string' ||
    !repositoryId.test(base) ||
    !repositoryId.test(head)
  ) {
    return Object.freeze({ status: 'unavailable', reason: 'repository_identity_unknown' });
  }
  if (base === head && input.repositoryConfigRef !== undefined) {
    if (
      typeof input.repositoryConfigRef !== 'string' ||
      !reference.test(input.repositoryConfigRef)
    ) {
      return Object.freeze({ status: 'unavailable', reason: 'repository_config_invalid' });
    }
    return Object.freeze({
      status: 'selected',
      source: 'repository',
      configurationRef: input.repositoryConfigRef,
    });
  }
  if (typeof input.platformConfigRef !== 'string' || !reference.test(input.platformConfigRef)) {
    return Object.freeze({ status: 'unavailable', reason: 'platform_config_unavailable' });
  }
  return Object.freeze({
    status: 'selected',
    source: 'platform',
    configurationRef: input.platformConfigRef,
  });
}

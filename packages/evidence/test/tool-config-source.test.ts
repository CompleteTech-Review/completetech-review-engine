import { describe, expect, it } from 'vitest';
import {
  selectToolConfigSource,
  type ToolConfigSelectionInput,
  type ToolConfigSelection,
} from '../src/index.js';

const same = { baseRepositoryId: '42', headRepositoryId: '42' };
const fork = { baseRepositoryId: '42', headRepositoryId: '43' };

describe('tool configuration source', () => {
  it('selects a trusted same-repository reference', () => {
    const input: ToolConfigSelectionInput = {
      snapshot: same,
      repositoryConfigRef: 'repo-v1',
      platformConfigRef: 'default-v1',
    };
    const result: ToolConfigSelection = selectToolConfigSource(input);
    expect(result).toEqual({
      status: 'selected',
      source: 'repository',
      configurationRef: 'repo-v1',
    });
  });
  it('uses the platform default when same-repository configuration is absent', () => {
    expect(selectToolConfigSource({ snapshot: same, platformConfigRef: 'default-v1' })).toEqual({
      status: 'selected',
      source: 'platform',
      configurationRef: 'default-v1',
    });
  });
  it('ignores fork configuration even if its name matches the default', () => {
    for (const repositoryConfigRef of ['default-v1', 'attacker']) {
      expect(
        selectToolConfigSource({
          snapshot: fork,
          repositoryConfigRef,
          platformConfigRef: 'default-v1',
        }),
      ).toEqual({ status: 'selected', source: 'platform', configurationRef: 'default-v1' });
    }
  });
  it('fails closed if a platform default is unavailable, including when the fork offers one', () => {
    expect(selectToolConfigSource({ snapshot: fork, repositoryConfigRef: 'default-v1' })).toEqual({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
    expect(selectToolConfigSource({ snapshot: same })).toEqual({
      status: 'unavailable',
      reason: 'platform_config_unavailable',
    });
  });
  it('does not infer same-repository status from missing or malformed identities', () => {
    const snapshots: ToolConfigSelectionInput['snapshot'][] = [
      { baseRepositoryId: '', headRepositoryId: '' },
      { baseRepositoryId: '42' },
      { baseRepositoryId: '042', headRepositoryId: '042' },
    ];
    for (const snapshot of snapshots) {
      expect(
        selectToolConfigSource({
          snapshot,
          repositoryConfigRef: 'repo-v1',
          platformConfigRef: 'default-v1',
        }),
      ).toEqual({ status: 'unavailable', reason: 'repository_identity_unknown' });
    }
  });
  it('rejects invalid selected references and never falls back to fork input', () => {
    expect(
      selectToolConfigSource({
        snapshot: same,
        repositoryConfigRef: '../repo',
        platformConfigRef: 'default-v1',
      }),
    ).toEqual({ status: 'unavailable', reason: 'repository_config_invalid' });
    expect(
      selectToolConfigSource({
        snapshot: fork,
        repositoryConfigRef: 'repo-v1',
        platformConfigRef: '../default',
      }),
    ).toEqual({ status: 'unavailable', reason: 'platform_config_unavailable' });
  });
  it('returns a detached immutable result', () => {
    const input = { snapshot: same, repositoryConfigRef: 'repo-v1' };
    const result = selectToolConfigSource(input);
    input.repositoryConfigRef = 'other';
    expect(result).toEqual({
      status: 'selected',
      source: 'repository',
      configurationRef: 'repo-v1',
    });
    expect(Object.isFrozen(result)).toBe(true);
  });
});

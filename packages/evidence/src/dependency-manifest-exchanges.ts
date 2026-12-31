import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type DependencyReviewInput,
} from './dependency-review-delta.js';

type Member = Pick<DependencyReviewChange, 'ecosystem' | 'packageName' | 'version' | 'source'>;

export interface DependencyManifestExchange {
  readonly leftManifest: string;
  readonly rightManifest: string;
  readonly leftToRight: readonly Member[];
  readonly rightToLeft: readonly Member[];
}

export interface DependencyManifestExchangesResult {
  readonly binding: DependencyReviewBinding;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly exchanges: readonly DependencyManifestExchange[];
}

interface Observations {
  member: Member;
  added: string[];
  removed: string[];
}

interface Pair {
  leftManifest: string;
  rightManifest: string;
  leftToRight: Member[];
  rightToLeft: Member[];
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function compareMembers(left: Member, right: Member): number {
  return (
    compareStrings(left.ecosystem, right.ecosystem) ||
    compareStrings(left.packageName, right.packageName) ||
    compareStrings(left.version, right.version) ||
    compareStrings(left.source, right.source)
  );
}

/** Report reciprocal changes in membership without inferring a file rename. */
export function buildDependencyManifestExchanges(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencyManifestExchangesResult {
  const delta = normalizeDependencyReviewDelta(trusted, input);
  const evidence = { binding: delta.binding, evidenceLevel: 'static_tool' } as const;
  if (!delta.complete) {
    return Object.freeze({ ...evidence, status: 'inconclusive', exchanges: Object.freeze([]) });
  }

  // Count across the entire comparison before pairing paths. A third path can break uniqueness.
  const identities = new Map<string, Observations>();
  for (const { ecosystem, packageName, version, source, action, manifest } of delta.changes) {
    const key = JSON.stringify([ecosystem, packageName, version, source]);
    let observations = identities.get(key);
    if (!observations) {
      const member = Object.freeze({ ecosystem, packageName, version, source });
      observations = { member, added: [], removed: [] };
      identities.set(key, observations);
    }
    observations[action].push(manifest);
  }

  const pairs = new Map<string, Pair>();
  for (const { member, added, removed } of identities.values()) {
    if (removed.length !== 1 || added.length !== 1) continue;
    const from = removed[0]!;
    const to = added[0]!;
    if (from === to) continue;

    const [leftManifest, rightManifest] = from < to ? [from, to] : [to, from];
    const key = JSON.stringify([leftManifest, rightManifest]);
    let pair = pairs.get(key);
    if (!pair) {
      pair = { leftManifest, rightManifest, leftToRight: [], rightToLeft: [] };
      pairs.set(key, pair);
    }
    const direction = from === leftManifest ? pair.leftToRight : pair.rightToLeft;
    direction.push(member);
  }

  const exchanges = [...pairs.values()]
    .filter((pair) => pair.leftToRight.length > 0 && pair.rightToLeft.length > 0)
    .sort(
      (a, b) =>
        compareStrings(a.leftManifest, b.leftManifest) ||
        compareStrings(a.rightManifest, b.rightManifest),
    )
    .map((pair) =>
      Object.freeze({
        ...pair,
        leftToRight: Object.freeze(pair.leftToRight.sort(compareMembers)),
        rightToLeft: Object.freeze(pair.rightToLeft.sort(compareMembers)),
      }),
    );

  return Object.freeze({ ...evidence, status: 'complete', exchanges: Object.freeze(exchanges) });
}

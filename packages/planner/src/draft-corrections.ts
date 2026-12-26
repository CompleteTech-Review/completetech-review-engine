/** An offline projection of a requirement and its recorded source reference. */
export interface DraftRequirement {
  readonly key: string;
  readonly description: string;
  readonly source: string;
  readonly status: 'decided' | 'proposed' | 'assumption';
}

export type RequirementVerdict =
  | Readonly<{ key: string; verdict: 'supported' | 'unsupported' }>
  | Readonly<{
      key: string;
      verdict: 'contradiction';
      correction?: Readonly<{ description: string; answerRef: string }> | undefined;
    }>;

/** Revise a complete verifier pass; this does not authorize or publish a draft. */
export function reviseDraft(
  requirements: readonly DraftRequirement[],
  answerRefs: readonly string[],
  verdicts: readonly RequirementVerdict[],
) {
  const keys = new Set<string>();
  for (const requirement of requirements) {
    if (!requirement.key.trim() || keys.has(requirement.key))
      throw new Error('invalid or repeated requirement key');
    keys.add(requirement.key);
  }
  const byKey = new Map<string, RequirementVerdict>();
  for (const verdict of verdicts) {
    if (!keys.has(verdict.key) || byKey.has(verdict.key))
      throw new Error('unknown or repeated verdict key');
    if (!['supported', 'unsupported', 'contradiction'].includes(verdict.verdict))
      throw new Error('invalid verdict');
    byKey.set(verdict.key, verdict);
  }
  if (byKey.size !== keys.size) throw new Error('missing verdict');

  const answers = new Set(answerRefs.filter((ref) => typeof ref === 'string' && ref.trim()));
  const movedKeys: string[] = [];
  const unresolvedKeys: string[] = [];
  let requiresVerification = false;
  const revised = requirements.map((requirement) => {
    const verdict = byKey.get(requirement.key)!;
    if (verdict.verdict === 'unsupported' && requirement.status === 'decided') {
      movedKeys.push(requirement.key);
      requiresVerification = true;
      return { ...requirement, status: 'proposed' as const };
    }
    if (verdict.verdict === 'contradiction') {
      const correction = verdict.correction;
      if (
        !correction ||
        typeof correction.description !== 'string' ||
        !correction.description.trim() ||
        typeof correction.answerRef !== 'string' ||
        !answers.has(correction.answerRef)
      ) {
        unresolvedKeys.push(requirement.key);
        return { ...requirement };
      }
      requiresVerification = true;
      return { ...requirement, description: correction.description, source: correction.answerRef };
    }
    return { ...requirement };
  });
  return {
    requirements: revised,
    movedKeys: movedKeys.sort(),
    unresolvedKeys: unresolvedKeys.sort(),
    requiresVerification,
    publishable: unresolvedKeys.length === 0 && !requiresVerification,
  };
}

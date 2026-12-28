/** Stable caller-supplied identity, including identities no longer in the draft. */
export interface DraftIdentity {
  readonly id: string;
  readonly key: string;
}

export interface DraftRegisterInput {
  readonly summary: string;
  readonly statements: readonly Readonly<{
    id: string;
    statement: string;
    source: string;
    status: 'decided' | 'proposed';
  }>[];
  readonly assumptions: readonly string[];
  readonly openQuestions: readonly string[];
  readonly priorIdentities?: readonly DraftIdentity[];
}

const keyPattern = /^REQ-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;
const nonblank = (value: string): boolean => typeof value === 'string' && value.trim().length > 0;

/** Assemble a local draft; identities must be persisted by the caller across revisions. */
export function assembleDraftRegister(input: DraftRegisterInput) {
  if (
    !nonblank(input.summary) ||
    input.assumptions.some((item) => !nonblank(item)) ||
    input.openQuestions.some((item) => !nonblank(item))
  )
    throw new Error('invalid draft text');

  const byId = new Map<string, string>();
  const keys = new Set<string>();
  let highest = 0;
  for (const { id, key } of input.priorIdentities ?? []) {
    if (!nonblank(id) || !keyPattern.test(key) || byId.has(id) || keys.has(key))
      throw new Error('invalid or ambiguous prior identity');
    byId.set(id, key);
    keys.add(key);
    highest = Math.max(highest, Number(key.slice(4)));
  }
  const current = new Set<string>();
  for (const item of input.statements) {
    if (
      !nonblank(item.id) ||
      current.has(item.id) ||
      !nonblank(item.statement) ||
      !nonblank(item.source) ||
      (item.status !== 'decided' && item.status !== 'proposed')
    )
      throw new Error('invalid or ambiguous statement');
    current.add(item.id);
  }
  const requirements = input.statements.map((item) => {
    let key = byId.get(item.id);
    if (!key) {
      if (highest >= 999) throw new Error('requirement keys exhausted');
      highest += 1;
      key = `REQ-${String(highest).padStart(2, '0')}`;
      byId.set(item.id, key);
    }
    return { key, statement: item.statement, source: item.source, status: item.status };
  });
  return {
    summary: input.summary,
    requirements,
    assumptions: [...input.assumptions],
    openQuestions: [...input.openQuestions],
    identities: [...byId].map(([id, key]) => ({ id, key })),
  };
}

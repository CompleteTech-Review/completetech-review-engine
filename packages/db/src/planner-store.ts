import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { TenantDatabase, TenantQueries } from './tenant-database.js';

/** Reserved command starts, including malformed arguments; never code/quotes. */
export function isPlannerCommandCandidate(text: string): boolean {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 262144) return false;
  const line = text.split(/\r?\n/u).find((value) => value.trim().length > 0);
  // Digits/punctuation can be malformed arguments. Letters, marks, '_' and '-'
  // continue another command name (for example /answers or /write-up).
  return (
    line !== undefined && /^ {0,3}\/(?:answer|write|approve-plan)(?=$|[^\p{L}\p{M}_-])/u.test(line)
  );
}

export const PLANNER_OUTCOMES = [
  'dry_run_authorized',
  'dry_run_ready',
  'denied',
  'stale',
  'help',
  'unsupported',
  'permission_unavailable',
] as const;
export type PlannerOutcome = (typeof PLANNER_OUTCOMES)[number];
export type PlannerPermission = 'admin' | 'maintain' | 'write' | 'triage' | 'read' | 'none';
export type PlannerReplyBodies = Readonly<Record<PlannerOutcome, string>>;
export interface PlannerBinding {
  readonly app: 'planner';
  readonly repositoryId: string;
  readonly installationId: string;
  readonly githubAppId: number;
  readonly githubInstallationId: number;
  readonly githubRepositoryId: number;
  readonly owner: string;
  readonly repo: string;
}
export interface PlannerDraft {
  readonly tenantId: string;
  readonly sessionId: string;
  readonly repositoryId: string;
  readonly issueNumber: number;
  readonly version: number;
  readonly contentHash: string;
  readonly documentJson: string;
  readonly verificationState: 'unverified_manual_preview';
  readonly binding: PlannerBinding;
}
export interface PlannerDelivery {
  readonly tenantId: string;
  readonly referenceId: string;
  readonly deliveryId: string;
  readonly event: string;
  readonly action: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly rawBody: Buffer;
  readonly rawSha256: string;
  readonly retryBlocked: boolean;
  readonly observationFence: string | null;
  readonly issueNumber: number;
  readonly commentId: number;
  readonly senderId: number;
  readonly commentAuthorId: number;
  readonly commentBody: string;
  readonly binding: PlannerBinding;
}
export interface PlannerReceipt {
  readonly id: string;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly repositoryId: string;
  readonly issueNumber: number;
  readonly version: number | null;
  readonly contentHash: string | null;
  readonly outcome: PlannerOutcome;
  readonly body: string;
  readonly bodyHash: string;
  readonly marker: string;
  readonly state: 'pending' | 'prepared' | 'sending' | 'uncertain' | 'verified';
  readonly remoteCommentId: number | null;
  readonly binding: PlannerBinding;
}
export interface PlannerPreviewInput {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly issueNumber: number;
  readonly documentJson: string;
  readonly contentHash: string;
}
export interface PlannerDecisionInput {
  readonly tenantId: string;
  readonly referenceId: string;
  readonly observationFence: string;
  readonly commentId: number;
  readonly actorId: number;
  readonly actorLogin: string;
  readonly command: 'approve_dry_run' | 'write_dry_run' | 'help' | 'unsupported';
  readonly commandHash: string;
  readonly expectedVersion?: number;
  readonly expectedHash?: string;
  readonly permission: PlannerPermission;
  readonly permissionSource: 'github_live' | 'unresolved';
  readonly permissionCheckedAt: string;
  readonly liveCommentHash?: string;
  readonly liveActorId?: number;
  readonly replyBodies: PlannerReplyBodies;
}
export interface PlannerLeaseInput {
  readonly tenantId: string;
  readonly receiptId: string;
  readonly owner: string;
  readonly epoch: string;
}
export type PlannerClaim =
  | { readonly mode: 'busy'; readonly receipt: PlannerReceipt }
  | { readonly mode: 'verified'; readonly receipt: PlannerReceipt }
  | {
      readonly mode: 'send' | 'reconcile';
      readonly receipt: PlannerReceipt;
      readonly epoch: string;
    };
export interface PlannerInterviewQuestionInput {
  readonly question: number;
  readonly position: number;
  readonly specialistId: string;
  readonly prompt: string;
  readonly options: readonly { readonly key: string; readonly text: string }[];
}
export interface PlannerInterviewRegistration {
  readonly tenantId: string;
  readonly repositoryId: string;
  readonly issueNumber: number;
  readonly sessionKey: string;
  readonly roundLimit: number;
  readonly roundNumber: number;
  readonly commentId: number;
  readonly registrationFence: string;
  readonly body: string;
  readonly bodyHash: string;
  readonly questions: readonly PlannerInterviewQuestionInput[];
  readonly engagements: readonly { readonly specialistId: string; readonly reason: string }[];
  /** Trusted steering decisions for specialists joining after an accepted earlier answer. */
  readonly steeredEngagements?: readonly {
    readonly specialistId: string;
    readonly reason: string;
    readonly steeringRule: string;
    readonly answer: {
      readonly roundNumber: number;
      readonly question: number;
      readonly optionKey: string;
    };
  }[];
  readonly liveAppId: number;
  readonly liveActorId: number;
  readonly liveCommentHash: string;
  readonly verifiedAt: string;
}
export interface PlannerInterviewRound {
  readonly roundId: string;
  readonly body: string;
  readonly questions: readonly { readonly question: number; readonly options: readonly string[] }[];
}
export interface PlannerInterviewDecisionInput {
  readonly tenantId: string;
  readonly referenceId: string;
  readonly observationFence: string;
  readonly actorId: number;
  readonly actorLogin: string;
  readonly liveReadConfirmed?: boolean;
  readonly liveScopeMatches?: boolean;
  readonly liveActorIsBot?: boolean;
  readonly liveCommentHash?: string;
  readonly liveAppId?: number | null;
  readonly liveActorId?: number;
  readonly liveUpdatedAt?: string;
  readonly permission: PlannerPermission;
  readonly permissionSource: 'github_live' | 'unresolved';
  readonly permissionCheckedAt: string;
}
export type PlannerInterviewOutcome = 'accepted' | 'denied' | 'unavailable' | 'invalid' | 'stale';
export interface PlannerStore {
  beginInterviewRegistration(
    input: {
      readonly tenantId: string;
      readonly repositoryId: string;
      readonly issueNumber: number;
      readonly commentId: number;
    },
    signal?: AbortSignal,
  ): Promise<{ readonly registrationFence: string }>;
  registerInterviewRound(
    input: PlannerInterviewRegistration,
    signal?: AbortSignal,
  ): Promise<{ readonly roundId: string }>;
  getInterviewRound(
    input: {
      readonly tenantId: string;
      readonly referenceId: string;
      readonly observationFence: string;
    },
    signal?: AbortSignal,
  ): Promise<PlannerInterviewRound | null>;
  recordInterviewDecision(
    input: PlannerInterviewDecisionInput,
    signal?: AbortSignal,
  ): Promise<{ readonly id: string; readonly outcome: PlannerInterviewOutcome }>;
  ignoreDelivery(
    input: {
      readonly tenantId: string;
      readonly referenceId: string;
      readonly reason: 'bot' | 'non_command';
    },
    signal?: AbortSignal,
  ): Promise<{ readonly auditId: string }>;
  putPreview(input: PlannerPreviewInput, signal?: AbortSignal): Promise<PlannerDraft>;
  getDraft(
    input: {
      readonly tenantId: string;
      readonly repositoryId: string;
      readonly issueNumber: number;
    },
    signal?: AbortSignal,
  ): Promise<PlannerDraft | null>;
  loadDelivery(
    input: { readonly tenantId: string; readonly referenceId: string },
    signal?: AbortSignal,
  ): Promise<PlannerDelivery | null>;
  recordDecision(
    input: PlannerDecisionInput,
    signal?: AbortSignal,
  ): Promise<{ readonly outcome: PlannerOutcome; readonly receipt: PlannerReceipt }>;
  claimReceipt(
    input: {
      readonly tenantId: string;
      readonly receiptId: string;
      readonly owner: string;
      readonly leaseMs: number;
    },
    signal?: AbortSignal,
  ): Promise<PlannerClaim>;
  authorizeReceipt(input: PlannerLeaseInput, signal?: AbortSignal): Promise<boolean>;
  beginSend(input: PlannerLeaseInput, signal?: AbortSignal): Promise<boolean>;
  releaseBeforeSend(input: PlannerLeaseInput, signal?: AbortSignal): Promise<boolean>;
  markUncertain(input: PlannerLeaseInput, signal?: AbortSignal): Promise<boolean>;
  resolveNoEffect(
    input: PlannerLeaseInput & { reason: 'not_dispatched' | 'rate_limited'; delayMs: number },
    signal?: AbortSignal,
  ): Promise<boolean>;
  completeReceipt(
    input: PlannerLeaseInput & {
      readonly remoteAppId: number;
      readonly remoteCommentId: number;
      readonly remoteBodyHash: string;
    },
    signal?: AbortSignal,
  ): Promise<PlannerReceipt>;
}
export class PlannerStoreError extends Error {
  constructor(readonly reason: 'invalid_input' | 'unavailable' | 'conflict' | 'stale_lease') {
    super('Planner store ' + reason);
    this.name = 'PlannerStoreError';
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const epoch = /^(?:0|[1-9][0-9]{0,18})$/;
const permissions = ['admin', 'maintain', 'write', 'triage', 'read', 'none'];
const digest = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
type Row = Record<string, unknown>;
type Result<T> = { ok: true; value: T } | { ok: false; reason: PlannerStoreError['reason'] };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const bad = <T>(reason: PlannerStoreError['reason']): Result<T> => ({ ok: false, reason });
function requireInput(valid: boolean): asserts valid {
  if (!valid) throw new PlannerStoreError('invalid_input');
}
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function snapshot<T>(read: () => T): T {
  try {
    return read();
  } catch {
    throw new PlannerStoreError('invalid_input');
  }
}
function tenantReference(tenantId: string, referenceId: string) {
  requireInput(
    typeof tenantId === 'string' &&
      uuid.test(tenantId) &&
      typeof referenceId === 'string' &&
      uuid.test(referenceId),
  );
}
function validDocument(documentJson: string, contentHash: string) {
  if (
    typeof documentJson !== 'string' ||
    Buffer.byteLength(documentJson) > 65536 ||
    Buffer.from(documentJson).toString('utf8') !== documentJson ||
    typeof contentHash !== 'string' ||
    !hash.test(contentHash) ||
    digest(documentJson) !== contentHash
  )
    return false;
  try {
    return object(JSON.parse(documentJson) as unknown) !== null;
  } catch {
    return false;
  }
}
async function lock(q: TenantQueries, key: string) {
  await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
}
const sessionKey = (tenantId: string, repositoryId: string, issueNumber: number) =>
  'planner-session:' + tenantId + ':' + repositoryId + ':' + issueNumber;
async function binding(
  q: TenantQueries,
  tenantId: string,
  repositoryId: string,
): Promise<PlannerBinding | null> {
  const route = (
    await q.query<Row>(
      "SELECT installation_id FROM repository_installation_bindings WHERE tenant_id=$1 AND repository_id=$2 AND app_namespace='planner'",
      [tenantId, repositoryId],
    )
  ).rows[0];
  if (!route || typeof route.installation_id !== 'string') return null;
  const install = (
    await q.query<Row>(
      "SELECT id,github_app_id,github_installation_id FROM installations WHERE id=$1 AND tenant_id=$2 AND app_namespace='planner' AND suspended_at IS NULL FOR SHARE",
      [route.installation_id, tenantId],
    )
  ).rows[0];
  if (!install) return null;
  const repo = (
    await q.query<Row>(
      "SELECT r.github_repo_id,r.full_name FROM repositories r JOIN repository_installation_bindings b ON b.tenant_id=r.tenant_id AND b.repository_id=r.id WHERE r.id=$1 AND r.tenant_id=$2 AND b.app_namespace='planner' AND b.installation_id=$3 AND b.github_app_id=$4 AND NOT r.archived FOR SHARE OF r,b",
      [repositoryId, tenantId, route.installation_id, install.github_app_id],
    )
  ).rows[0];
  const appId = Number(install.github_app_id),
    installationId = Number(install.github_installation_id);
  const repositoryNumber = Number(repo?.github_repo_id);
  const names = typeof repo?.full_name === 'string' ? repo.full_name.split('/') : [];
  if (
    !repo ||
    !positive(appId) ||
    !positive(installationId) ||
    !positive(repositoryNumber) ||
    names.length !== 2 ||
    names.some((name) => !/^[A-Za-z0-9_.-]{1,100}$/.test(name) || name === '.' || name === '..')
  )
    return null;
  return Object.freeze({
    app: 'planner',
    repositoryId,
    installationId: route.installation_id,
    githubAppId: appId,
    githubInstallationId: installationId,
    githubRepositoryId: repositoryNumber,
    owner: names[0]!,
    repo: names[1]!,
  });
}
function matchesSession(row: Row, current: PlannerBinding): boolean {
  return (
    row.installation_id === current.installationId &&
    Number(row.github_app_id) === current.githubAppId &&
    Number(row.github_installation_id) === current.githubInstallationId &&
    Number(row.github_repository_id) === current.githubRepositoryId &&
    row.repository_full_name === current.owner + '/' + current.repo
  );
}
async function session(
  q: TenantQueries,
  tenantId: string,
  repositoryId: string,
  issueNumber: number,
  current: PlannerBinding,
): Promise<Row | null> {
  const row = (
    await q.query<Row>(
      'SELECT * FROM planner_sessions WHERE tenant_id=$1 AND repository_id=$2 AND issue_number=$3',
      [tenantId, repositoryId, issueNumber],
    )
  ).rows[0];
  return row && matchesSession(row, current) ? row : null;
}
async function currentDraft(
  q: TenantQueries,
  tenantId: string,
  saved: Row,
  current: PlannerBinding,
): Promise<PlannerDraft | null> {
  const row = (
    await q.query<Row>(
      'SELECT * FROM planner_drafts WHERE tenant_id=$1 AND session_id=$2 AND version=$3',
      [tenantId, saved.id, saved.current_version],
    )
  ).rows[0];
  if (
    !row ||
    typeof row.document_json !== 'string' ||
    typeof row.content_hash !== 'string' ||
    !validDocument(row.document_json, row.content_hash) ||
    row.verification_state !== 'unverified_manual_preview'
  )
    return null;
  return Object.freeze({
    tenantId,
    sessionId: String(saved.id),
    repositoryId: current.repositoryId,
    issueNumber: Number(saved.issue_number),
    version: Number(row.version),
    contentHash: row.content_hash,
    documentJson: row.document_json,
    verificationState: 'unverified_manual_preview',
    binding: current,
  });
}
async function delivery(
  q: TenantQueries,
  tenantId: string,
  referenceId: string,
): Promise<PlannerDelivery | null> {
  const row = (
    await q.query<Row>(
      "SELECT d.*,r.id AS repository_id FROM webhook_outbox o JOIN webhook_deliveries d ON d.id=o.delivery_id AND d.tenant_id=o.tenant_id AND d.installation_id=o.installation_id AND d.app_slug=o.app_namespace JOIN repositories r ON r.tenant_id=d.tenant_id AND r.github_repo_id::text=d.payload->'repository'->>'id' WHERE o.id=$1 AND o.tenant_id=$2 AND o.app_namespace='planner' AND o.state='queued' AND d.signature_valid AND d.event='issue_comment' AND d.action IN ('created','edited')",
      [referenceId, tenantId],
    )
  ).rows[0];
  if (
    !row ||
    typeof row.repository_id !== 'string' ||
    !Buffer.isBuffer(row.raw_body) ||
    row.raw_body.length > 25000000 ||
    typeof row.raw_sha256 !== 'string' ||
    digest(row.raw_body) !== row.raw_sha256
  )
    return null;
  const headers = object(row.retained_headers);
  const contentType = headers?.['content-type'];
  if (
    typeof contentType !== 'string' ||
    contentType.length > 128 ||
    /[^\x20-\x7e]/.test(contentType) ||
    headers?.['x-github-event'] !== row.event ||
    typeof headers?.['x-github-delivery'] !== 'string' ||
    headers['x-github-delivery'].toLowerCase() !== String(row.delivery_id).toLowerCase()
  )
    return null;
  let payload: Record<string, unknown> | null;
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(row.raw_body);
    const type = contentType.split(';', 1)[0]?.trim().toLowerCase();
    if (type === 'application/json') payload = object(JSON.parse(raw));
    else if (type === 'application/x-www-form-urlencoded' && !raw.includes('&')) {
      const fields = [...new URLSearchParams(raw).entries()];
      if (fields.length !== 1 || fields[0]?.[0] !== 'payload') return null;
      payload = object(JSON.parse(fields[0][1]));
    } else return null;
  } catch {
    return null;
  }
  if (!payload || !isDeepStrictEqual(payload, row.payload) || payload.action !== row.action)
    return null;
  const installation = object(payload.installation);
  const repository = object(payload.repository);
  const issue = object(payload.issue),
    comment = object(payload.comment);
  const sender = object(payload?.sender),
    author = object(comment?.user);
  if (
    !payload ||
    !positive(issue?.number) ||
    (issue.number as number) > 2147483647 ||
    !positive(comment?.id) ||
    !positive(sender?.id) ||
    !positive(author?.id) ||
    typeof comment?.body !== 'string' ||
    Buffer.byteLength(comment.body) > 262144
  )
    return null;
  const current = await binding(q, tenantId, row.repository_id);
  if (
    !current ||
    current.installationId !== row.installation_id ||
    current.githubAppId !== Number(row.github_app_id) ||
    installation?.id !== current.githubInstallationId ||
    repository?.id !== current.githubRepositoryId ||
    repository?.full_name !== `${current.owner}/${current.repo}`
  )
    return null;
  const deferred = await q.query(
    `SELECT 1 FROM planner_attempts a JOIN planner_receipts p ON p.tenant_id=a.tenant_id AND p.attempt_id=a.id
     JOIN planner_sessions s ON s.tenant_id=a.tenant_id AND s.id=a.session_id
     WHERE a.tenant_id=$1 AND s.repository_id=$2 AND s.issue_number=$3 AND a.comment_id=$4
       AND p.state='pending' AND p.retry_not_before>clock_timestamp() LIMIT 1`,
    [tenantId, current.repositoryId, issue.number, comment.id],
  );
  return {
    tenantId,
    referenceId,
    deliveryId: String(row.id),
    event: String(row.event),
    action: typeof row.action === 'string' ? row.action : null,
    payload,
    rawBody: Buffer.from(row.raw_body),
    rawSha256: row.raw_sha256,
    retryBlocked: deferred.rows.length > 0,
    observationFence: null,
    issueNumber: issue.number as number,
    commentId: comment.id as number,
    senderId: sender.id as number,
    commentAuthorId: author.id as number,
    commentBody: comment.body,
    binding: current,
  };
}
async function receiptRow(
  q: TenantQueries,
  tenantId: string,
  receiptId: string,
  locked = false,
): Promise<Row | undefined> {
  return (
    await q.query<Row>(
      'SELECT p.*,a.outcome,a.requested_version,a.requested_hash,a.comment_id,a.actor_id,s.repository_id,s.issue_number,s.installation_id,s.github_app_id,s.github_installation_id,s.github_repository_id,s.repository_full_name,(p.lease_until>clock_timestamp()) AS lease_active,(p.retry_not_before>clock_timestamp()) AS retry_blocked FROM planner_receipts p JOIN planner_attempts a ON a.id=p.attempt_id AND a.tenant_id=p.tenant_id JOIN planner_sessions s ON s.id=p.session_id AND s.tenant_id=p.tenant_id WHERE p.tenant_id=$1 AND p.id=$2' +
        (locked ? ' FOR UPDATE OF p' : ''),
      [tenantId, receiptId],
    )
  ).rows[0];
}
function receipt(row: Row, tenantId: string, current: PlannerBinding): PlannerReceipt {
  if (
    typeof row.id !== 'string' ||
    typeof row.body !== 'string' ||
    typeof row.body_hash !== 'string' ||
    digest(row.body) !== row.body_hash ||
    !PLANNER_OUTCOMES.includes(row.outcome as PlannerOutcome)
  )
    throw new Error('Invalid retained planner receipt');
  const marker = '<!-- ctr-planner-receipt:' + row.id + ' -->';
  if (!row.body.endsWith(marker)) throw new Error('Invalid retained planner marker');
  return Object.freeze({
    id: row.id,
    tenantId,
    sessionId: String(row.session_id),
    repositoryId: current.repositoryId,
    issueNumber: Number(row.issue_number),
    version: row.requested_version === null ? null : Number(row.requested_version),
    contentHash: row.requested_hash === null ? null : String(row.requested_hash),
    outcome: row.outcome as PlannerOutcome,
    body: row.body,
    bodyHash: row.body_hash,
    marker,
    state: row.state as PlannerReceipt['state'],
    remoteCommentId: row.remote_comment_id === null ? null : Number(row.remote_comment_id),
    binding: current,
  });
}
function leaseInput(input: PlannerLeaseInput): PlannerLeaseInput {
  const x = snapshot(() => ({
    tenantId: input.tenantId,
    receiptId: input.receiptId,
    owner: input.owner,
    epoch: input.epoch,
  }));
  tenantReference(x.tenantId, x.receiptId);
  requireInput(
    typeof x.owner === 'string' &&
      uuid.test(x.owner) &&
      typeof x.epoch === 'string' &&
      epoch.test(x.epoch) &&
      BigInt(x.epoch) <= 9223372036854775807n,
  );
  return x;
}

type InterviewQuestion = { id: string; question: number; options: { key: string; text: string }[] };
// Every registered option appears exactly once. All other bytes must match the
// sealed baseline, including line endings and non-option checkboxes.
function interviewChoices(
  body: string,
  edited: string,
  questions: readonly InterviewQuestion[],
): Map<string, string> | null {
  if (Buffer.byteLength(body) > 65536 || Buffer.byteLength(edited) > 65536) return null;
  const expected = new Map<string, { questionId: string; key: string }>();
  for (const q of questions)
    for (const option of q.options) {
      const line = `- [ ] ${q.question}${option.key} ${option.text}`;
      if (expected.has(line)) return null;
      expected.set(line, { questionId: q.id, key: option.key });
    }
  if (!questions.length || !expected.size) return null;
  const base = body.split('\n'),
    incoming = edited.split('\n');
  if (base.length !== incoming.length) return null;
  const seen = new Set<string>(),
    choices = new Map<string, string>();
  for (let n = 0; n < base.length; n++) {
    const line = base[n]!,
      next = incoming[n]!;
    const option = expected.get(line);
    if (option) {
      if (seen.has(line)) return null;
      seen.add(line);
      if (next === line) continue;
      if (
        next !== line.slice(0, 3) + 'x' + line.slice(4) &&
        next !== line.slice(0, 3) + 'X' + line.slice(4)
      )
        return null;
      if (choices.has(option.questionId)) return null;
      choices.set(option.questionId, option.key);
    } else if (line !== next) return null;
  }
  return seen.size === expected.size ? choices : null;
}
// Only plain visible text is admitted. HTML, Markdown formatting, controls,
// repeated spaces, and hidden directional or line-formatting characters could
// make the rendered comment differ from its registered question and options.
function plainInterviewText(text: string): boolean {
  return (
    text.length > 0 &&
    text.trim() === text &&
    !/ {2}|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}*_`~\\<>[\]&#]/u.test(text)
  );
}
function plainInterviewLine(line: string): boolean {
  if (line === '') return true;
  // Background checkboxes remain visible and immutable in answer edits.
  if (/^- \[[ xX]\] /u.test(line)) return plainInterviewText(line.slice(6));
  // Reject Markdown list markers and setext headings as well as indentation.
  return plainInterviewText(line) && !/^(?:[-+] |[0-9]+[.)] |[-= ]+$)/u.test(line);
}
// The structured question is the text people actually see above its options.
// A deliberately narrow whole-document format excludes enclosing hidden blocks.
function validInterviewBaseline(
  body: string,
  questions: readonly PlannerInterviewQuestionInput[],
): boolean {
  const lines = body.split('\n');
  if (!lines.every(plainInterviewLine)) return false;
  const expectedPrompts = new Set<string>();
  let previous = -1;
  for (const q of [...questions].sort((a, b) => a.position - b.position)) {
    if (
      !plainInterviewText(q.prompt) ||
      !q.options.every((option) => plainInterviewText(option.text))
    )
      return false;
    const prompt = `Question ${q.question}: ${q.prompt}`;
    const index = lines.indexOf(prompt);
    if (index <= previous || lines.lastIndexOf(prompt) !== index) return false;
    expectedPrompts.add(prompt);
    const options = [...q.options].sort((a, b) => a.key.localeCompare(b.key));
    for (const [offset, option] of options.entries())
      if (lines[index + offset + 1] !== `- [ ] ${q.question}${option.key} ${option.text}`)
        return false;
    previous = index + options.length;
  }
  const registeredNumbers = new Set(questions.map((q) => String(q.question)));
  return lines.every((line) => {
    if (/^Question [0-9]+:/u.test(line) && !expectedPrompts.has(line)) return false;
    const checkbox = /^- \[[ xX]\] ([0-9]+)[A-Z] /u.exec(line);
    if (!checkbox || !registeredNumbers.has(checkbox[1]!)) return true;
    return questions.some((q) =>
      q.options.some((o) => line === `- [ ] ${q.question}${o.key} ${o.text}`),
    );
  });
}
async function interviewQuestions(
  q: TenantQueries,
  tenantId: string,
  roundId: string,
): Promise<InterviewQuestion[]> {
  const rows = (
    await q.query<Row>(
      `SELECT q.id,q.question_number,o.option_key,o.option_text
    FROM planner_interview_questions q JOIN planner_interview_options o ON o.tenant_id=q.tenant_id AND o.question_id=q.id
    WHERE q.tenant_id=$1 AND q.round_id=$2 ORDER BY q.position,o.option_key`,
      [tenantId, roundId],
    )
  ).rows;
  const result: InterviewQuestion[] = [];
  for (const row of rows) {
    let item = result.find((v) => v.id === row.id);
    if (!item) {
      item = { id: String(row.id), question: Number(row.question_number), options: [] };
      result.push(item);
    }
    item.options.push({ key: String(row.option_key), text: String(row.option_text) });
  }
  return result;
}
function validGithubTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u.test(value))
    return false;
  const at = Date.parse(value);
  return Number.isFinite(at) && new Date(at).toISOString() === value.replace('Z', '.000Z');
}
function validRegistrationFence(value: unknown): value is string {
  return typeof value === 'string' && epoch.test(value) && BigInt(value) <= 9223372036854775807n;
}
async function registrationFence(
  q: TenantQueries,
  tenantId: string,
  sessionId: unknown,
  commentId: number,
): Promise<string> {
  const row = (
    await q.query<{ id: string }>(
      'SELECT f.id::text FROM planner_comment_fences f WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1',
      [tenantId, sessionId, commentId],
    )
  ).rows[0];
  return row?.id ?? '0';
}
async function sealedInterviewRound(
  q: TenantQueries,
  tenantId: string,
  sessionId: unknown,
  commentId: number,
): Promise<boolean> {
  return (
    (
      await q.query(
        `SELECT 1 FROM planner_interview_rounds r
    JOIN planner_interviews i ON i.tenant_id=r.tenant_id AND i.id=r.interview_id
    JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id
    WHERE r.tenant_id=$1 AND i.session_id=$2 AND r.comment_id=$3`,
        [tenantId, sessionId, commentId],
      )
    ).rows.length > 0
  );
}
function validFence(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    epoch.test(value) &&
    BigInt(value) > 0n &&
    BigInt(value) <= 9223372036854775807n
  );
}
async function recentObservation(q: TenantQueries, timestamp: string): Promise<boolean> {
  const row = (
    await q.query<{ recent: boolean }>(
      "SELECT ($1::timestamptz <= clock_timestamp()+interval '1 second' AND $1::timestamptz >= clock_timestamp()-interval '15 seconds') AS recent",
      [timestamp],
    )
  ).rows[0];
  return row?.recent === true;
}

/** Server-owned commands only. Preview authorization never grants object writes. */
export function createPlannerStore(database: TenantDatabase): PlannerStore {
  async function run<T>(
    tenantId: string,
    operation: (q: TenantQueries) => Promise<Result<T>>,
    signal?: AbortSignal,
  ): Promise<T> {
    let result: Result<T>;
    try {
      result = await database.transaction(
        tenantId,
        async (q) => {
          await q.query("SET LOCAL lock_timeout='750ms'");
          return operation(q);
        },
        signal,
      );
    } catch {
      throw new PlannerStoreError('unavailable');
    }
    if (!result.ok) throw new PlannerStoreError(result.reason);
    return result.value;
  }
  async function lockedReceipt(
    q: TenantQueries,
    x: { tenantId: string; receiptId: string },
  ): Promise<{ row: Row; current: PlannerBinding } | null> {
    const observed = await receiptRow(q, x.tenantId, x.receiptId);
    if (!observed || typeof observed.repository_id !== 'string') return null;
    const current = await binding(q, x.tenantId, observed.repository_id);
    if (!current || !matchesSession(observed, current)) return null;
    await lock(q, sessionKey(x.tenantId, current.repositoryId, Number(observed.issue_number)));
    const row = await receiptRow(q, x.tenantId, x.receiptId, true);
    return row ? { row, current } : null;
  }
  // lockedReceipt holds the session advisory lock before locking the receipt.
  // Every send and no-effect resolution for this issue therefore serializes at
  // this check; an unresolved prior send continues to reserve its comment.
  async function commentSendBlocked(
    q: TenantQueries,
    tenantId: string,
    row: Row,
  ): Promise<boolean> {
    const result = await q.query(
      `SELECT 1 FROM planner_attempts a JOIN planner_receipts p
        ON p.tenant_id=a.tenant_id AND p.attempt_id=a.id
       WHERE a.tenant_id=$1 AND a.session_id=$2 AND a.comment_id=$3 AND p.id<>$4
         AND (p.state IN ('sending','uncertain') OR (p.state='pending' AND p.retry_not_before>clock_timestamp()))
       LIMIT 1`,
      [tenantId, row.session_id, row.comment_id, row.id],
    );
    return result.rows.length > 0;
  }
  // The latest observation for the whole comment governs this receipt. A later
  // edit cannot grant authority to an older command, even by the same actor.
  // lockedReceipt already holds the shared session lock used by recordDecision.
  async function latestCommentDecisionAllows(
    q: TenantQueries,
    tenantId: string,
    row: Row,
  ): Promise<boolean> {
    const observation = (
      await q.query<Row>(
        `SELECT o.attempt_id,a.actor_id,o.permission,o.permission_source,o.decision_outcome,
        (f.created_at>clock_timestamp()-interval '15 seconds' AND f.created_at<=clock_timestamp()) AS acquisition_recent,
        (o.permission_checked_at>clock_timestamp()-interval '15 seconds' AND o.permission_checked_at<=clock_timestamp()+interval '1 second') AS recent
       FROM planner_comment_fences f
       LEFT JOIN planner_delivery_observations o ON o.fence_id=f.id AND o.tenant_id=f.tenant_id
       LEFT JOIN planner_attempts a ON a.tenant_id=o.tenant_id AND a.id=o.attempt_id
       WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1`,
        [tenantId, row.session_id, row.comment_id],
      )
    ).rows[0];
    if (
      !observation ||
      observation.acquisition_recent !== true ||
      observation.attempt_id !== row.attempt_id ||
      String(observation.actor_id) !== String(row.actor_id) ||
      observation.decision_outcome !== row.outcome
    )
      return false;
    if (['dry_run_authorized', 'dry_run_ready'].includes(String(row.outcome)))
      return (
        observation.recent === true &&
        observation.permission_source === 'github_live' &&
        ['admin', 'maintain', 'write'].includes(String(observation.permission))
      );
    return true;
  }
  function owns(row: Row, x: PlannerLeaseInput): boolean {
    return (
      row.lease_owner === x.owner &&
      String(row.lease_epoch) === x.epoch &&
      row.lease_active === true
    );
  }
  return {
    async beginInterviewRegistration(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        repositoryId: input.repositoryId,
        issueNumber: input.issueNumber,
        commentId: input.commentId,
      }));
      tenantReference(x.tenantId, x.repositoryId);
      requireInput(positive(x.issueNumber) && x.issueNumber <= 2147483647 && positive(x.commentId));
      return run(
        x.tenantId,
        async (q) => {
          const current = await binding(q, x.tenantId, x.repositoryId);
          if (!current) return bad('unavailable');
          await lock(q, sessionKey(x.tenantId, x.repositoryId, x.issueNumber));
          const saved = await session(q, x.tenantId, x.repositoryId, x.issueNumber, current);
          if (!saved) return bad('unavailable');
          return ok({
            registrationFence: await registrationFence(q, x.tenantId, saved.id, x.commentId),
          });
        },
        signal,
      );
    },
    async registerInterviewRound(input, signal) {
      const x = snapshot(() => JSON.parse(JSON.stringify(input)) as PlannerInterviewRegistration);
      requireInput(object(x) !== null);
      tenantReference(x.tenantId, x.repositoryId);
      const bounded = (v: unknown, max: number) =>
        typeof v === 'string' &&
        Buffer.byteLength(v) > 0 &&
        Buffer.byteLength(v) <= max &&
        v.trim().length > 0 &&
        !v.includes('\0') &&
        !v.includes('\r') &&
        !v.includes('\n') &&
        Buffer.from(v).toString('utf8') === v;
      requireInput(
        positive(x.issueNumber) &&
          x.issueNumber <= 2147483647 &&
          bounded(x.sessionKey, 200) &&
          Number.isInteger(x.roundLimit) &&
          x.roundLimit >= 1 &&
          x.roundLimit <= 100 &&
          Number.isInteger(x.roundNumber) &&
          x.roundNumber >= 1 &&
          x.roundNumber <= x.roundLimit &&
          positive(x.commentId) &&
          validRegistrationFence(x.registrationFence) &&
          positive(x.liveAppId) &&
          positive(x.liveActorId) &&
          typeof x.body === 'string' &&
          Buffer.byteLength(x.body) > 0 &&
          Buffer.byteLength(x.body) <= 65536 &&
          Buffer.from(x.body).toString('utf8') === x.body &&
          !x.body.includes('\0') &&
          typeof x.bodyHash === 'string' &&
          hash.test(x.bodyHash) &&
          digest(x.body) === x.bodyHash &&
          x.liveCommentHash === x.bodyHash &&
          typeof x.verifiedAt === 'string' &&
          Number.isFinite(Date.parse(x.verifiedAt)) &&
          Array.isArray(x.engagements) &&
          x.engagements.length > 0 &&
          x.engagements.length <= 100 &&
          Array.isArray(x.questions) &&
          x.questions.length > 0 &&
          x.questions.length <= 3 &&
          (x.steeredEngagements === undefined ||
            (Array.isArray(x.steeredEngagements) && x.steeredEngagements.length <= 100)),
      );
      requireInput(
        x.engagements.every(
          (e) => object(e) !== null && bounded(e.specialistId, 200) && bounded(e.reason, 4000),
        ) && new Set(x.engagements.map((e) => e.specialistId)).size === x.engagements.length,
      );
      const steeredEngagements = x.steeredEngagements ?? [];
      requireInput(
        steeredEngagements.every(
          (e) =>
            object(e) !== null &&
            bounded(e.specialistId, 200) &&
            bounded(e.reason, 4000) &&
            bounded(e.steeringRule, 4000) &&
            object(e.answer) !== null &&
            Number.isInteger(e.answer.roundNumber) &&
            e.answer.roundNumber >= 1 &&
            e.answer.roundNumber < x.roundNumber &&
            Number.isInteger(e.answer.question) &&
            e.answer.question >= 1 &&
            e.answer.question <= 999 &&
            typeof e.answer.optionKey === 'string' &&
            /^[A-Z]$/u.test(e.answer.optionKey),
        ) &&
          new Set(steeredEngagements.map((e) => e.specialistId)).size ===
            steeredEngagements.length &&
          new Set([...x.engagements, ...steeredEngagements].map((e) => e.specialistId)).size ===
            x.engagements.length + steeredEngagements.length,
      );
      requireInput(
        x.questions.every(
          (v) =>
            object(v) !== null &&
            Number.isInteger(v.question) &&
            v.question >= 1 &&
            v.question <= 999 &&
            Number.isInteger(v.position) &&
            v.position >= 1 &&
            v.position <= 3 &&
            [...x.engagements, ...steeredEngagements].some(
              (e) => e.specialistId === v.specialistId,
            ) &&
            bounded(v.prompt, 4000) &&
            Array.isArray(v.options) &&
            v.options.length >= 2 &&
            v.options.length <= 26 &&
            v.options.every(
              (o: { key: string; text: string }) =>
                object(o) !== null &&
                typeof o.key === 'string' &&
                /^[A-Z]$/u.test(o.key) &&
                bounded(o.text, 1000),
            ) &&
            new Set(v.options.map((o: { key: string; text: string }) => o.key)).size ===
              v.options.length,
        ) &&
          new Set(x.questions.map((v) => v.question)).size === x.questions.length &&
          new Set(x.questions.map((v) => v.position)).size === x.questions.length,
      );
      const parsed = interviewChoices(
        x.body,
        x.body,
        x.questions.map((v) => ({
          id: String(v.question),
          question: v.question,
          options: v.options.map((o: { key: string; text: string }) => ({
            key: o.key,
            text: o.text,
          })),
        })),
      );
      requireInput(
        parsed !== null && parsed.size === 0 && validInterviewBaseline(x.body, x.questions),
      );
      return run(
        x.tenantId,
        async (q) => {
          const current = await binding(q, x.tenantId, x.repositoryId);
          if (!current || current.githubAppId !== x.liveAppId) return bad('unavailable');
          await lock(q, sessionKey(x.tenantId, x.repositoryId, x.issueNumber));
          const saved = await session(q, x.tenantId, x.repositoryId, x.issueNumber, current);
          if (!saved || !(await recentObservation(q, x.verifiedAt))) return bad('conflict');
          // The checkpoint was acquired before the live GitHub read. A newer
          // acquisition means an edit may have been ignored before this seal.
          if (
            (await registrationFence(q, x.tenantId, saved.id, x.commentId)) !== x.registrationFence
          )
            return bad('conflict');
          let interview = (
            await q.query<Row>(
              'SELECT * FROM planner_interviews WHERE tenant_id=$1 AND session_id=$2',
              [x.tenantId, saved.id],
            )
          ).rows[0];
          if (
            interview &&
            (interview.session_key !== x.sessionKey ||
              Number(interview.round_limit) !== x.roundLimit)
          )
            return bad('conflict');
          if (interview) {
            const engagements = (
              await q.query<Row>(
                'SELECT specialist_id,reason FROM planner_interview_engagements WHERE tenant_id=$1 AND interview_id=$2 ORDER BY specialist_id',
                [x.tenantId, interview.id],
              )
            ).rows
              .map((e) => ({ specialistId: String(e.specialist_id), reason: e.reason }))
              .sort((a, b) => a.specialistId.localeCompare(b.specialistId));
            const desiredEngagements = [...x.engagements, ...steeredEngagements]
              .map((e) => ({ specialistId: e.specialistId, reason: e.reason }))
              .sort((a, b) => a.specialistId.localeCompare(b.specialistId));
            if (
              engagements.some(
                (e) =>
                  !isDeepStrictEqual(
                    desiredEngagements.find((wanted) => wanted.specialistId === e.specialistId),
                    e,
                  ),
              )
            )
              return bad('conflict');
            const prior = (
              await q.query<Row>(
                'SELECT * FROM planner_interview_rounds WHERE tenant_id=$1 AND interview_id=$2 AND round_number=$3',
                [x.tenantId, interview.id, x.roundNumber],
              )
            ).rows[0];
            if (prior) {
              if (engagements.length !== desiredEngagements.length) return bad('conflict');
              const rows = (
                await q.query<Row>(
                  'SELECT question_number,position,specialist_id,prompt,id FROM planner_interview_questions WHERE tenant_id=$1 AND round_id=$2 ORDER BY position',
                  [x.tenantId, prior.id],
                )
              ).rows;
              const existing = await Promise.all(
                rows.map(async (r) => ({
                  question: Number(r.question_number),
                  position: Number(r.position),
                  specialistId: r.specialist_id,
                  prompt: r.prompt,
                  options: (
                    await q.query<Row>(
                      'SELECT option_key,option_text FROM planner_interview_options WHERE tenant_id=$1 AND question_id=$2 ORDER BY option_key',
                      [x.tenantId, r.id],
                    )
                  ).rows.map((o) => ({ key: o.option_key, text: o.option_text })),
                })),
              );
              const wanted = [...x.questions]
                .sort((a, b) => a.position - b.position)
                .map((v) => ({
                  question: v.question,
                  position: v.position,
                  specialistId: v.specialistId,
                  prompt: v.prompt,
                  options: v.options
                    .map((o) => ({ key: o.key, text: o.text }))
                    .sort((a, b) => a.key.localeCompare(b.key)),
                }));
              const sealed =
                (
                  await q.query(
                    'SELECT 1 FROM planner_interview_round_seals WHERE tenant_id=$1 AND round_id=$2',
                    [x.tenantId, prior.id],
                  )
                ).rows.length > 0;
              return sealed &&
                Number(prior.comment_id) === x.commentId &&
                Number(prior.bot_actor_id) === x.liveActorId &&
                prior.body === x.body &&
                prior.body_hash === x.bodyHash &&
                isDeepStrictEqual(existing, wanted)
                ? ok({ roundId: String(prior.id) })
                : bad('conflict');
            }
            if (
              steeredEngagements.length &&
              (
                await q.query(
                  'SELECT 1 FROM planner_interview_completions WHERE tenant_id=$1 AND interview_id=$2',
                  [x.tenantId, interview.id],
                )
              ).rows.length
            )
              return bad('conflict');
            for (const addition of steeredEngagements) {
              const accepted = await q.query<Row>(
                `SELECT a.option_key
                   FROM planner_interview_rounds r
                   JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id
                   JOIN planner_interview_questions q ON q.tenant_id=r.tenant_id AND q.round_id=r.id
                   JOIN planner_interview_answers a ON a.tenant_id=q.tenant_id AND a.question_id=q.id
                   JOIN planner_interview_observations o ON o.tenant_id=a.tenant_id AND o.id=a.observation_id
                  WHERE r.tenant_id=$1 AND r.interview_id=$2 AND r.round_number=$3
                    AND q.question_number=$4 AND o.outcome='accepted'
                  ORDER BY o.fence_id DESC
                  LIMIT 1`,
                [x.tenantId, interview.id, addition.answer.roundNumber, addition.answer.question],
              );
              if (accepted.rows[0]?.option_key !== addition.answer.optionKey)
                return bad('conflict');
            }
            const count = (
              await q.query<{ count: string }>(
                'SELECT count(*)::text AS count FROM planner_interview_rounds WHERE tenant_id=$1 AND interview_id=$2',
                [x.tenantId, interview.id],
              )
            ).rows[0];
            if (Number(count?.count) + 1 !== x.roundNumber) return bad('conflict');
          } else if (x.roundNumber !== 1) return bad('conflict');
          if (!interview) {
            interview = (
              await q.query<Row>(
                'INSERT INTO planner_interviews (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,$4,$5) RETURNING id',
                [x.tenantId, saved.id, x.repositoryId, x.sessionKey, x.roundLimit],
              )
            ).rows[0];
            if (!interview) throw new Error('Interview unavailable');
            for (const e of x.engagements)
              await q.query(
                'INSERT INTO planner_interview_engagements (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,$3,$4)',
                [x.tenantId, interview.id, e.specialistId, e.reason],
              );
          } else {
            const existingRows = (
              await q.query<Row>(
                'SELECT specialist_id,reason FROM planner_interview_engagements WHERE tenant_id=$1 AND interview_id=$2',
                [x.tenantId, interview.id],
              )
            ).rows;
            const existing = new Map(
              existingRows.map((row) => [String(row.specialist_id), String(row.reason)]),
            );
            if (
              existing.size !== x.engagements.length ||
              x.engagements.some((e) => existing.get(e.specialistId) !== e.reason)
            )
              return bad('conflict');
            for (const e of steeredEngagements) {
              await q.query(
                'INSERT INTO planner_interview_engagements (tenant_id,interview_id,specialist_id,reason) VALUES ($1,$2,$3,$4)',
                [x.tenantId, interview.id, e.specialistId, e.reason],
              );
              existing.set(e.specialistId, e.reason);
            }
            if (existing.size !== x.engagements.length + steeredEngagements.length)
              return bad('conflict');
          }
          const round = (
            await q.query<Row>(
              'INSERT INTO planner_interview_rounds (tenant_id,interview_id,round_number,comment_id,body,body_hash,bot_actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
              [
                x.tenantId,
                interview.id,
                x.roundNumber,
                x.commentId,
                x.body,
                x.bodyHash,
                x.liveActorId,
              ],
            )
          ).rows[0];
          if (!round) throw new Error('Interview round unavailable');
          for (const v of x.questions) {
            const question = (
              await q.query<Row>(
                'INSERT INTO planner_interview_questions (tenant_id,interview_id,round_id,question_number,position,specialist_id,prompt) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
                [
                  x.tenantId,
                  interview.id,
                  round.id,
                  v.question,
                  v.position,
                  v.specialistId,
                  v.prompt,
                ],
              )
            ).rows[0];
            if (!question) throw new Error('Interview question unavailable');
            for (const o of v.options)
              await q.query(
                'INSERT INTO planner_interview_options (tenant_id,question_id,option_key,option_text) VALUES ($1,$2,$3,$4)',
                [x.tenantId, question.id, o.key, o.text],
              );
          }
          await q.query(
            'INSERT INTO planner_interview_round_seals (tenant_id,interview_id,round_id) VALUES ($1,$2,$3)',
            [x.tenantId, interview.id, round.id],
          );
          return ok({ roundId: String(round.id) });
        },
        signal,
      );
    },
    async getInterviewRound(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        referenceId: input.referenceId,
        observationFence: input.observationFence,
      }));
      tenantReference(x.tenantId, x.referenceId);
      requireInput(validFence(x.observationFence));
      return run(
        x.tenantId,
        async (q) => {
          const item = await delivery(q, x.tenantId, x.referenceId);
          if (!item || item.action !== 'edited') return ok(null);
          await lock(q, sessionKey(x.tenantId, item.binding.repositoryId, item.issueNumber));
          const checked = await delivery(q, x.tenantId, x.referenceId);
          if (!checked) return ok(null);
          const saved = await session(
            q,
            x.tenantId,
            checked.binding.repositoryId,
            checked.issueNumber,
            checked.binding,
          );
          if (!saved) return ok(null);
          const fence = (
            await q.query<Row>(
              "SELECT id::text,reference_id,(created_at>clock_timestamp()-interval '15 seconds' AND created_at<=clock_timestamp()) AS recent FROM planner_comment_fences f WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1",
              [x.tenantId, saved.id, checked.commentId],
            )
          ).rows[0];
          if (
            !fence ||
            fence.id !== x.observationFence ||
            fence.reference_id !== x.referenceId ||
            fence.recent !== true
          )
            return bad('conflict');
          const round = (
            await q.query<Row>(
              `SELECT r.* FROM planner_interview_rounds r JOIN planner_interviews i ON i.tenant_id=r.tenant_id AND i.id=r.interview_id JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id WHERE r.tenant_id=$1 AND i.session_id=$2 AND r.comment_id=$3`,
              [x.tenantId, saved.id, checked.commentId],
            )
          ).rows[0];
          if (
            !round ||
            typeof round.body !== 'string' ||
            typeof round.body_hash !== 'string' ||
            digest(round.body) !== round.body_hash
          )
            return ok(null);
          const questions = await interviewQuestions(q, x.tenantId, String(round.id));
          if (interviewChoices(round.body, round.body, questions) === null)
            return bad('unavailable');
          return ok({
            roundId: String(round.id),
            body: round.body,
            questions: questions.map((v) => ({
              question: v.question,
              options: v.options.map((o: { key: string; text: string }) => o.key),
            })),
          });
        },
        signal,
      );
    },
    async recordInterviewDecision(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        referenceId: input.referenceId,
        observationFence: input.observationFence,
        actorId: input.actorId,
        actorLogin: input.actorLogin,
        liveReadConfirmed: input.liveReadConfirmed,
        liveScopeMatches: input.liveScopeMatches,
        liveActorIsBot: input.liveActorIsBot,
        liveCommentHash: input.liveCommentHash,
        liveAppId: input.liveAppId,
        liveActorId: input.liveActorId,
        liveUpdatedAt: input.liveUpdatedAt,
        permission: input.permission,
        permissionSource: input.permissionSource,
        permissionCheckedAt: input.permissionCheckedAt,
      }));
      tenantReference(x.tenantId, x.referenceId);
      requireInput(
        validFence(x.observationFence) &&
          positive(x.actorId) &&
          typeof x.actorLogin === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(x.actorLogin) &&
          permissions.includes(x.permission) &&
          (x.permissionSource === 'github_live' || x.permissionSource === 'unresolved') &&
          typeof x.permissionCheckedAt === 'string' &&
          Number.isFinite(Date.parse(x.permissionCheckedAt)) &&
          (x.liveReadConfirmed === undefined || typeof x.liveReadConfirmed === 'boolean') &&
          (x.liveScopeMatches === undefined || typeof x.liveScopeMatches === 'boolean') &&
          (x.liveActorIsBot === undefined || typeof x.liveActorIsBot === 'boolean') &&
          (x.liveCommentHash === undefined ||
            (typeof x.liveCommentHash === 'string' && hash.test(x.liveCommentHash))) &&
          (x.liveAppId === undefined || x.liveAppId === null || positive(x.liveAppId)) &&
          (x.liveActorId === undefined || positive(x.liveActorId)) &&
          (x.liveUpdatedAt === undefined || validGithubTime(x.liveUpdatedAt)),
      );
      return run(
        x.tenantId,
        async (q) => {
          const item = await delivery(q, x.tenantId, x.referenceId);
          if (!item || item.action !== 'edited') return bad('unavailable');
          await lock(q, sessionKey(x.tenantId, item.binding.repositoryId, item.issueNumber));
          const checked = await delivery(q, x.tenantId, x.referenceId);
          if (!checked) return bad('unavailable');
          const saved = await session(
            q,
            x.tenantId,
            checked.binding.repositoryId,
            checked.issueNumber,
            checked.binding,
          );
          if (!saved) return bad('unavailable');
          const round = (
            await q.query<Row>(
              `SELECT r.* FROM planner_interview_rounds r JOIN planner_interviews i ON i.tenant_id=r.tenant_id AND i.id=r.interview_id JOIN planner_interview_round_seals s ON s.tenant_id=r.tenant_id AND s.round_id=r.id WHERE r.tenant_id=$1 AND i.session_id=$2 AND r.comment_id=$3`,
              [x.tenantId, saved.id, checked.commentId],
            )
          ).rows[0];
          if (
            !round ||
            typeof round.body !== 'string' ||
            typeof round.body_hash !== 'string' ||
            digest(round.body) !== round.body_hash
          )
            return bad('unavailable');
          // Share the schema's completion lock so the audit outcome and answers
          // observe completion in the same serialization order.
          await lock(q, 'planner-interview:' + x.tenantId + ':' + String(round.interview_id));
          const existing = (
            await q.query<Row>(
              `SELECT id,outcome FROM planner_interview_observations WHERE tenant_id=$1 AND reference_id=$2
               AND (outcome <> 'unavailable' OR fence_id=$3) ORDER BY (outcome <> 'unavailable') DESC LIMIT 1`,
              [x.tenantId, x.referenceId, x.observationFence],
            )
          ).rows[0];
          if (existing)
            return ok({
              id: String(existing.id),
              outcome: existing.outcome as PlannerInterviewOutcome,
            });
          const fence = (
            await q.query<Row>(
              "SELECT id::text,reference_id,(created_at>clock_timestamp()-interval '15 seconds' AND created_at<=clock_timestamp()) AS recent FROM planner_comment_fences f WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1",
              [x.tenantId, saved.id, checked.commentId],
            )
          ).rows[0];
          if (
            !fence ||
            fence.id !== x.observationFence ||
            fence.reference_id !== x.referenceId ||
            fence.recent !== true
          )
            return bad('conflict');
          const sender = object(checked.payload.sender),
            comment = object(checked.payload.comment),
            author = object(comment?.user);
          const actorLogin =
            typeof sender?.login === 'string' &&
            /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(sender.login)
              ? sender.login
              : 'unresolved';
          const identityMatches =
            checked.senderId === x.actorId &&
            sender?.login === x.actorLogin &&
            sender?.type === 'User' &&
            author?.type === 'Bot' &&
            checked.commentAuthorId === Number(round.bot_actor_id);
          const eventTime = validGithubTime(comment?.updated_at) ? comment.updated_at : null;
          const prior = (
            await q.query<Row>(
              'SELECT max(event_updated_at)::text AS latest FROM planner_interview_observations WHERE tenant_id=$1 AND round_id=$2 AND reference_id<>$3',
              [x.tenantId, round.id, x.referenceId],
            )
          ).rows[0];
          const confirmedMismatch =
            x.liveReadConfirmed === true &&
            (x.liveScopeMatches === false ||
              x.liveActorIsBot === false ||
              (x.liveCommentHash !== undefined &&
                x.liveCommentHash !== digest(checked.commentBody)) ||
              (x.liveAppId !== undefined && x.liveAppId !== checked.binding.githubAppId) ||
              (x.liveActorId !== undefined && x.liveActorId !== checked.commentAuthorId) ||
              (x.liveUpdatedAt !== undefined &&
                eventTime !== null &&
                x.liveUpdatedAt !== eventTime));
          const liveComplete =
            x.liveReadConfirmed === true &&
            x.liveScopeMatches === true &&
            x.liveActorIsBot === true &&
            x.liveCommentHash !== undefined &&
            x.liveAppId !== undefined &&
            x.liveActorId !== undefined &&
            x.liveUpdatedAt !== undefined;
          const questions = await interviewQuestions(q, x.tenantId, String(round.id));
          const choices = interviewChoices(round.body, checked.commentBody, questions);
          const completed =
            (
              await q.query(
                'SELECT 1 FROM planner_interview_completions WHERE tenant_id=$1 AND interview_id=$2',
                [x.tenantId, round.interview_id],
              )
            ).rows.length > 0;
          let outcome: PlannerInterviewOutcome;
          if (
            !identityMatches ||
            eventTime === null ||
            completed ||
            confirmedMismatch ||
            (prior?.latest && Date.parse(String(prior.latest)) >= Date.parse(eventTime))
          )
            outcome = 'stale';
          else if (
            !liveComplete ||
            !(await recentObservation(q, x.permissionCheckedAt)) ||
            x.permissionSource !== 'github_live'
          )
            outcome = 'unavailable';
          else if (!['admin', 'maintain', 'write'].includes(x.permission)) outcome = 'denied';
          else if (!choices || choices.size !== questions.length) outcome = 'invalid';
          else outcome = 'accepted';
          const observed = (
            await q.query<Row>(
              'INSERT INTO planner_interview_observations (tenant_id,interview_id,round_id,reference_id,fence_id,actor_id,actor_login,permission,permission_source,permission_checked_at,live_body_hash,event_updated_at,outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id',
              [
                x.tenantId,
                round.interview_id,
                round.id,
                x.referenceId,
                x.observationFence,
                checked.senderId,
                actorLogin,
                x.permission,
                x.permissionSource,
                x.permissionCheckedAt,
                x.liveCommentHash ?? null,
                eventTime,
                outcome,
              ],
            )
          ).rows[0];
          if (!observed) throw new Error('Interview observation unavailable');
          if (outcome === 'accepted' && choices)
            for (const [questionId, optionKey] of choices)
              await q.query(
                'INSERT INTO planner_interview_answers (tenant_id,interview_id,round_id,question_id,observation_id,option_key) VALUES ($1,$2,$3,$4,$5,$6)',
                [x.tenantId, round.interview_id, round.id, questionId, observed.id, optionKey],
              );
          return ok({ id: String(observed.id), outcome });
        },
        signal,
      );
    },
    async putPreview(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        repositoryId: input.repositoryId,
        issueNumber: input.issueNumber,
        documentJson: input.documentJson,
        contentHash: input.contentHash,
      }));
      tenantReference(x.tenantId, x.repositoryId);
      requireInput(
        positive(x.issueNumber) &&
          x.issueNumber <= 2147483647 &&
          validDocument(x.documentJson, x.contentHash),
      );
      return run(
        x.tenantId,
        async (q) => {
          const current = await binding(q, x.tenantId, x.repositoryId);
          if (!current) return bad('unavailable');
          await lock(q, sessionKey(x.tenantId, x.repositoryId, x.issueNumber));
          await q.query(
            'INSERT INTO planner_sessions (tenant_id,repository_id,installation_id,github_app_id,github_installation_id,github_repository_id,repository_full_name,issue_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id,repository_id,issue_number) DO NOTHING',
            [
              x.tenantId,
              x.repositoryId,
              current.installationId,
              current.githubAppId,
              current.githubInstallationId,
              current.githubRepositoryId,
              current.owner + '/' + current.repo,
              x.issueNumber,
            ],
          );
          const saved = await session(q, x.tenantId, x.repositoryId, x.issueNumber, current);
          if (!saved) return bad('conflict');
          const previous = await currentDraft(q, x.tenantId, saved, current);
          if (previous?.contentHash === x.contentHash)
            return previous.documentJson === x.documentJson ? ok(previous) : bad('conflict');
          const next = previous ? previous.version + 1 : 1;
          if (next > 2147483647) return bad('unavailable');
          await q.query(
            'INSERT INTO planner_drafts (tenant_id,session_id,version,document_json,content_hash) VALUES ($1,$2,$3,$4,$5)',
            [x.tenantId, saved.id, next, x.documentJson, x.contentHash],
          );
          await q.query(
            'UPDATE planner_sessions SET current_version=$3 WHERE tenant_id=$1 AND id=$2',
            [x.tenantId, saved.id, next],
          );
          const created = await currentDraft(
            q,
            x.tenantId,
            { ...saved, current_version: next },
            current,
          );
          if (!created) throw new Error('Planner preview persistence unavailable');
          return ok(created);
        },
        signal,
      );
    },
    async getDraft(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        repositoryId: input.repositoryId,
        issueNumber: input.issueNumber,
      }));
      tenantReference(x.tenantId, x.repositoryId);
      requireInput(positive(x.issueNumber) && x.issueNumber <= 2147483647);
      return run(
        x.tenantId,
        async (q) => {
          const current = await binding(q, x.tenantId, x.repositoryId);
          if (!current) return ok(null);
          const saved = await session(q, x.tenantId, x.repositoryId, x.issueNumber, current);
          return ok(saved ? await currentDraft(q, x.tenantId, saved, current) : null);
        },
        signal,
      );
    },
    async loadDelivery(input, signal) {
      const x = snapshot(() => ({ tenantId: input.tenantId, referenceId: input.referenceId }));
      tenantReference(x.tenantId, x.referenceId);
      return run(
        x.tenantId,
        async (q) => {
          const item = await delivery(q, x.tenantId, x.referenceId);
          if (!item) return ok(null);
          await lock(q, sessionKey(x.tenantId, item.binding.repositoryId, item.issueNumber));
          // Revalidate signed bytes and binding after acquiring the session lock.
          const checked = await delivery(q, x.tenantId, x.referenceId);
          if (!checked) return ok(null);
          const saved = await session(
            q,
            x.tenantId,
            checked.binding.repositoryId,
            checked.issueNumber,
            checked.binding,
          );
          if (!saved) return ok(checked);
          const issued = await q.query<{ id: string }>(
            'INSERT INTO planner_comment_fences (tenant_id,session_id,comment_id,reference_id) VALUES($1,$2,$3,$4) RETURNING id::text',
            [x.tenantId, saved.id, checked.commentId, x.referenceId],
          );
          if (!issued.rows[0]?.id) throw new Error('Planner observation fence unavailable');
          return ok({ ...checked, observationFence: issued.rows[0].id });
        },
        signal,
      );
    },
    async ignoreDelivery(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        referenceId: input.referenceId,
        reason: input.reason,
      }));
      tenantReference(x.tenantId, x.referenceId);
      requireInput(x.reason === 'bot' || x.reason === 'non_command');
      return run(
        x.tenantId,
        async (q) => {
          await lock(q, 'planner-reference:' + x.tenantId + ':' + x.referenceId);
          const item = await delivery(q, x.tenantId, x.referenceId);
          if (!item) return bad('unavailable');
          const comment = object(item.payload.comment),
            sender = object(item.payload.sender),
            author = object(comment?.user);
          if (
            (x.reason === 'bot' && !(sender?.type === 'Bot' && author?.type === 'Bot')) ||
            (x.reason === 'non_command' && isPlannerCommandCandidate(item.commentBody))
          )
            return bad('conflict');
          await lock(q, sessionKey(x.tenantId, item.binding.repositoryId, item.issueNumber));
          const checked = await delivery(q, x.tenantId, x.referenceId);
          if (!checked) return bad('unavailable');
          const saved = await session(
            q,
            x.tenantId,
            checked.binding.repositoryId,
            checked.issueNumber,
            checked.binding,
          );
          // Registration and ignore share the session lock. If the round was
          // sealed after the earlier lookup, do not acknowledge the edit as
          // unrelated; a fresh delivery will acquire a fence and authorize it.
          if (
            saved &&
            checked.action === 'edited' &&
            (await sealedInterviewRound(q, x.tenantId, saved.id, checked.commentId))
          )
            return bad('conflict');
          if (saved)
            await q.query(
              'INSERT INTO planner_comment_fences (tenant_id,session_id,comment_id,reference_id) VALUES($1,$2,$3,$4)',
              [x.tenantId, saved.id, checked.commentId, x.referenceId],
            );
          const observed = (
            await q.query(
              'SELECT attempt_id FROM planner_delivery_observations WHERE tenant_id=$1 AND reference_id=$2',
              [x.tenantId, x.referenceId],
            )
          ).rows[0];
          if (observed) return bad('conflict');
          await q.query(
            'INSERT INTO planner_ignored_deliveries (tenant_id,reference_id,reason) VALUES ($1,$2,$3) ON CONFLICT (tenant_id,reference_id) DO NOTHING',
            [x.tenantId, x.referenceId, x.reason],
          );
          const row = (
            await q.query<{ id: string; reason: string }>(
              'SELECT id,reason FROM planner_ignored_deliveries WHERE tenant_id=$1 AND reference_id=$2',
              [x.tenantId, x.referenceId],
            )
          ).rows[0];
          return row?.reason === x.reason ? ok({ auditId: row.id }) : bad('conflict');
        },
        signal,
      );
    },
    async recordDecision(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        referenceId: input.referenceId,
        observationFence: input.observationFence,
        commentId: input.commentId,
        actorId: input.actorId,
        actorLogin: input.actorLogin,
        command: input.command,
        commandHash: input.commandHash,
        expectedVersion: input.expectedVersion,
        expectedHash: input.expectedHash,
        permission: input.permission,
        permissionSource: input.permissionSource,
        permissionCheckedAt: input.permissionCheckedAt,
        liveCommentHash: input.liveCommentHash,
        liveActorId: input.liveActorId,
        replyBodies: Object.fromEntries(
          PLANNER_OUTCOMES.map((key) => [key, input.replyBodies[key]]),
        ) as Record<PlannerOutcome, string>,
      }));
      tenantReference(x.tenantId, x.referenceId);
      requireInput(
        typeof x.observationFence === 'string' &&
          epoch.test(x.observationFence) &&
          BigInt(x.observationFence) > 0n &&
          BigInt(x.observationFence) <= 9223372036854775807n &&
          positive(x.commentId) &&
          positive(x.actorId) &&
          typeof x.actorLogin === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(x.actorLogin) &&
          ['approve_dry_run', 'write_dry_run', 'help', 'unsupported'].includes(x.command) &&
          typeof x.commandHash === 'string' &&
          hash.test(x.commandHash) &&
          permissions.includes(x.permission) &&
          ['github_live', 'unresolved'].includes(x.permissionSource) &&
          typeof x.permissionCheckedAt === 'string' &&
          Number.isFinite(Date.parse(x.permissionCheckedAt)) &&
          (x.expectedVersion === undefined ||
            (positive(x.expectedVersion) && x.expectedVersion <= 2147483647)) &&
          (x.expectedHash === undefined ||
            (typeof x.expectedHash === 'string' && hash.test(x.expectedHash))) &&
          (x.liveCommentHash === undefined ||
            (typeof x.liveCommentHash === 'string' && hash.test(x.liveCommentHash))) &&
          (x.liveActorId === undefined || positive(x.liveActorId)) &&
          PLANNER_OUTCOMES.every(
            (key) =>
              typeof x.replyBodies[key] === 'string' &&
              x.replyBodies[key].trim().length > 0 &&
              Buffer.byteLength(x.replyBodies[key]) <= 7900 &&
              !x.replyBodies[key].includes('\0'),
          ),
      );
      return run(
        x.tenantId,
        async (q) => {
          await lock(q, 'planner-reference:' + x.tenantId + ':' + x.referenceId);
          const item = await delivery(q, x.tenantId, x.referenceId);
          if (
            !item ||
            item.commentId !== x.commentId ||
            item.senderId !== x.actorId ||
            item.commentAuthorId !== x.actorId ||
            !isPlannerCommandCandidate(item.commentBody)
          )
            return bad('conflict');
          if (
            (
              await q.query(
                'SELECT id FROM planner_ignored_deliveries WHERE tenant_id=$1 AND reference_id=$2',
                [x.tenantId, x.referenceId],
              )
            ).rows.length
          )
            return bad('conflict');
          await lock(q, sessionKey(x.tenantId, item.binding.repositoryId, item.issueNumber));
          const saved = await session(
            q,
            x.tenantId,
            item.binding.repositoryId,
            item.issueNumber,
            item.binding,
          );
          // A slash-command-shaped edit can also have been routed using a stale
          // pre-seal lookup. Force a fresh round lookup before any receipt.
          if (
            saved &&
            item.action === 'edited' &&
            (await sealedInterviewRound(q, x.tenantId, saved.id, item.commentId))
          )
            return bad('conflict');
          const draft = saved ? await currentDraft(q, x.tenantId, saved, item.binding) : null;
          if (!saved || !draft) return bad('unavailable');
          const latestFence = (
            await q.query<{ id: string; reference_id: string; acquisition_recent: boolean }>(
              "SELECT id::text,reference_id,(created_at>clock_timestamp()-interval '15 seconds' AND created_at<=clock_timestamp()) AS acquisition_recent FROM planner_comment_fences f WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1",
              [x.tenantId, saved.id, item.commentId],
            )
          ).rows[0];
          if (
            !latestFence ||
            !latestFence.acquisition_recent ||
            latestFence.id !== x.observationFence ||
            latestFence.reference_id !== x.referenceId
          )
            return bad('conflict');
          const now = (await q.query<{ now: string }>('SELECT clock_timestamp()::text AS now'))
            .rows[0]?.now;
          const checked = Date.parse(x.permissionCheckedAt),
            at = Date.parse(now ?? '');
          // A future or stale caller observation cannot authorize a preview, even if
          // the trusted caller accidentally retained it across an asynchronous step.
          if (!Number.isFinite(at) || checked > at + 1000 || at - checked > 15_000)
            return bad('unavailable');
          const liveMatches =
            x.liveCommentHash === digest(item.commentBody) &&
            x.liveActorId === item.commentAuthorId;
          let outcome: PlannerOutcome;
          if (!liveMatches)
            outcome = x.permissionSource === 'unresolved' ? 'permission_unavailable' : 'stale';
          else if (x.command === 'help') outcome = 'help';
          else if (x.command === 'unsupported') outcome = 'unsupported';
          else if (x.permissionSource !== 'github_live') outcome = 'permission_unavailable';
          else if (!['admin', 'maintain', 'write'].includes(x.permission)) outcome = 'denied';
          else if (draft.version !== x.expectedVersion || draft.contentHash !== x.expectedHash)
            outcome = 'stale';
          else if (x.command === 'approve_dry_run') outcome = 'dry_run_authorized';
          else {
            const approval = (
              await q.query(
                'SELECT id FROM planner_dry_run_authorizations WHERE tenant_id=$1 AND session_id=$2 AND draft_id=(SELECT id FROM planner_drafts WHERE tenant_id=$1 AND session_id=$2 AND version=$3)',
                [x.tenantId, saved.id, draft.version],
              )
            ).rows[0];
            outcome = approval ? 'dry_run_ready' : 'stale';
          }
          let attempt = (
            await q.query<Row>(
              'SELECT * FROM planner_attempts WHERE tenant_id=$1 AND session_id=$2 AND comment_id=$3 AND command_hash=$4',
              [x.tenantId, saved.id, x.commentId, x.commandHash],
            )
          ).rows[0];
          if (!attempt) {
            attempt = (
              await q.query<Row>(
                'INSERT INTO planner_attempts (tenant_id,session_id,reference_id,comment_id,actor_id,actor_login,command,command_hash,requested_version,requested_hash,permission,permission_source,permission_checked_at,outcome) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *',
                [
                  x.tenantId,
                  saved.id,
                  x.referenceId,
                  x.commentId,
                  x.actorId,
                  x.actorLogin,
                  x.command,
                  x.commandHash,
                  x.expectedVersion ?? null,
                  x.expectedHash ?? null,
                  x.permission,
                  x.permissionSource,
                  x.permissionCheckedAt,
                  outcome,
                ],
              )
            ).rows[0];
            if (!attempt) throw new Error('Planner attempt persistence unavailable');
            if (outcome === 'dry_run_authorized')
              await q.query(
                'INSERT INTO planner_dry_run_authorizations (tenant_id,session_id,draft_id,attempt_id) SELECT $1,$2,id,$3 FROM planner_drafts WHERE tenant_id=$1 AND session_id=$2 AND version=$4',
                [x.tenantId, saved.id, attempt.id, draft.version],
              );
            const id = randomUUID(),
              body = x.replyBodies[outcome] + '\n\n<!-- ctr-planner-receipt:' + id + ' -->';
            await q.query(
              'INSERT INTO planner_receipts (id,tenant_id,session_id,attempt_id,body,body_hash) VALUES($1,$2,$3,$4,$5,$6)',
              [id, x.tenantId, saved.id, attempt.id, body, digest(body)],
            );
          } else if (
            (attempt.actor_id !== String(x.actorId) && Number(attempt.actor_id) !== x.actorId) ||
            attempt.command !== x.command ||
            Number(attempt.requested_version ?? 0) !== (x.expectedVersion ?? 0) ||
            attempt.requested_hash !== (x.expectedHash ?? null)
          )
            return bad('conflict');
          await q.query(
            'INSERT INTO planner_delivery_observations (tenant_id,reference_id,attempt_id,permission,permission_source,permission_checked_at,decision_outcome,fence_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
            [
              x.tenantId,
              x.referenceId,
              attempt.id,
              x.permission,
              x.permissionSource,
              x.permissionCheckedAt,
              outcome,
              x.observationFence,
            ],
          );
          const retained = (
            await q.query<{ id: string }>(
              'SELECT id FROM planner_receipts WHERE tenant_id=$1 AND attempt_id=$2',
              [x.tenantId, attempt.id],
            )
          ).rows[0];
          const row = retained ? await receiptRow(q, x.tenantId, retained.id) : undefined;
          if (!row) throw new Error('Planner receipt persistence unavailable');
          return ok({
            outcome: row.outcome as PlannerOutcome,
            receipt: receipt(row, x.tenantId, item.binding),
          });
        },
        signal,
      );
    },
    async claimReceipt(input, signal) {
      const x = snapshot(() => ({
        tenantId: input.tenantId,
        receiptId: input.receiptId,
        owner: input.owner,
        leaseMs: input.leaseMs,
      }));
      tenantReference(x.tenantId, x.receiptId);
      requireInput(
        typeof x.owner === 'string' &&
          uuid.test(x.owner) &&
          Number.isInteger(x.leaseMs) &&
          x.leaseMs >= 1000 &&
          x.leaseMs <= 60_000,
      );
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (!held) return bad('unavailable');
          const { row, current } = held;
          if (row.state === 'verified')
            return ok({
              mode: 'verified',
              receipt: receipt(row, x.tenantId, current),
            } as PlannerClaim);
          if (row.lease_active === true || row.retry_blocked === true)
            return ok({ mode: 'busy', receipt: receipt(row, x.tenantId, current) } as PlannerClaim);
          if (BigInt(String(row.lease_epoch)) >= 9223372036854775807n) return bad('unavailable');
          const mode = row.state === 'sending' || row.state === 'uncertain' ? 'reconcile' : 'send';
          await q.query(
            "UPDATE planner_receipts SET state=CASE WHEN state='pending' THEN 'prepared' ELSE state END,lease_owner=$3,lease_epoch=lease_epoch+1,lease_until=clock_timestamp()+($4::integer*interval '1 millisecond') WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId, x.owner, x.leaseMs],
          );
          const updated = await receiptRow(q, x.tenantId, x.receiptId);
          if (!updated) throw new Error('Planner claim persistence unavailable');
          return ok({
            mode,
            epoch: String(updated.lease_epoch),
            receipt: receipt(updated, x.tenantId, current),
          } as PlannerClaim);
        },
        signal,
      );
    },
    async authorizeReceipt(input, signal) {
      const x = leaseInput(input);
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (
            !held ||
            !owns(held.row, x) ||
            !['prepared', 'sending', 'uncertain'].includes(String(held.row.state))
          )
            return ok(false);
          if (await commentSendBlocked(q, x.tenantId, held.row)) return ok(false);
          if (!(await latestCommentDecisionAllows(q, x.tenantId, held.row))) return ok(false);
          if (['dry_run_authorized', 'dry_run_ready'].includes(String(held.row.outcome))) {
            const saved = await session(
              q,
              x.tenantId,
              held.current.repositoryId,
              Number(held.row.issue_number),
              held.current,
            );
            const draft = saved ? await currentDraft(q, x.tenantId, saved, held.current) : null;
            if (
              !draft ||
              draft.version !== Number(held.row.requested_version) ||
              draft.contentHash !== held.row.requested_hash
            )
              return ok(false);
          }
          return ok(true);
        },
        signal,
      );
    },
    async beginSend(input, signal) {
      const x = leaseInput(input);
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (!held || !owns(held.row, x) || held.row.state !== 'prepared') return ok(false);
          if (await commentSendBlocked(q, x.tenantId, held.row)) return ok(false);
          if (!(await latestCommentDecisionAllows(q, x.tenantId, held.row))) return ok(false);
          await q.query(
            "UPDATE planner_receipts SET state='sending' WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId],
          );
          return ok(true);
        },
        signal,
      );
    },
    async releaseBeforeSend(input, signal) {
      const x = leaseInput(input);
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (!held || !owns(held.row, x) || held.row.state !== 'prepared') return ok(false);
          await q.query(
            "UPDATE planner_receipts SET state='pending',lease_owner=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId],
          );
          return ok(true);
        },
        signal,
      );
    },
    async resolveNoEffect(input, signal) {
      const x = {
        ...leaseInput(input),
        ...snapshot(() => ({ reason: input.reason, delayMs: input.delayMs })),
      };
      requireInput(
        (x.reason === 'not_dispatched' || x.reason === 'rate_limited') &&
          Number.isInteger(x.delayMs) &&
          x.delayMs >= (x.reason === 'rate_limited' ? 60_000 : 0) &&
          x.delayMs <= 604_800_000,
      );
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (!held || !owns(held.row, x) || held.row.state !== 'sending') return ok(false);
          const resolution = await q.query<{ retry_not_before: string }>(
            "INSERT INTO planner_send_resolutions (tenant_id,receipt_id,lease_epoch,lease_owner,reason,retry_not_before) VALUES ($1,$2,$3,$4,$5,clock_timestamp()+($6::integer*interval '1 millisecond')) RETURNING retry_not_before::text",
            [x.tenantId, x.receiptId, x.epoch, x.owner, x.reason, x.delayMs],
          );
          const retryAt = resolution.rows[0]?.retry_not_before;
          if (!retryAt) throw new Error('Planner send resolution unavailable');
          await q.query(
            "UPDATE planner_receipts SET state='pending',lease_owner=NULL,lease_until=NULL,retry_not_before=$3 WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId, retryAt],
          );
          return ok(true);
        },
        signal,
      );
    },
    async markUncertain(input, signal) {
      const x = leaseInput(input);
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (
            !held ||
            !owns(held.row, x) ||
            !['sending', 'uncertain'].includes(String(held.row.state))
          )
            return ok(false);
          await q.query(
            "UPDATE planner_receipts SET state='uncertain',lease_owner=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId],
          );
          return ok(true);
        },
        signal,
      );
    },
    async completeReceipt(input, signal) {
      const x = {
        ...leaseInput(input),
        ...snapshot(() => ({
          remoteAppId: input.remoteAppId,
          remoteCommentId: input.remoteCommentId,
          remoteBodyHash: input.remoteBodyHash,
        })),
      };
      requireInput(
        positive(x.remoteAppId) &&
          positive(x.remoteCommentId) &&
          typeof x.remoteBodyHash === 'string' &&
          hash.test(x.remoteBodyHash),
      );
      return run(
        x.tenantId,
        async (q) => {
          const held = await lockedReceipt(q, x);
          if (!held) return bad('unavailable');
          if (held.row.state === 'verified')
            return Number(held.row.remote_comment_id) === x.remoteCommentId &&
              held.current.githubAppId === x.remoteAppId &&
              held.row.body_hash === x.remoteBodyHash
              ? ok(receipt(held.row, x.tenantId, held.current))
              : bad('conflict');
          if (!owns(held.row, x) || !['sending', 'uncertain'].includes(String(held.row.state)))
            return bad('stale_lease');
          if (held.current.githubAppId !== x.remoteAppId || held.row.body_hash !== x.remoteBodyHash)
            return bad('conflict');
          await q.query(
            "UPDATE planner_receipts SET state='verified',remote_comment_id=$3,verified_at=clock_timestamp(),lease_owner=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2",
            [x.tenantId, x.receiptId, x.remoteCommentId],
          );
          const updated = await receiptRow(q, x.tenantId, x.receiptId);
          if (!updated) throw new Error('Planner completion persistence unavailable');
          return ok(receipt(updated, x.tenantId, held.current));
        },
        signal,
      );
    },
  };
}

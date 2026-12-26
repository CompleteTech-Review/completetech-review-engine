import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { URL } from 'node:url';

const doc = readFileSync(
  new URL('../docs/architecture/authorization-boundary.md', import.meta.url),
  'utf8',
).replace(/\s+/g, ' ');

const appInventory = doc.match(/- `app\.ts`.*?(?= - `identity-application\.ts`)/)?.[0] ?? '';

test('webhook inventory distinguishes signature verification from durable ingress', () => {
  assert.match(
    appInventory,
    /after GitHub signature verification[^.]*tenant route[^.]*App identity[^.]*delivery installation/i,
  );
  assert.match(appInventory, /rechecks the installation[^.]*repository binding/i);
  assert.match(appInventory, /GitHub ingress[^.]*durable delivery and outbox[^.]*queued state/i);
  assert.match(appInventory, /neither ingress path writes an authorization `AuditEvent`/i);
});

test('Stripe inventory distinguishes sink delivery from PostgreSQL persistence', () => {
  const stripe = appInventory.match(/Stripe ingress.*?(?= Neither ingress path)/)?.[0] ?? '';
  assert.match(
    stripe,
    /Stripe ingress sends a minimized provider event without tenant attribution to the configured sink/i,
  );
  assert.match(stripe, /with no sink[^.]*returns `503`/i);
  assert.match(
    stripe,
    /`openPaymentEventStore`[^.]*no tenant context[^.]*forced row-level security rejects the insert/i,
  );
  assert.match(stripe, /the route returns `503` and no event is stored/i);
  assert.match(stripe, /\]\(payment-events\.md\)/);
});

test('upload inventory distinguishes OIDC verification, admission and authorization audit', () => {
  assert.match(
    appInventory,
    /`\/evidence\/uploads`[^.]*OIDC verifier[.;] [^.]*only for its exact POST path/i,
  );
  assert.match(appInventory, /after OIDC verification[^.]*`authorizeAndConsume`/i);
  assert.match(appInventory, /trusted[^.]*repository ID[^.]*tenant/i);
  assert.match(appInventory, /approval[^.]*review run and head[^.]*pinned workflow ref and SHA/i);
  assert.match(
    appInventory,
    /`evidence_upload_receipts`[^.]*tenant[^.]*installation[^.]*token digest[^.]*token expiry[^.]*admission time[^.]*replay[^.]*quota/i,
  );
  assert.match(appInventory, /neither acceptance nor refusal writes an `AuditEvent`/i);
  assert.match(appInventory, /\]\(upload-admission\.md\)[^.]*freshness and provisioning/i);
});

test('inventory distinguishes OAuth start from callback decisions', () => {
  assert.match(doc, /Login starts OAuth by storing state and redirecting/);
  assert.match(
    doc,
    /callback audits session allows and denials for missing identity or membership/,
  );
  assert.match(doc, /state mismatch returns before either audit write/);
});

test('identity inventory covers the cleanup command and its separate authorization boundary', () => {
  const cleanup = doc.match(/- The `identity-cleanup`.*?(?= - `sqliteDevelopment`)/)?.[0] ?? '';
  assert.match(
    cleanup,
    /scheduler[^.]*authorized[^.]*private identity bundle[^.]*selected tenant/i,
  );
  assert.match(cleanup, /checked, restricted identity database credential/i);
  assert.match(cleanup, /tenant[^.]*configured GitHub App namespace and ID/i);
  assert.match(
    cleanup,
    /expired OAuth states[^.]*sessions[^.]*token or absolute expiry[^.]*idle for at least 30 minutes/i,
  );
  assert.match(cleanup, /prints only deletion counts/i);
  assert.match(cleanup, /outside the API middleware[^.]*no caller authorization `AuditEvent`/i);
});

test('OAuth inventory describes callback effects before audit commit', () => {
  assert.match(doc, /callback consumes the one-use state before[^.]*either audit write/i);
  assert.match(doc, /revokes the previous session[^.]*before writing the tenant allow/i);
  assert.match(doc, /creates the replacement session only after the allow commits/i);
  assert.match(
    doc,
    /audit write fails before commit[^.]*503[^.]*state already consumed[^.]*no callback decision recorded/i,
  );
  assert.match(doc, /old session can already be revoked[^.]*without a replacement/i);
});

test('review read inventory describes an audited denial after the middleware allow', () => {
  assert.match(
    doc,
    /after the middleware allow commits, the review store rechecks[^.]*eligibility/i,
  );
  assert.match(doc, /separate tenant `review_read` denial[^.]*`access_denied`/i);
  assert.match(doc, /returns 403 after that denial commits[^.]*503 if the denial write fails/i);
});

test('inventory describes separate planner command decisions and remaining gaps', () => {
  assert.match(
    doc,
    /comments-only.*?\/approve-plan.*?live GitHub repository permission.*?planner_attempts/,
  );
  assert.match(doc, /outside the shared API middleware and.*?AuditEvent/);
});

test('refresh inventory distinguishes resolver invalidation from the audited handler', () => {
  assert.match(
    doc,
    /same-tenant refresh.*?valid session and CSRF.*?clear.*?snapshot.*?before.*?authorization audit/i,
  );
  assert.match(doc, /GitHub user lookup.*?fail.*?cleared.*?no decision record/i);
  assert.match(
    doc,
    /handler that completes the refresh[^.]*only after the allow decision commits/i,
  );
});

test('session inventory describes resolver changes that can commit before an audit failure', () => {
  assert.match(
    doc,
    /before attempting an authorization audit, the resolver can revoke the presented session[^.]*GitHub identity or local membership/i,
  );
  assert.match(
    doc,
    /last-seen timestamp[^.]*local privileges change[^.]*rotate the session credential and CSRF nonce[^.]*clear the permission snapshot[^.]*even on a session read/i,
  );
  assert.match(doc, /protected handlers[^.]*run only after the allow decision commits/i);
  assert.match(doc, /resolver changes can already be committed when an audit write fails[^.]*503/i);
});

test('planner inventory identifies decision records for commands and checkbox edits', () => {
  assert.match(doc, /\/approve-plan.*?\/write.*?live GitHub repository permission/);
  assert.match(
    doc,
    /initial decision.*?planner_attempts.*?planner_delivery_observations.*?fresh outcomes.*?later denials/i,
  );
  assert.match(doc, /planner_interview_observations.*?registered checkbox edits/i);
  assert.match(doc, /\]\(planner-comment-runtime\.md\)/);
});

test('planner inventory distinguishes answer command receipts from checkbox edits', () => {
  assert.match(
    doc,
    /matching live comment[^.]*stored preview[^.]*`\/answer`[^.]*`unsupported` outcome[^.]*reply[^.]*regeneration is unavailable/i,
  );
  assert.match(doc, /malformed commands[^.]*fixed help[^.]*same receipt flow/i);
  assert.match(
    doc,
    /planner_interview_observations[^.]*registered checkbox edits[^.]*planner_interview_answers[^.]*accepted choices\. The processor sends no reply for these edits/i,
  );
});

test('planner inventory covers the local writes and their authorization gaps', () => {
  const planner =
    doc.match(
      /- The comments-only Tech Writer planner.*?(?= - The \[model registry operator\])/,
    )?.[0] ?? '';
  assert.match(planner, /`ctr-planner preview`[^.]*stores[^.]*preview version/i);
  assert.match(
    planner,
    /`ctr-planner register-round`[^.]*binds[^.]*bot comment and questions[^.]*interview/i,
  );
  assert.match(
    planner,
    /both commands[^.]*private configuration[^.]*single tenant[^.]*checked database credential/i,
  );
  assert.match(planner, /requires a current planner App repository binding for that tenant/i);
  assert.match(
    planner,
    /registration[^.]*live comment[^.]*issue[^.]*bot[^.]*bound GitHub App[^.]*body/i,
  );
  assert.match(
    planner,
    /local writes[^.]*no verified operator[^.]*action grant[^.]*allow or deny `AuditEvent`/i,
  );
});

test('planner inventory covers local delivery processing and its caller audit gap', () => {
  const processCommand =
    doc.match(/`ctr-planner process`.*?(?= - The \[model registry operator\])/)?.[0] ?? '';
  assert.match(processCommand, /outbox UUID[^.]*tenant[^.]*private planner configuration/i);
  assert.match(processCommand, /same processor as the queue worker/i);
  assert.match(
    processCommand,
    /queued planner outbox[^.]*signature-verified `issue_comment` delivery/i,
  );
  assert.match(processCommand, /current planner App installation and repository binding/i);
  assert.match(
    processCommand,
    /checks the GitHub comment author[^.]*live repository permission[^.]*command-specific rules/i,
  );
  assert.match(processCommand, /post a reply[^.]*bound GitHub App/i);
  const checkbox = processCommand.match(/For a checkbox edit.*?(?= The local command)/)?.[0] ?? '';
  assert.match(
    checkbox,
    /registered round comment[^.]*verifies the live bot comment[^.]*signed edit/i,
  );
  assert.match(
    checkbox,
    /webhook sender[^.]*human editor[^.]*bound GitHub App[^.]*comment author/i,
  );
  assert.match(checkbox, /checks the editor's current GitHub repository permission/i);
  assert.match(
    checkbox,
    /acceptance requires `admin`, `maintain` or `write`[^.]*choice per question/i,
  );
  assert.match(
    checkbox,
    /one row per question[^.]*planner_interview_answers[^.]*same transaction[^.]*decision[^.]*planner_interview_observations/i,
  );
  assert.match(
    checkbox,
    /outside the API middleware[^.]*no authorization `AuditEvent` for the editor/i,
  );
  assert.match(
    processCommand,
    /no verified operator[^.]*caller-specific grant[^.]*caller authorization `AuditEvent`/i,
  );
});

test('registry inventory covers provider configuration and its authorization gaps', () => {
  const registry =
    doc.match(/- The \[model registry operator\].*?(?= The injection tests)/)?.[0] ?? '';
  assert.match(registry, /`connection` registers a provider endpoint[^.]*CTR-REQ-005/i);
  assert.match(registry, /`model` registers a model version[^.]*connection version/i);
  assert.match(registry, /`enable-connection` and `enable-model` change[^.]*enablement/i);
  assert.match(registry, /`revoke` permanently revokes a connection version/i);
  assert.match(
    registry,
    /trusted administrator or authorized service[^.]*`REGISTRY_DATABASE_URL`/i,
  );
  assert.match(registry, /row-level security[^.]*tenant UUID supplied by the operator/i);
  assert.match(
    registry,
    /commit outside the API middleware[^.]*verified actor or explicit action grant/i,
  );
  assert.match(registry, /no allow or deny `AuditEvent`/i);
  assert.match(doc, /both #287 criteria remain open\. middleware coverage[^.]*`AuditEvent`/i);
});

test('registry inventory covers the privileged read and its caller audit gap', () => {
  const read = doc.match(/`read` prints.*?(?= The same CLI)/)?.[0] ?? '';
  assert.match(read, /prints[^.]*exact model version[^.]*stdout/i);
  assert.match(
    read,
    /connection[^.]*vault reference[^.]*activation review[^.]*evidence URL and reviewer ID/i,
  );
  assert.match(read, /checked registry database credential[^.]*tenant scope/i);
  assert.match(
    read,
    /outside the API middleware[^.]*no caller-specific read grant[^.]*authorization `AuditEvent`/i,
  );
  assert.match(
    read,
    /\[caller-filtered catalog\]\(model-registry\.md#[^)]*\) still has no registered route/i,
  );
});

test('registry inventory distinguishes operational records from authorization audit', () => {
  assert.match(doc, /`probe` records model health[^.]*outside the API boundary/i);
  assert.match(doc, /`enable-subscription`[^.]*tenant-specific database login authorization/i);
  assert.match(doc, /activation receipt[^.]*authorization `AuditEvent`/i);
});

test('registry inventory covers managed inference and its authorization gaps', () => {
  const invoke = doc.match(/`invoke` uses mock by default.*?(?= The injection tests)/)?.[0] ?? '';
  assert.match(
    invoke,
    /`REGISTRY_PROVIDER_MODE=anthropic`[^.]*trusted operator[^.]*messages to Anthropic/i,
  );
  assert.match(
    invoke,
    /enabled model and connection[^.]*revocation[^.]*current health[^.]*activation review[^.]*mounted credential/i,
  );
  assert.match(invoke, /rechecks[^.]*before dispatch/i);
  assert.match(
    invoke,
    /no verified actor[^.]*actor-specific grant[^.]*allow or deny `AuditEvent`/i,
  );
  assert.match(doc, /managed `probe`[^.]*live inference requests[^.]*probe receipt/i);
});

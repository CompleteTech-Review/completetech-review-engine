import assert from 'node:assert/strict';
import process from 'node:process';
import { HtmlRenderer, Parser } from 'commonmark';
import {
  startPlannerFixture,
  plannerHash,
} from '../../../../packages/db/test/support/planner-fixture.ts';
import { readPlannerScope } from '../../../../packages/db/src/index.ts';
import { downloadSealedScopeMarkdown } from '../../src/sealed-scope-markdown.ts';

const fixture = await startPlannerFixture();
try {
  const binding = await fixture.seedBinding();
  const foreign = await fixture.seedBinding();
  const otherRepository = await fixture.seedBinding({ tenantId: binding.tenantId });
  const manual = await fixture.store.putPreview(fixture.previewInput(binding));
  const query = (sql, values = []) => fixture.postgres.admin.query(sql, values);
  const table = fixture.table;
  for (const name of ['planner_scope_drafts', 'planner_scope_posts']) {
    await query(`GRANT SELECT ON ${table(name)} TO planner_fixture_service`);
  }
  const sessionId = manual.sessionId;
  const interviewId = (
    await query(
      `INSERT INTO ${table('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'approved-download',1) RETURNING id`,
      [binding.tenantId, sessionId, binding.repositoryId],
    )
  ).rows[0].id;

  const saveScope = async (scope, sealed) => {
    const documentJson = (
      await query('SELECT $1::jsonb::text AS document', [JSON.stringify(scope)])
    ).rows[0].document;
    const draft = await fixture.store.putPreview({
      ...fixture.previewInput(binding),
      documentJson,
      contentHash: plannerHash(documentJson),
    });
    const draftId = (
      await query(
        `SELECT id FROM ${table('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2 AND version=$3`,
        [binding.tenantId, sessionId, draft.version],
      )
    ).rows[0].id;
    await query(
      `INSERT INTO ${table('planner_scope_drafts')} (tenant_id,draft_id,session_id,interview_id,summary) VALUES ($1,$2,$3,$4,$5)`,
      [binding.tenantId, draftId, sessionId, interviewId, scope.summary],
    );
    for (const item of scope.requirements) {
      await query(
        `INSERT INTO ${table('planner_scope_requirements')} (tenant_id,draft_id,requirement_key,description,source,status) VALUES ($1,$2,$3,$4,$5,$6)`,
        [binding.tenantId, draftId, item.key, item.description, item.source, item.status],
      );
    }
    for (const item of scope.recommendations) {
      await query(
        `INSERT INTO ${table('planner_scope_recommendations')} (tenant_id,draft_id,recommendation_key,specialist_id,body) VALUES ($1,$2,$3,$4,$5)`,
        [binding.tenantId, draftId, item.key, item.specialist_id, item.body],
      );
    }
    for (const item of scope.verifier_checks) {
      await query(
        `INSERT INTO ${table('planner_scope_verifier_checks')} (tenant_id,draft_id,check_key,verifier,result) VALUES ($1,$2,$3,$4,$5)`,
        [binding.tenantId, draftId, item.key, item.verifier, item.result],
      );
    }
    if (sealed) {
      await query(
        `INSERT INTO ${table('planner_scope_posts')} (tenant_id,draft_id,kind) VALUES ($1,$2,'seal')`,
        [binding.tenantId, draftId],
      );
    }
    return { draft, draftId, scope };
  };

  const first = await saveScope(
    {
      interview_id: interviewId,
      summary: 'First approved scope — café 🧭',
      requirements: [
        { key: 'R2', description: 'Later item', source: 'Review', status: 'proposed' },
        { key: 'R1', description: 'Decided item', source: 'Owner', status: 'decided' },
      ],
      recommendations: [
        { key: 'A2', specialist_id: 'Locale', body: 'Keep naïve names readable' },
        { key: 'A1', specialist_id: 'Security', body: '<script>unsafe</script> & safe' },
      ],
      verifier_checks: [
        { key: 'V2', verifier: 'Security verifier', result: 'pass after R1' },
        { key: 'V1', verifier: 'Locale verifier', result: 'Café ✓' },
      ],
    },
    true,
  );
  const approval = {
    tenantId: binding.tenantId,
    repositoryId: binding.repositoryId,
    sessionId,
    version: first.draft.version,
    approved: true,
    draftId: first.draftId,
    contentHash: first.draft.contentHash,
  };
  const second = await saveScope(
    {
      interview_id: interviewId,
      summary: 'Newer unapproved draft',
      requirements: [
        { key: 'R3', description: 'New proposed item', source: 'New source', status: 'proposed' },
      ],
      recommendations: [{ key: 'A3', specialist_id: 'New specialist', body: 'New recommendation' }],
      verifier_checks: [{ key: 'V3', verifier: 'New verifier', result: 'new check' }],
    },
    true,
  );
  const pending = await saveScope(
    {
      interview_id: interviewId,
      summary: 'Unsealed scope',
      requirements: [{ key: 'P1', description: 'Pending', source: 'Draft', status: 'assumption' }],
      recommendations: [],
      verifier_checks: [],
    },
    false,
  );
  const read = (input) => readPlannerScope(fixture.database, input);
  const input = {
    tenantId: binding.tenantId,
    repositoryId: binding.repositoryId,
    sessionId,
    version: first.draft.version,
  };
  const downloaded = await downloadSealedScopeMarkdown(read, input, approval);
  assert.equal(downloaded?.filename, `scope-v${first.draft.version}.md`);
  assert.ok(downloaded);
  const html = new HtmlRenderer().render(new Parser().parse(downloaded.content));
  assert.match(html, /First approved scope — café 🧭/);
  assert.match(html, /Decided item/);
  assert.match(html, /Later item/);
  assert.match(html, /Locale/);
  assert.match(html, /Security verifier/);
  assert.match(html, /Café ✓/);
  assert.ok(html.indexOf('<strong>R1</strong>') < html.indexOf('<strong>R2</strong>'));
  assert.ok(html.indexOf('<strong>A1</strong>') < html.indexOf('<strong>A2</strong>'));
  assert.ok(html.indexOf('<strong>V1</strong>') < html.indexOf('<strong>V2</strong>'));
  assert.doesNotMatch(html, /<script\b|<a\b|unsafe<\/script>/i);
  assert.match(html, /&lt;script&gt;unsafe&lt;\/script&gt;/);
  assert.doesNotMatch(downloaded.content, /Newer unapproved draft|New recommendation|new check/);
  assert.equal(second.draft.version, first.draft.version + 1);

  for (const denied of [
    { input: { ...input, repositoryId: otherRepository.repositoryId }, approval },
    {
      input: { ...input, tenantId: foreign.tenantId },
      approval: { ...approval, tenantId: foreign.tenantId },
    },
    {
      input: { ...input, version: pending.draft.version },
      approval: {
        ...approval,
        version: pending.draft.version,
        draftId: pending.draftId,
        contentHash: pending.draft.contentHash,
      },
    },
    { input, approval: { ...approval, contentHash: 'f'.repeat(64) } },
    {
      input: { ...input, version: second.draft.version + 10 },
      approval: { ...approval, version: second.draft.version + 10 },
    },
  ]) {
    assert.equal(await downloadSealedScopeMarkdown(read, denied.input, denied.approval), null);
  }
  process.stdout.write(
    'approved retained scope download passed: version-bound approval, seal and PostgreSQL reader\n',
  );
} finally {
  await fixture.close();
}
